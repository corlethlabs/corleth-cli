import { beforeEach, expect, test as bunTest } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { appraiseNvidiaClaims, resetNvidiaJwksCache, verifyNvidiaGpus } from "../../../src/kilocode/corleth/tee/gpu"

const dir = path.join(import.meta.dir, "fixtures", "tee")
const hasEvidence = existsSync(path.join(dir, "nras-response.json"))
const load = (name: string, fallback: unknown): Promise<any> =>
  hasEvidence ? Bun.file(path.join(dir, name)).json() : Promise.resolve(fallback)
const payload = await load("nvidia-payload.json", { nonce: "", evidence_list: [] })
const response = await load("nras-response.json", [["JWT", "e30.e30.e30"], {}])
const jwks = await load("nras-jwks.json", { keys: [] })
const test = hasEvidence ? bunTest : bunTest.skip
const clone = <T>(v: T): T => structuredClone(v)
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString())
const overallJwt: string = response[0][1]
const IAT = claims(overallJwt).iat as number
const NOW = (IAT + 60) * 1000
const JWKS_URL = "https://nras.attestation.nvidia.com/.well-known/jwks.json"
const V4 = "https://nras.attestation.nvidia.com/v4/attest/gpu"
const V3 = "https://nras.attestation.nvidia.com/v3/attest/gpu"

function mock(opts: { nras?: unknown; jwks?: unknown[]; attestStatus?: Record<string, number> } = {}) {
  const calls: { url: string; init?: RequestInit }[] = []
  const jwksQueue = [...(opts.jwks ?? [jwks])]
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    if (url === JWKS_URL) return Response.json(jwksQueue.length > 1 ? jwksQueue.shift() : jwksQueue[0])
    const status = opts.attestStatus?.[url]
    if (status) return new Response("{}", { status })
    return Response.json(opts.nras ?? response)
  }) as unknown as typeof fetch
  return { fetcher, calls }
}

const run = (m = mock(), now = NOW, p = payload) => verifyNvidiaGpus(p, { fetch: m.fetcher, now })
const fails = (promise: Promise<unknown>, reason: string) =>
  expect(promise).rejects.toThrow(`GPU attestation failed: ${reason}`)

beforeEach(() => resetNvidiaJwksCache())

test("verifies the saved NRAS response and sends the nvtrust request shape", async () => {
  const m = mock()
  const verdict = await run(m)
  expect(verdict).toMatchObject({
    overall: true,
    nonce: payload.nonce,
    issuedAt: IAT * 1000,
    expiresAt: (IAT + 3600) * 1000,
  })
  expect(verdict.gpus).toHaveLength(2)
  for (const [i, gpu] of verdict.gpus.entries())
    expect(gpu).toMatchObject({
      id: `GPU-${i}`,
      arch: "BLACKWELL",
      model: "GB110",
      measurementsMatch: true,
      secureBoot: true,
      debugDisabled: true,
      driverVersion: "595.91.07",
      vbiosVersion: "97.10.64.00.0C",
    })
  const attest = m.calls[0]!
  expect(attest.url).toBe(V4)
  expect(attest.init?.method).toBe("POST")
  expect(attest.init?.redirect).toBe("error")
  expect(attest.init?.signal).toBeInstanceOf(AbortSignal)
  const body = JSON.parse(String(attest.init?.body))
  expect(Object.keys(body).sort()).toEqual(["arch", "claims_version", "evidence_list", "nonce"])
  expect(body).toMatchObject({ nonce: payload.nonce, arch: "BLACKWELL", claims_version: "3.0" })
  expect(body.evidence_list).toEqual(
    payload.evidence_list.map((e: any) => ({ evidence: e.evidence, certificate: e.certificate })),
  )
  expect(m.calls.map((c) => c.url)).toEqual([V4, JWKS_URL])
})

test("caches the JWKS for an hour", async () => {
  const m = mock()
  await run(m)
  await run(m, NOW + 1000)
  expect(m.calls.filter((c) => c.url === JWKS_URL)).toHaveLength(1)
  await run(m, NOW + 3_600_000)
  expect(m.calls.filter((c) => c.url === JWKS_URL)).toHaveLength(2)
})

test("refetches the JWKS once for an unknown kid", async () => {
  const stale = { keys: jwks.keys.slice(0, -1) }
  const m = mock({ jwks: [stale, jwks] })
  await run(m)
  expect(m.calls.filter((c) => c.url === JWKS_URL)).toHaveLength(2)
  resetNvidiaJwksCache()
  await fails(run(mock({ jwks: [stale] })), "unknown signing key")
})

test("falls back to v3 when v4 is not available", async () => {
  const m = mock({ attestStatus: { [V4]: 404 } })
  await run(m)
  expect(m.calls.map((c) => c.url).slice(0, 2)).toEqual([V4, V3])
})

test("rejects a tampered token signature", async () => {
  const [h, p, s] = overallJwt.split(".") as [string, string, string]
  const sig = Buffer.from(s, "base64url")
  sig[40]! ^= 1
  const nras = clone(response)
  nras[0][1] = `${h}.${p}.${sig.toString("base64url")}`
  await fails(run(mock({ nras })), "token signature is invalid")
})

test("rejects tampered claims under the original signature", async () => {
  const [h, , s] = overallJwt.split(".")
  const forged = Buffer.from(
    JSON.stringify({ ...claims(overallJwt), "x-nvidia-overall-att-result": true, exp: IAT + 99999 }),
  ).toString("base64url")
  const nras = clone(response)
  nras[0][1] = `${h}.${forged}.${s}`
  await fails(run(mock({ nras })), "token signature is invalid")
})

test("rejects a wrong nonce", async () => {
  await fails(run(mock(), NOW, { ...payload, nonce: "00".repeat(32) }), "nonce does not match")
})

test("rejects an expired token", async () => {
  await fails(run(mock(), (IAT + 3600 + 61) * 1000), "token has expired")
})

test("rejects a token issued in the future", async () => {
  await fails(run(mock(), (IAT - 120) * 1000), "token issued in the future")
})

test("rejects per-GPU tokens that are not bound to the overall token", async () => {
  const nras = clone(response)
  ;[nras[1]["GPU-0"], nras[1]["GPU-1"]] = [nras[1]["GPU-1"], nras[1]["GPU-0"]]
  await fails(run(mock({ nras })), "GPU result is not bound to the overall result")
})

test("rejects a JWKS key that does not match its certificate", async () => {
  const bad = clone(jwks)
  const signer = bad.keys.at(-1)
  Object.assign(signer, { x: bad.keys[0].x, y: bad.keys[0].y })
  await fails(run(mock({ jwks: [bad] })), "signing key does not match its certificate")
})

test("rejects a certificate chain that does not reach the pinned root", async () => {
  const bad = clone(jwks)
  const signer = bad.keys.at(-1)
  signer.x5c[1] = bad.keys[0].x5c[1]
  await fails(run(mock({ jwks: [bad] })), "signing certificate chain is not trusted")
  resetNvidiaJwksCache()
  const short = clone(jwks)
  short.keys.at(-1).x5c = short.keys.at(-1).x5c.slice(0, 1)
  await fails(run(mock({ jwks: [short] })), "signing certificate chain is not trusted")
})

test("rejects a signing certificate outside its validity window", async () => {
  await fails(run(mock(), NOW + 86_400_000), "signing certificate is not valid now")
})

test("sanitizes service errors and timeouts", async () => {
  await fails(run(mock({ attestStatus: { [V4]: 400 } })), "attestation service returned HTTP 400")
  const timeout = (async () => {
    throw new DOMException("timed out", "TimeoutError")
  }) as unknown as typeof fetch
  await fails(verifyNvidiaGpus(payload, { fetch: timeout, now: NOW }), "attestation service timed out")
  await fails(run(mock({ nras: { error: "x" } })), "unexpected attestation response")
})

test("rejects invalid input before any network call", async () => {
  const never = (async () => {
    throw new Error("must not call")
  }) as unknown as typeof fetch
  await fails(verifyNvidiaGpus({ ...payload, nonce: "abc" }, { fetch: never }), "invalid nonce")
  await fails(verifyNvidiaGpus({ ...payload, evidence_list: [] }, { fetch: never }), "invalid evidence")
  const mixed = {
    ...payload,
    evidence_list: [{ ...payload.evidence_list[0], arch: "HOPPER" }, payload.evidence_list[1]],
  }
  await fails(verifyNvidiaGpus(mixed, { fetch: never }), "invalid evidence")
})

const overall = claims(overallJwt)
const gpus = Object.fromEntries(Object.entries(response[1] as Record<string, string>).map(([id, t]) => [id, claims(t)]))
const appraise =
  (o = overall, g = gpus, p = payload) =>
  () =>
    appraiseNvidiaClaims(p, o, g)
const withGpu = (patch: Record<string, unknown>) => ({ ...gpus, "GPU-1": { ...gpus["GPU-1"], ...patch } })

test("policy accepts the real claims", () => {
  expect(appraise()().gpus.map((g) => g.id)).toEqual(["GPU-0", "GPU-1"])
})

test("policy rejects an overall false result", () => {
  expect(appraise({ ...overall, "x-nvidia-overall-att-result": false })).toThrow(
    "GPU attestation failed: overall attestation result is false",
  )
})

test.each([
  [{ measres: "fail" }, "measurements do not match"],
  [{ secboot: false }, "secure boot is off"],
  [{ dbgstat: "enabled" }, "debug mode is enabled"],
  [{ "x-nvidia-gpu-arch-check": false }, "architecture check failed"],
  [{ "x-nvidia-gpu-attestation-report-signature-verified": false }, "attestation report signature is invalid"],
  [
    {
      "x-nvidia-gpu-attestation-report-cert-chain": {
        "x-nvidia-cert-status": "valid",
        "x-nvidia-cert-ocsp-status": "revoked",
      },
    },
    "device certificate chain is invalid",
  ],
  [{ "x-nvidia-gpu-driver-rim-version-match": false }, "driver version does not match reference values"],
  [{ "x-nvidia-gpu-vbios-rim-signature-verified": undefined }, "vbios reference values signature is invalid"],
])("policy rejects GPU claim %p", (patch, reason) => {
  expect(appraise(overall, withGpu(patch))).toThrow(`GPU attestation failed: ${reason}`)
})

test("policy requires one result per evidence entry", () => {
  const { "GPU-1": _, ...one } = gpus
  expect(appraise(overall, one)).toThrow("GPU count does not match evidence")
  const three = { ...payload, evidence_list: [...payload.evidence_list, payload.evidence_list[0]] }
  expect(appraise(overall, gpus, three)).toThrow("GPU count does not match evidence")
})
