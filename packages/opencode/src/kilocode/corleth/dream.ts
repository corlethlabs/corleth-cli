import { brandConfig } from "./index"
import { clientHeaders } from "./client-headers"
import { isDeviceAccessToken, type FetchLike } from "./device-auth"

export type DreamInput = {
  prompt: string
  aspect_ratio?: string
  resolution?: string
  style?: string
  reference_images?: string[]
}

export async function dream(token: string, input: DreamInput, signal: AbortSignal, fetcher: FetchLike = fetch) {
  if (!isDeviceAccessToken(token)) throw new Error("Sign in with /login to create images.")
  if (!input.prompt.trim() || input.prompt.length > 2000) throw new Error("Use an image prompt between 1 and 2000 characters.")
  const response = await fetcher(`${brandConfig().apiUrl}/images/tools/generations`, {
    method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(450_000)]),
    headers: { ...clientHeaders(), authorization: `Bearer ${token}`, "content-type": "application/json", "x-corleth-studio-heartbeat": "1" },
    body: JSON.stringify({ ...input, private: true }),
  }).catch(() => { throw new Error("Dream connection interrupted. The request was not retried. Check /usage before trying again.") })
  if (!response.body) throw new Error("Dream did not return an image.")
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 34 * 1024 * 1024) throw new Error("Dream response was too large.")
      chunks.push(part.value)
    }
  } catch {
    throw new Error("Dream response was interrupted. The request was not retried.")
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  const value = (() => {
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) } catch { return undefined }
  })()
  if (!response.ok || value?.error) {
    const status = value?.status ?? response.status
    throw new Error(status === 401 || status === 403 ? "Sign in with /login to create images."
      : status === 402 ? "Not enough Text allowance for prompt enhancement or Media allowance for rendering. Check /usage."
      : status === 429 ? "Dream is busy. Please try again later."
      : "Corleth Dream is unavailable. The request was not retried.")
  }
  const encoded = value?.data?.[0]?.b64_json
  if (value?.model !== "corleth-labs/dream" || !Array.isArray(value.data) || value.data.length !== 1 || typeof encoded !== "string") throw new Error("Dream did not return a valid image.")
  const bytes = Buffer.from(encoded, "base64")
  if (bytes.length < 33 || bytes.length > 24 * 1024 * 1024 || bytes.toString("base64") !== encoded
    || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
    || bytes.toString("ascii", 12, 16) !== "IHDR") throw new Error("Dream did not return a valid PNG.")
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  if (!width || !height || width > 4096 || height > 4096 || value.width !== width || value.height !== height) throw new Error("Dream returned invalid image dimensions.")
  signal.throwIfAborted()
  return { bytes, width, height }
}
