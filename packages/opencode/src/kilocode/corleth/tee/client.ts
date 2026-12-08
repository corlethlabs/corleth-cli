import crypto from "node:crypto"
import { encryptRequest, decryptObject, envelope, scramble, scrambler, E2eeError, ALGO, type E2eeContext } from "./e2ee"
import type { Route, RouteLink } from "./route"
import {
  AttestationError,
  verifyGateway,
  verifyReceipt,
  verifySession,
  sha256Tag,
  type GatewayAttestation,
  type GatewayVerdict,
  type UpstreamAttestation,
  type Options,
} from "./verify"

export const verifiers = { gateway: verifyGateway, session: verifySession }

const confidentialModels = new Set<string>()
export const isE2eeModelId = (id: unknown): id is string => typeof id === "string" && id.endsWith("-e2ee")
export function registerConfidentialModel(id: string) {
  confidentialModels.add(id)
}
export function isConfidentialModel(id: unknown): id is string {
  return typeof id === "string" && confidentialModels.has(id)
}
export function confidentialModelOf(body: unknown): string | undefined {
  if (!confidentialModels.size || typeof body !== "string" || body.length > 64 * 1024 * 1024) return
  const match = /"model"\s*:\s*"([^"\\]{1,200})"/.exec(body.slice(0, 4096))
  if (match) return isConfidentialModel(match[1]) ? match[1] : undefined
  if (![...confidentialModels].some((id) => body.includes(JSON.stringify(id)))) return
  try {
    const id = JSON.parse(body)?.model
    return isConfidentialModel(id) ? id : undefined
  } catch {
    return
  }
}

const ENVELOPE_KEYS: Record<string, string> = {
  "https://corleth.com": "9cfe54a0076f265a36f85e12a0f24a434ab075c49f4bde97c6b54fc53eaccc10",
}
export function envelopeKey(base: string) {
  const origin = URL.canParse(base) ? new URL(base).origin : ""
  const key = ENVELOPE_KEYS[origin] ?? process.env.CORLETH_ENVELOPE_KEY
  if (!key || !/^[0-9a-f]{64}$/.test(key))
    throw new AttestationError("this Corleth service has no known encryption key")
  return key
}

const GATEWAY_TTL = 10 * 60_000
const REFRESH_AHEAD = 2 * 60_000
const DEFAULT_MAX_TOKENS = 32768
const SESSION_CACHE = 32
const AUDIT_TIMEOUT = 90_000
const SESSION_SLACK = 10 * 60_000

type Fetch = (input: any, init?: any) => Promise<Response>

interface Gateway {
  att: GatewayAttestation
  route: Route
}

interface State {
  gateway?: Gateway & { expires: number }
  gatewayPending?: Promise<Gateway>
  sessions: Map<string, Promise<UpstreamAttestation>>
  audits: Set<Promise<void>>
  failure?: Error
  last?: AuditRecord
}
const state: State = { sessions: new Map(), audits: new Set() }

export interface AttestationStatus {
  checking?: "hardware" | "gpu"
  refresh?: boolean
  result?: "verified" | "failed"
}
let observer: ((status: AttestationStatus) => void) | undefined
const checks = new Map<number, { checking: "hardware" | "gpu"; refresh: boolean }>()
let checkSeq = 0
const verified = new Set<"hardware" | "gpu">()

export function setAttestationObserver(next: ((status: AttestationStatus) => void) | undefined) {
  observer = next
  return () => {
    if (observer === next) observer = undefined
  }
}

function notify(result?: AttestationStatus["result"]) {
  if (!observer) return
  const current = [...checks.values()]
  const shown = current.find((c) => c.checking === "hardware") ?? current[0]
  try {
    observer(shown ? { ...shown } : { result })
  } catch {}
}

function tracked<T>(checking: "hardware" | "gpu", work: Promise<T>): Promise<T> {
  const id = ++checkSeq
  checks.set(id, { checking, refresh: verified.has(checking) })
  notify()
  return work.then(
    (value) => {
      checks.delete(id)
      verified.add(checking)
      notify("verified")
      return value
    },
    (error) => {
      checks.delete(id)
      notify("failed")
      throw error
    },
  )
}

export interface AuditRecord {
  at: number
  model: string
  receiptId: string
  gateway: GatewayAttestation
  upstream: UpstreamAttestation
}

export function lastAudit() {
  return state.last
}

export function resetConfidentialState() {
  state.gateway = undefined
  state.gatewayPending = undefined
  state.sessions.clear()
  state.audits.clear()
  state.failure = undefined
  state.last = undefined
  checks.clear()
  verified.clear()
}

interface Endpoint {
  base: string
  headers: Headers
  fetch: Fetch
  verify?: Options
  signal?: AbortSignal
}

function headersFrom(source: Headers) {
  const h = new Headers()
  for (const key of ["authorization", "x-corleth-client", "x-corleth-version"]) {
    const v = source.get(key)
    if (v) h.set(key, v)
  }
  return h
}

async function getJson(
  ep: Endpoint,
  path: string,
  what: string,
  limit = 32 * 1024 * 1024,
  extra?: Record<string, string>,
) {
  const signal = ep.signal
    ? AbortSignal.any([ep.signal, AbortSignal.timeout(AUDIT_TIMEOUT)])
    : AbortSignal.timeout(AUDIT_TIMEOUT)
  const headers = headersFrom(ep.headers)
  for (const [k, v] of Object.entries(extra ?? {})) headers.set(k, v)
  const res = await ep.fetch(`${ep.base}/confidential/${path}`, {
    headers,
    redirect: "error",
    signal,
  })
  const text = await res.text()
  if (!res.ok) {
    let message = ""
    try {
      message = JSON.parse(text)?.error?.message ?? ""
    } catch {}
    throw new AttestationError(`could not fetch the ${what}${message ? `: ${message}` : ` (HTTP ${res.status})`}`)
  }
  if (text.length > limit) throw new AttestationError(`the ${what} is too large`)
  try {
    return JSON.parse(text)
  } catch {
    throw new AttestationError(`the ${what} is malformed`)
  }
}

export async function attestGateway(ep: Endpoint): Promise<GatewayVerdict> {
  const nonce = crypto.randomBytes(32).toString("hex")
  const box = envelope(envelopeKey(ep.base))
  const response = await getJson(ep, `attestation?nonce=${nonce}`, "attestation report", 4 * 1024 * 1024, {
    "x-corleth-envelope": box.header,
  })
  return verifiers.gateway(response, nonce, box, ep.verify)
}

async function gateway(ep: Endpoint, fresh = false, background = false): Promise<Gateway> {
  const now = Date.now()
  if (!fresh && !background && state.gateway && state.gateway.expires > now) {
    if (state.gateway.expires - now < REFRESH_AHEAD && !state.gatewayPending) gateway(ep, false, true).catch(() => {})
    return state.gateway
  }
  if (!fresh && state.gatewayPending) return state.gatewayPending
  const pending = tracked("hardware", attestGateway(ep))
    .then(({ route, ...att }) => {
      const gw = { att, route }
      state.gateway = { ...gw, expires: Math.min(att.verifiedAt + GATEWAY_TTL, att.notAfter) }
      return gw
    })
    .finally(() => {
      if (state.gatewayPending === pending) state.gatewayPending = undefined
    })
  if (!fresh) state.gatewayPending = pending
  return pending
}

function session(ep: Endpoint, id: string, fresh = false) {
  const cached = !fresh && state.sessions.get(id)
  if (cached) return cached
  const pending = tracked(
    "gpu",
    getJson(ep, `sessions/${id}`, "GPU machine attestation").then((s) => verifiers.session(id, s, ep.verify)),
  )
  state.sessions.set(id, pending)
  pending.catch(() => state.sessions.get(id) === pending && state.sessions.delete(id))
  while (state.sessions.size > SESSION_CACHE) state.sessions.delete(state.sessions.keys().next().value!)
  return pending
}

async function audit(
  ep: Endpoint,
  model: string,
  att: GatewayAttestation,
  receiptId: string,
  requestHashes: string[],
  responseHash: string,
  fresh = false,
) {
  const receipt = await getJson(ep, `receipts/${encodeURIComponent(receiptId)}`, "signed receipt", 1024 * 1024)
  const checked = verifyReceipt(receipt, att, { requestHashes, responseHash })
  const upstream = await session(ep, checked.sessionId, fresh)
  if (
    Number.isFinite(upstream.establishedAt) &&
    Number.isFinite(upstream.expiresAt) &&
    (checked.servedAt < upstream.establishedAt - SESSION_SLACK || checked.servedAt > upstream.expiresAt + SESSION_SLACK)
  )
    throw new AttestationError("the reply was served outside its attested session")
  const record = { at: Date.now(), model, receiptId: checked.receiptId, gateway: att, upstream }
  state.last = record
  return record
}

async function settleAudits() {
  while (state.audits.size) await Promise.allSettled([...state.audits])
  const failure = state.failure
  if (failure) {
    state.failure = undefined
    throw failure
  }
}

const asciiJson = (s: string) =>
  s.replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
function requestHashes(plain: unknown, bind: RouteLink["bind"]) {
  const text = JSON.stringify(plain)
  const ascii = asciiJson(text)
  return (ascii === text ? [text] : [text, ascii]).map((t) => {
    const bytes = bind(t)
    const tag = sha256Tag(bytes)
    bytes.fill(0)
    return tag
  })
}

const KEEP = new Set(["id", "object", "created", "model", "choices", "usage"])
const KEEP_CHOICE = new Set(["index", "delta", "message", "finish_reason", "logprobs"])
const KEEP_MESSAGE = new Set(["role", "content", "reasoning", "reasoning_content", "refusal", "tool_calls", "audio"])
const KEEP_TOOL_CALL = new Set(["index", "id", "type"])
const KEEP_FUNCTION = new Set(["name", "arguments"])
const KEEP_USAGE = new Set([
  "prompt_tokens",
  "completion_tokens",
  "total_tokens",
  "prompt_tokens_details",
  "completion_tokens_details",
])
const pick = (obj: unknown, keep: Set<string>) =>
  Object.fromEntries(Object.entries(obj && typeof obj === "object" ? obj : {}).filter(([k]) => keep.has(k)))
function present(obj: Record<string, any>, model: string) {
  const out = pick(obj, KEEP)
  if ("model" in out) out.model = model
  if (Array.isArray(out.choices))
    out.choices = out.choices.map((c: unknown) => {
      const choice = pick(c, KEEP_CHOICE)
      for (const key of ["delta", "message"]) {
        if (!(key in choice)) continue
        const message = pick(choice[key], KEEP_MESSAGE)
        if (Array.isArray(message.tool_calls))
          message.tool_calls = message.tool_calls.map((t: any) => ({
            ...pick(t, KEEP_TOOL_CALL),
            ...(t?.function ? { function: pick(t.function, KEEP_FUNCTION) } : {}),
          }))
        choice[key] = message
      }
      return choice
    })
  if (out.usage && typeof out.usage === "object") {
    const usage: Record<string, any> = {}
    for (const [k, v] of Object.entries(out.usage)) if (KEEP_USAGE.has(k)) usage[k] = v
    if (typeof out.usage.reasoning_tokens === "number" && !usage.completion_tokens_details)
      usage.completion_tokens_details = { reasoning_tokens: out.usage.reasoning_tokens }
    out.usage = usage
  }
  return out
}

function prepare(body: Record<string, any>, stand: string) {
  const plain: Record<string, any> = { ...body, model: stand }
  if (plain.max_tokens === undefined && plain.max_completion_tokens === undefined) plain.max_tokens = DEFAULT_MAX_TOKENS
  if (plain.stream === true) plain.stream_options = { ...(plain.stream_options ?? {}), include_usage: true }
  return plain
}

function checkHeaders(res: Response, att: GatewayAttestation) {
  if (res.headers.get("x-e2ee-applied") !== "true" || res.headers.get("x-e2ee-version") !== "2.1")
    throw new E2eeError("the reply was not end-to-end encrypted")
  const algo = res.headers.get("x-e2ee-algo")
  if (algo && algo !== ALGO) throw new E2eeError("the reply used an unexpected cipher")
  const digest = res.headers.get("x-aci-keyset-digest")
  if (digest && digest !== att.digest) {
    state.gateway = undefined
    throw new AttestationError("the service's keys changed during the request; try again")
  }
  const receiptId = res.headers.get("x-receipt-id")
  if (!receiptId || receiptId.length > 200) throw new AttestationError("the reply has no signed receipt")
  return receiptId
}

function errorResponse(status: number, message: string) {
  return new Response(JSON.stringify({ error: { message, type: "confidential_error" } }), {
    status,
    headers: { "content-type": "application/json" },
  })
}

export interface ConfidentialRequest {
  model: string
  base: string
  init: RequestInit & { body: string }
  fetch: Fetch
  verify?: Options
  fresh?: boolean
  strict?: boolean
  onAudit?: (record: AuditRecord) => void
}

export async function confidentialFetch(req: ConfidentialRequest): Promise<Response> {
  const headers = new Headers(req.init.headers)
  const ep: Endpoint = {
    base: req.base,
    headers,
    fetch: req.fetch,
    verify: req.verify,
    signal: undefined,
  }
  await settleAudits()
  let body: Record<string, any>
  try {
    body = JSON.parse(req.init.body)
  } catch {
    return errorResponse(400, "The request body is not valid JSON.")
  }
  const { att, route } = await gateway(ep, req.fresh)
  req.init.signal?.throwIfAborted()
  const link = route.link()
  const plain = prepare(body, link.stand)
  const hashes = requestHashes(plain, link.bind)
  const encrypted = encryptRequest(plain, att.e2eeKey, Date.now(), link.bind)
  const box = envelope(envelopeKey(req.base))
  const nonce = encrypted.ctx.nonce
  for (const [k, v] of Object.entries(encrypted.headers)) headers.set(k, v)
  headers.set("x-corleth-envelope", box.header)
  headers.set("content-type", "application/octet-stream")
  headers.delete("content-length")
  const bytes = link.bind(JSON.stringify(encrypted.body))
  const scrambled = scramble("request", nonce, bytes)
  bytes.fill(0)
  const sealed = box.seal("request", nonce, scrambled)
  scrambled.fill(0)
  const res = await req.fetch(`${req.base}/confidential/chat/completions`, {
    ...req.init,
    method: "POST",
    headers,
    body: sealed,
  })
  if (!res.ok) return res
  const receiptId = checkHeaders(res, att)
  const run = (responseHash: string) =>
    audit(ep, req.model, att, receiptId, hashes, responseHash, req.fresh).then((record) => {
      req.onAudit?.(record)
      return record
    })
  const outer = box.stream("reply")
  const inner = scrambler("reply", nonce)
  const unseal = (bytes: Uint8Array) => inner.update(outer.update(bytes))
  if (plain.stream === true)
    return streamReply(
      res,
      encrypted.ctx,
      unseal,
      link.hider(),
      req.model,
      run,
      req.fresh === true || req.strict === true,
      req.strict === true,
    )
  const raw = unseal(Buffer.from(await res.arrayBuffer()))
  const responseHash = sha256Tag(raw)
  const shown = link.hide(raw)
  raw.fill(0)
  let obj: Record<string, any>
  try {
    obj = decryptObject(encrypted.ctx, JSON.parse(shown.toString("utf8")), false)
  } catch (e) {
    throw e instanceof E2eeError ? e : new E2eeError("the reply is malformed")
  }
  await run(responseHash)
  return new Response(JSON.stringify(present(obj, req.model)), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

function streamReply(
  res: Response,
  ctx: E2eeContext,
  unseal: (bytes: Uint8Array) => Buffer,
  hider: ReturnType<RouteLink["hider"]>,
  model: string,
  run: (responseHash: string) => Promise<unknown>,
  awaitAlways: boolean,
  holdDone = false,
): Response {
  if (!res.body) throw new E2eeError("the reply is empty")
  const reader = res.body.getReader()
  const hash = crypto.createHash("sha256")
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  let pending = ""
  let toolCalls = false
  let done = false
  let emitted = 0
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, text: string) => {
    emitted++
    controller.enqueue(encoder.encode(text))
  }
  const emit = (controller: ReadableStreamDefaultController<Uint8Array>, line: string) => {
    if (!line.startsWith("data:")) {
      if (line.startsWith(":")) send(controller, line + "\n\n")
      return
    }
    const data = line.slice(5).trimStart()
    if (data === "[DONE]") {
      done = true
      if (!holdDone) send(controller, "data: [DONE]\n\n")
      return
    }
    let obj: any
    try {
      obj = JSON.parse(data)
    } catch {
      throw new E2eeError("the reply stream is malformed")
    }
    if (obj && typeof obj === "object" && obj.error && obj.e2ee_mac === undefined && obj.choices === undefined) {
      const code =
        typeof obj.error?.code === "string" && /^[a-z_]{1,40}$/.test(obj.error.code) ? obj.error.code : undefined
      send(
        controller,
        `data: ${JSON.stringify({ error: { message: "The confidential model stopped with an error. Please try again.", code } })}\n\n`,
      )
      return
    }
    const plain = decryptObject(ctx, obj, true)
    if ((plain.choices ?? []).some((c: any) => c?.finish_reason === "tool_calls")) toolCalls = true
    send(controller, `data: ${JSON.stringify(present(plain, model))}\n\n`)
  }
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const before = emitted
          let ended = false
          while (emitted === before && !ended) {
            const read = await reader.read()
            ended = read.done
            const value = read.value && read.value.length ? unseal(read.value) : undefined
            if (value) {
              hash.update(value)
              pending += decoder.decode(hider.push(value), { stream: true })
              value.fill(0)
              let at: number
              while ((at = pending.indexOf("\n")) >= 0) {
                const line = pending.slice(0, at).replace(/\r$/, "")
                pending = pending.slice(at + 1)
                if (line) emit(controller, line)
              }
              if (pending.length > 64 * 1024 * 1024) throw new E2eeError("the reply stream is malformed")
            }
          }
          if (!ended) return
          pending += decoder.decode(hider.end())
          if (pending.trim()) emit(controller, pending.trim())
          if (!done) throw new E2eeError("the reply ended early")
          const audited = run("sha256:" + hash.digest("hex"))
          if (toolCalls && !awaitAlways) {
            const tracked: Promise<void> = audited.then(
              () => {},
              (e) => {
                state.failure = e instanceof Error ? e : new AttestationError(String(e))
              },
            )
            tracked.finally(() => state.audits.delete(tracked))
            state.audits.add(tracked)
          } else await audited
          if (holdDone) controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        } catch (e) {
          reader.cancel().catch(() => {})
          controller.error(e)
        }
      },
      cancel(reason) {
        return reader.cancel(reason)
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  )
}

export interface AttestationReport {
  checkedAt: number
  durationMs: number
  encryption: string
  gateway: GatewayAttestation["cpu"] & { keysExpire: number }
  upstream: UpstreamAttestation
  receiptId: string
}

export async function runAttestation(opts: {
  model: string
  base: string
  headers: Headers
  fetch: Fetch
  verify?: Options
  signal?: AbortSignal
}): Promise<AttestationReport> {
  const started = Date.now()
  await settleAudits().catch(() => {})
  let record: AuditRecord | undefined
  const res = await confidentialFetch({
    onAudit: (r) => (record = r),
    model: opts.model,
    base: opts.base,
    fetch: opts.fetch,
    verify: opts.verify,
    fresh: true,
    init: {
      method: "POST",
      headers: opts.headers,
      signal: opts.signal,
      body: JSON.stringify({
        model: opts.model,
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        max_tokens: 16,
        stream: false,
      }),
    },
  })
  if (!res.ok) {
    let message = `HTTP ${res.status}`
    try {
      message = (await res.json())?.error?.message ?? message
    } catch {}
    throw new AttestationError(`the test request failed: ${message}`)
  }
  await res.arrayBuffer()
  if (!record) throw new AttestationError("the test request was not audited")
  return {
    checkedAt: record.at,
    durationMs: Date.now() - started,
    encryption: "X25519 + AES-256-GCM",
    gateway: { ...record.gateway.cpu, keysExpire: record.gateway.notAfter },
    upstream: record.upstream,
    receiptId: record.receiptId,
  }
}
