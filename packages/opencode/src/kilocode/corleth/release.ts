import semver from "semver"
import { brandConfig } from "./index"
import { serviceEndpoints } from "./service"
import { releasePlatform } from "./platform"
export { releasePlatform } from "./platform"

export interface ReleaseManifest {
  version: string
  url: string
  sha256: string
  platform: string
  service_url: string
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export async function fetchReleaseManifest(
  input: { origin?: string; platform?: string; fetcher?: FetchLike; signal?: AbortSignal } = {},
): Promise<ReleaseManifest> {
  const service = serviceEndpoints(input.origin ?? new URL(brandConfig().dashboardUrl).origin)
  const platform = input.platform ?? releasePlatform()
  const response = await (input.fetcher ?? fetch)(`${service.releaseUrl}/downloads.json`, {
    redirect: "error",
    credentials: "omit",
    headers: { "cache-control": "no-cache" },
    signal: input.signal ?? AbortSignal.timeout(3000),
  })
  if (!response.ok || !response.body) throw new Error("Corleth release check is unavailable")
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 65536) throw new Error("Corleth release manifest is too large")
    chunks.push(chunk)
  }
  const values: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  if (!Array.isArray(values) || values.length > 32) throw new Error("Invalid Corleth release manifest")
  const matches = values.filter(
    (value) => value?.name === "Corleth" && value.platform === platform && value.service_url === service.origin,
  )
  if (matches.length !== 1) throw new Error("No unique Corleth release is published for this installation")
  const value = matches[0]
  if (
    typeof value.version !== "string" ||
    value.version.length > 80 ||
    semver.valid(value.version) !== value.version ||
    typeof value.url !== "string" ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.sha256)
  )
    throw new Error("Invalid Corleth release metadata")
  const artifact = new URL(value.url, service.origin)
  const prefix = new URL(service.releaseUrl).pathname + "/"
  if (
    artifact.origin !== service.origin ||
    artifact.username ||
    artifact.password ||
    artifact.search ||
    artifact.hash ||
    !artifact.pathname.startsWith(prefix) ||
    !/^[a-zA-Z0-9._-]+\.tar\.gz$/.test(artifact.pathname.slice(prefix.length))
  )
    throw new Error("Corleth updates must come from the bundled service")
  return { version: value.version, url: artifact.href, sha256: value.sha256, platform, service_url: service.origin }
}
