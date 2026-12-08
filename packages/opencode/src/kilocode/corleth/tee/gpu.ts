import { X509Certificate, createHash, createPublicKey, verify, type KeyObject } from "node:crypto"

export interface GpuEvidencePayload {
  nonce: string
  arch: string
  evidence_list: { arch?: string; certificate: string; evidence: string }[]
}

export interface GpuResult {
  id: string
  arch: string
  model?: string
  ueid?: string
  measurementsMatch: boolean
  secureBoot: boolean
  debugDisabled: boolean
  driverVersion?: string
  vbiosVersion?: string
}

export interface GpuVerdict {
  overall: boolean
  nonce: string
  gpus: GpuResult[]
  issuedAt: number
  expiresAt: number
}

export interface GpuVerifyOptions {
  fetch?: typeof fetch
  now?: number
}

type Claims = Record<string, unknown>

export class GpuAttestationError extends Error {
  constructor(reason: string) {
    super(`GPU attestation failed: ${reason}`)
    this.name = "GpuAttestationError"
  }
}

const fail = (reason: string): never => {
  throw new GpuAttestationError(reason)
}

const NRAS = "https://nras.attestation.nvidia.com"
const ENDPOINTS = [`${NRAS}/v4/attest/gpu`, `${NRAS}/v3/attest/gpu`]
const JWKS_URL = `${NRAS}/.well-known/jwks.json`
const CLAIMS_VERSION = "3.0"
const TIMEOUT_MS = 20_000
const JWKS_TTL_MS = 60 * 60 * 1000
const SKEW_S = 60

const ROOT_SHA256 = "cde269e3f72c667aecc2d8c1ab32c4e42aaf5507379f15f221c77c5518101a1e"
const ROOT_PEM = `-----BEGIN CERTIFICATE-----
MIICUDCCAdagAwIBAgIUF11XI0bGzc7WYhmjf6qrdvR1ntYwCgYIKoZIzj0EAwMw
VjELMAkGA1UEBhMCVVMxGzAZBgNVBAoMEk5WSURJQSBDb3Jwb3JhdGlvbjEqMCgG
A1UEAwwhTlZJRElBIEF0dGVzdGF0aW9uIFNlcnZpY2UgQ0EgMDAxMCAXDTI1MTIx
MDAwMTg1MVoYDzIwNTUxMjAzMDAxODUxWjBWMQswCQYDVQQGEwJVUzEbMBkGA1UE
CgwSTlZJRElBIENvcnBvcmF0aW9uMSowKAYDVQQDDCFOVklESUEgQXR0ZXN0YXRp
b24gU2VydmljZSBDQSAwMDEwdjAQBgcqhkjOPQIBBgUrgQQAIgNiAASQz1nh45YS
HgbSQtZ99x0Y+i+l4HkK7sEA48ZmaW3BoI4yndSr2B7+O80zJpDuB567TqbJZYkS
kBpYV0huK6v4oJ3K8jCG+j6mTEBwW/NxUJCo+3zQQYPvdr9HV9a039mjYzBhMA8G
A1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMB0GA1UdDgQWBBS+Cm/tecJI
qoo3Cyb2hTcxbHIEvzAfBgNVHSMEGDAWgBS+Cm/tecJIqoo3Cyb2hTcxbHIEvzAK
BggqhkjOPQQDAwNoADBlAjA7uesOrKwGhWEkZhSnXEVaMVIDbXe+ThfWz02dXBCD
jytfIMcvpjnhrLK+jN1+YZsCMQCU+1mar0sQ7kFvSsvSGbGgEBv8DQNuNFhF8MS3
L2EYuOBzIY0rUStYQago+aIYpyY=
-----END CERTIFICATE-----`

let root: X509Certificate | undefined
function pinnedRoot() {
  if (root) return root
  const cert = new X509Certificate(ROOT_PEM)
  if (createHash("sha256").update(cert.raw).digest("hex") !== ROOT_SHA256) fail("trust anchor mismatch")
  return (root = cert)
}

const CERT_CHAIN_OK = { "x-nvidia-cert-status": "valid", "x-nvidia-cert-ocsp-status": "good" }
const GPU_RULES: [string, unknown, string][] = [
  ["measres", "success", "measurements do not match"],
  ["secboot", true, "secure boot is off"],
  ["dbgstat", "disabled", "debug mode is enabled"],
  ["x-nvidia-gpu-arch-check", true, "architecture check failed"],
  ["x-nvidia-gpu-attestation-report-parsed", true, "attestation report could not be parsed"],
  ["x-nvidia-gpu-attestation-report-nonce-match", true, "attestation report nonce does not match"],
  ["x-nvidia-gpu-attestation-report-signature-verified", true, "attestation report signature is invalid"],
  ["x-nvidia-gpu-attestation-report-cert-chain", CERT_CHAIN_OK, "device certificate chain is invalid"],
  ["x-nvidia-gpu-attestation-report-cert-chain-fwid-match", true, "device certificate firmware ID does not match"],
  ...(["driver", "vbios"] as const).flatMap((rim): [string, unknown, string][] => [
    [`x-nvidia-gpu-${rim}-rim-fetched`, true, `${rim} reference values unavailable`],
    [`x-nvidia-gpu-${rim}-rim-schema-validated`, true, `${rim} reference values are invalid`],
    [`x-nvidia-gpu-${rim}-rim-signature-verified`, true, `${rim} reference values signature is invalid`],
    [`x-nvidia-gpu-${rim}-rim-version-match`, true, `${rim} version does not match reference values`],
    [`x-nvidia-gpu-${rim}-rim-cert-chain`, CERT_CHAIN_OK, `${rim} reference values certificate chain is invalid`],
    [`x-nvidia-gpu-${rim}-rim-measurements-available`, true, `${rim} reference measurements unavailable`],
  ]),
  ["x-nvidia-gpu-vbios-index-no-conflict", true, "vbios reference index conflict"],
]

function matches(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object")
    return (
      !!actual && typeof actual === "object" && Object.entries(expected).every(([k, v]) => (actual as Claims)[k] === v)
    )
  return actual === expected
}

export function appraiseNvidiaClaims(
  payload: GpuEvidencePayload,
  overall: Claims,
  gpus: Record<string, Claims>,
): GpuVerdict {
  if (overall["x-nvidia-overall-att-result"] !== true) fail("overall attestation result is false")
  const ids = Object.keys(gpus)
  const submods = overall.submods
  if (
    ids.length !== payload.evidence_list.length ||
    !submods ||
    typeof submods !== "object" ||
    Object.keys(submods).length !== ids.length
  )
    fail("GPU count does not match evidence")
  const results = payload.evidence_list.map((evidence, i): GpuResult => {
    const id = `GPU-${i}`
    const claims = gpus[id] ?? fail("GPU result missing")
    for (const [name, expected, reason] of GPU_RULES) if (!matches(claims[name], expected)) fail(reason)
    const str = (k: string) => (typeof claims[k] === "string" ? (claims[k] as string) : undefined)
    return {
      id,
      arch: evidence.arch ?? payload.arch,
      model: str("hwmodel"),
      ueid: str("ueid"),
      measurementsMatch: true,
      secureBoot: true,
      debugDisabled: true,
      driverVersion: str("x-nvidia-gpu-driver-version"),
      vbiosVersion: str("x-nvidia-gpu-vbios-version"),
    }
  })
  return {
    overall: true,
    nonce: payload.nonce,
    gpus: results,
    issuedAt: Number(overall.iat) * 1000,
    expiresAt: Number(overall.exp) * 1000,
  }
}

let jwksCache: { at: number; keys: Claims[] } | undefined
export function resetNvidiaJwksCache() {
  jwksCache = undefined
}

async function request(fetcher: typeof fetch, url: string, init?: RequestInit) {
  try {
    return await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch (e) {
    return fail(
      (e as Error)?.name === "TimeoutError" ? "attestation service timed out" : "attestation service unreachable",
    )
  }
}

async function loadJwks(fetcher: typeof fetch, now: number, refresh: boolean) {
  if (!refresh && jwksCache && now - jwksCache.at < JWKS_TTL_MS) return jwksCache.keys
  const res = await request(fetcher, JWKS_URL, { headers: { accept: "application/json" } })
  if (!res.ok) fail(`signing keys unavailable (HTTP ${res.status})`)
  const body = (await res.json().catch(() => undefined)) as { keys?: unknown } | undefined
  if (!Array.isArray(body?.keys)) fail("signing keys are malformed")
  jwksCache = { at: now, keys: body!.keys as Claims[] }
  return jwksCache.keys
}

function trustedKey(jwk: Claims, now: number): KeyObject {
  if (jwk.kty !== "EC" || jwk.crv !== "P-384") fail("unexpected signing key type")
  const x5c = jwk.x5c
  if (!Array.isArray(x5c) || !x5c.length) fail("signing key has no certificate chain")
  const chain = (x5c as string[]).map((c) => new X509Certificate(Buffer.from(c, "base64")))
  const anchor = pinnedRoot()
  if (!chain.at(-1)!.raw.equals(anchor.raw)) chain.push(anchor)
  chain.forEach((cert, i) => {
    if (now < cert.validFromDate.getTime() || now > cert.validToDate.getTime())
      fail("signing certificate is not valid now")
    const issuer = chain[i + 1]
    if (issuer && (!issuer.ca || cert.issuer !== issuer.subject || !cert.verify(issuer.publicKey)))
      fail("signing certificate chain is not trusted")
  })
  const leaf = chain[0]!.publicKey
  const key = createPublicKey({ key: { kty: "EC", crv: "P-384", x: jwk.x, y: jwk.y } as any, format: "jwk" })
  if (!key.equals(leaf)) fail("signing key does not match its certificate")
  return leaf
}

function decode(part: string): Claims {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    if (value && typeof value === "object" && !Array.isArray(value)) return value
  } catch {}
  return fail("token is malformed")
}

async function verifyToken(token: string, keyFor: (kid: string) => Promise<KeyObject>, now: number, nonce: string) {
  const parts = token.split(".")
  if (parts.length !== 3) fail("token is malformed")
  const [h, p, s] = parts as [string, string, string]
  const header = decode(h)
  if (header.alg !== "ES384") fail("unexpected token algorithm")
  if (typeof header.kid !== "string") fail("token has no key id")
  const key = await keyFor(header.kid as string)
  const sig = Buffer.from(s, "base64url")
  if (sig.length !== 96 || !verify("sha384", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, sig))
    fail("token signature is invalid")
  const claims = decode(p)
  const t = Math.floor(now / 1000)
  if (claims.iss !== NRAS) fail("unexpected token issuer")
  if (typeof claims.exp !== "number" || t > claims.exp + SKEW_S) fail("token has expired")
  if (typeof claims.iat !== "number" || claims.iat > t + SKEW_S) fail("token issued in the future")
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > t + SKEW_S))
    fail("token is not yet valid")
  if (claims.eat_nonce !== nonce) fail("nonce does not match")
  return claims
}

export async function verifyNvidiaGpus(payload: GpuEvidencePayload, opts: GpuVerifyOptions = {}): Promise<GpuVerdict> {
  const fetcher = opts.fetch ?? fetch
  const now = opts.now ?? Date.now()
  const nonce = payload?.nonce
  if (typeof nonce !== "string" || !/^[0-9a-f]{64}$/i.test(nonce)) fail("invalid nonce")
  const list = payload.evidence_list
  if (
    !Array.isArray(list) ||
    !list.length ||
    typeof payload.arch !== "string" ||
    list.some((e) => !e?.certificate || !e?.evidence || (e.arch !== undefined && e.arch !== payload.arch))
  )
    fail("invalid evidence")

  try {
    const body = JSON.stringify({
      nonce,
      arch: payload.arch,
      claims_version: CLAIMS_VERSION,
      evidence_list: list.map((e) => ({ evidence: e.evidence, certificate: e.certificate })),
    })
    let res: Response | undefined
    for (const url of ENDPOINTS) {
      res = await request(fetcher, url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body,
      })
      if (res.status !== 404 && res.status !== 405) break
    }
    if (!res!.ok) fail(`attestation service returned HTTP ${res!.status}`)
    const result = await res!.json().catch(() => undefined)
    if (
      !Array.isArray(result) ||
      !Array.isArray(result[0]) ||
      result[0][0] !== "JWT" ||
      typeof result[0][1] !== "string" ||
      !result[1] ||
      typeof result[1] !== "object" ||
      Array.isArray(result[1])
    )
      fail("unexpected attestation response")
    const [[, overallToken], detached] = result as [[string, string], Record<string, unknown>]

    let refreshed = false
    const keyFor = async (kid: string) => {
      let jwk = (await loadJwks(fetcher, now, false)).find((k) => k.kid === kid)
      if (!jwk && !refreshed) {
        refreshed = true
        jwk = (await loadJwks(fetcher, now, true)).find((k) => k.kid === kid)
      }
      return trustedKey(jwk ?? fail("unknown signing key"), now)
    }

    const overall = await verifyToken(overallToken, keyFor, now, nonce)
    const submods = (overall.submods ?? {}) as Record<string, unknown>
    const gpus: Record<string, Claims> = {}
    for (const [id, token] of Object.entries(detached)) {
      if (typeof token !== "string") fail("unexpected attestation response")
      const digest = createHash("sha256")
        .update(token as string)
        .digest("hex")
      if (JSON.stringify(submods[id]) !== JSON.stringify(["DIGEST", ["SHA-256", digest]]))
        fail("GPU result is not bound to the overall result")
      gpus[id] = await verifyToken(token as string, keyFor, now, nonce)
    }
    return appraiseNvidiaClaims(payload, overall, gpus)
  } catch (e) {
    if (e instanceof GpuAttestationError) throw e
    return fail("unexpected error")
  }
}
