import { ALGO, jcs, sha256, scramble, type Envelope } from "./e2ee"
import { Route } from "./route"
import { readKeyset } from "./keyset"
import { verifyTdxQuote, replayRtmrs, runtimeEvents, type EventLogEntry, type TdxVerdict } from "./tdx"
import { verifyNvidiaGpus, type GpuEvidencePayload, type GpuResult } from "./gpu"

export class AttestationError extends Error {
  constructor(reason: string) {
    super(`Attestation failed: ${reason}`)
    this.name = "AttestationError"
  }
}
const fail = (reason: string): never => {
  throw new AttestationError(reason)
}
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) fail(reason)
}
const isHex = (v: unknown, bytes?: number): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]+$/.test(v) &&
  v.length % 2 === 0 &&
  (bytes === undefined || v.length === bytes * 2)
const parsed = (v: unknown, what: string): any => {
  if (typeof v !== "string") return v
  try {
    return JSON.parse(v)
  } catch {
    return fail(`${what} is malformed`)
  }
}
export const sha256Tag = (b: string | Uint8Array) => "sha256:" + sha256(b).toString("hex")

const CURRENT_TCB = ["UpToDate"]
const MAX_KEYSET_LIFETIME = 400 * 86400_000
const DIGEST = /^sha256:[0-9a-f]{64}$/

export interface Options {
  fetch?: typeof fetch
  now?: number
}

export interface CpuSummary {
  tcbStatus: string
  advisoryIds: string[]
  tcbCurrent: boolean
  mrTd: string
  composeHash: string
}

function cpuSummary(v: TdxVerdict, composeHash: string): CpuSummary {
  return {
    tcbStatus: v.tcbStatus,
    advisoryIds: v.advisoryIds,
    tcbCurrent: CURRENT_TCB.includes(v.tcbStatus),
    mrTd: v.report.mrTd,
    composeHash,
  }
}

function measured(verdict: TdxVerdict, eventLog: unknown) {
  check(!verdict.debug, "the CPU TEE runs in debug mode")
  const log = parsed(eventLog, "the event log") as EventLogEntry[]
  check(Array.isArray(log) && log.length, "the event log is missing")
  const replayed = replayRtmrs(log)
  check(
    replayed.every((r, i) => r === verdict.report.rtmr[i]),
    "the event log does not match the measured registers",
  )
  const events = runtimeEvents(log)
  const compose = events.filter((e) => e.event === "compose-hash")
  check(compose.length === 1, "the measured application is missing")
  const composeHash = compose[0]!.payload.toString("hex")
  check(/^[0-9a-f]{64}$/.test(composeHash), "the measured application is malformed")
  return { events, composeHash }
}

export interface GatewayAttestation {
  digest: string
  e2eeKey: string
  notAfter: number
  verifiedAt: number
  cpu: CpuSummary
}

export interface GatewayVerdict extends GatewayAttestation {
  route: Route
}

export async function verifyGateway(
  response: any,
  nonce: string,
  box: Envelope,
  opts: Options = {},
): Promise<GatewayVerdict> {
  const now = opts.now ?? Date.now()
  check(isHex(nonce, 32), "the check nonce is malformed")
  check(response && typeof response === "object", "the attestation report is malformed")
  check(typeof response.route === "string", "the model route is missing")
  const sealed = box.open("route", nonce, Buffer.from(response.route, "base64"))
  const route = Route.take(scramble("route", nonce, sealed))
  sealed.fill(0)
  check(route, "the model route is missing")
  const digest = response.keyset_digest
  check(typeof digest === "string" && DIGEST.test(digest), "the key set digest is missing")
  const reportData = sha256(jcs({ keyset_digest: digest, nonce, purpose: "aci.report_data.v1" })).toString("hex")
  check(reportData === response.report_data, "the report is not bound to this check's nonce")
  check(typeof response.keyset === "string", "the key set is missing")
  const sealedKeyset = box.open("keyset", nonce, Buffer.from(response.keyset, "base64"))
  const keys = readKeyset(scramble("keyset", nonce, sealedKeyset), digest, ALGO)
  sealedKeyset.fill(0)
  check(keys, "the key set does not match its attested digest")
  check(response.tee_type === "tdx", "the CPU TEE type is not supported")
  const evidence = response.evidence ?? {}
  check(typeof evidence.quote === "string", "the CPU TEE quote is missing")
  const verdict = await verifyTdxQuote(evidence.quote, { fetch: opts.fetch, now })
  check(verdict.report.reportData === reportData + "0".repeat(64), "the CPU TEE quote is not bound to the key set")
  const { composeHash } = measured(verdict, evidence.event_log)
  const notAfter = keys.notAfter
  check(Number.isFinite(notAfter) && notAfter > now, "the key set has expired")
  check(notAfter - now < MAX_KEYSET_LIFETIME, "the key set expiry is implausible")
  return {
    digest,
    e2eeKey: keys.e2eeKey,
    route,
    notAfter,
    verifiedAt: now,
    cpu: cpuSummary(verdict, composeHash),
  }
}

export interface ReceiptCheck {
  receiptId: string
  sessionId: string
  servedAt: number
}

export function verifyReceipt(
  receipt: any,
  gateway: GatewayAttestation,
  expect: { requestHashes: string[]; responseHash: string },
): ReceiptCheck {
  check(receipt && typeof receipt === "object" && receipt.object === "confidential.receipt", "the receipt is malformed")
  check(receipt.signature_verified === true, "the receipt signature is invalid")
  check(receipt.keyset_digest === gateway.digest, "the receipt was not signed by the attested service")
  check(expect.requestHashes.includes(receipt.request_hash), "the receipt records a different request")
  check(receipt.response_hash === expect.responseHash, "the reply was changed after it left the TEE")
  check(isHex(receipt.session_id, 32), "the receipt cites no attested session")
  check(typeof receipt.receipt_id === "string" && receipt.receipt_id.length <= 200, "the receipt is malformed")
  return {
    receiptId: receipt.receipt_id,
    sessionId: receipt.session_id,
    servedAt: Number(receipt.served_at) * 1000,
  }
}

export interface UpstreamAttestation {
  sessionId: string
  establishedAt: number
  expiresAt: number
  cpu: CpuSummary
  gpus: GpuResult[]
  gpuArch: string
  gpuCheckedAt: number
}

export async function verifySession(sessionId: string, session: any, opts: Options = {}): Promise<UpstreamAttestation> {
  const now = opts.now ?? Date.now()
  check(isHex(sessionId, 32), "the session id is malformed")
  check(session && typeof session === "object" && !Array.isArray(session), "the session is malformed")
  check(session.session_id === sessionId, "the session does not match the receipt")
  const all: any[] = Array.isArray(session.attestations) ? session.attestations : []
  check(all.length >= 1 && all.length <= 8, "the session evidence is malformed")
  let cpu: CpuSummary | undefined
  const gpus: GpuResult[] = []
  let gpuArch = ""
  let gpuCheckedAt = 0
  for (const a of all) {
    check(a && typeof a === "object", "the session evidence is malformed")
    check(typeof a.quote === "string", "the GPU machine quote is missing")
    const verdict = await verifyTdxQuote(a.quote, { fetch: opts.fetch, now })
    check(isHex(a.request_nonce, 32), "the GPU machine evidence has no nonce")
    check(
      typeof a.signing_address === "string" && /^0x[0-9a-fA-F]{40}$/.test(a.signing_address),
      "the GPU machine identity is malformed",
    )
    check(isHex(a.tls_cert_fingerprint, 32), "the GPU machine TLS key is missing")
    const bound = sha256(
      Buffer.concat([Buffer.from(a.signing_address.slice(2), "hex"), Buffer.from(a.tls_cert_fingerprint, "hex")]),
    ).toString("hex")
    check(verdict.report.reportData === bound + a.request_nonce, "the GPU machine quote is not bound to its identity")
    const { events, composeHash } = measured(verdict, a.event_log)
    cpu = cpuSummary(verdict, composeHash)
    const count = Number(a.num_gpus)
    check(Number.isSafeInteger(count) && count >= 1 && count <= 64, "the GPU machine has no GPUs")
    const boot = events.filter((e) => e.event === "gpu-attestation")
    check(boot.length === 1, "the GPUs were not attested at boot")
    const policy = parsed(boot[0]!.payload.toString("utf8"), "the GPU boot attestation")
    check(
      policy?.provider === "nvidia" &&
        policy.cc_mode === "on" &&
        policy.devtools === false &&
        policy.dbgstat === "disabled" &&
        policy.secboot === true,
      "the GPUs did not boot in confidential-computing mode",
    )
    check(policy.devices === count, "not every GPU was attested at boot")
    const payload = parsed(a.nvidia_payload, "the GPU evidence") as GpuEvidencePayload
    check(payload && payload.nonce === a.request_nonce, "the GPU evidence is not bound to the CPU quote")
    const gpu = await verifyNvidiaGpus(payload, { fetch: opts.fetch, now })
    check(gpu.overall === true, "NVIDIA did not verify the GPUs")
    check(gpu.gpus.length === count, "not every GPU was verified")
    gpus.push(...gpu.gpus)
    gpuArch = String(payload.arch || "")
    gpuCheckedAt = gpu.issuedAt
  }
  check(cpu, "the session evidence is empty")
  return {
    sessionId,
    establishedAt: Number(session.established_at) * 1000,
    expiresAt: Number(session.expires_at) * 1000,
    cpu,
    gpus,
    gpuArch,
    gpuCheckedAt,
  }
}
