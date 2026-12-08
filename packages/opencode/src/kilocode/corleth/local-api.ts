import crypto from "node:crypto"
import { AttestationError } from "./tee/verify"
import { E2eeError } from "./tee/e2ee"
import { confidentialFetch, lastAudit, registerConfidentialModel, runAttestation, type AuditRecord } from "./tee/client"
import { attestationLines } from "./tee/report"

type Fetch = (input: any, init?: any) => Promise<Response>

export interface ConfidentialModel {
  id: string
  name: string
}

export interface LocalApiOptions {
  port: () => number
  key: string
  base: string
  headers: () => Promise<Headers>
  models: () => Promise<ConfidentialModel[]>
  fetch: Fetch
  log?: (line: string) => void
}

export const MAX_BODY = 16 * 1024 * 1024
const HOSTS = new Set(["127.0.0.1", "localhost"])
const MODELS_FOR = 5 * 60_000

function error(status: number, message: string, code: string, type = "invalid_request_error") {
  return Response.json({ error: { message, type, param: null, code } }, { status })
}

function sameKey(given: string, key: string) {
  const a = crypto.createHash("sha256").update(given).digest()
  const b = crypto.createHash("sha256").update(key).digest()
  return crypto.timingSafeEqual(a, b)
}

export function localKey() {
  return "corleth-local-" + crypto.randomBytes(24).toString("base64url")
}

const unverified = (e: Error) => `The end-to-end encrypted reply could not be verified: ${e.message}`

function failure(e: unknown) {
  if (e instanceof AttestationError || e instanceof E2eeError)
    return error(502, unverified(e), "verification_failed", "server_error")
  if (e instanceof Error && e.name === "SignedOutError")
    return error(401, e.message, "signed_out", "authentication_error")
  if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError"))
    return error(499, "The request was cancelled.", "cancelled")
  return error(502, "The end-to-end encrypted request failed. Please try again.", "request_failed", "server_error")
}

function guarded(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const read = await reader.read()
        if (read.done) return controller.close()
        controller.enqueue(read.value)
      } catch (e) {
        const message =
          e instanceof AttestationError || e instanceof E2eeError
            ? unverified(e)
            : "The end-to-end encrypted stream failed. Please try again."
        const event = { error: { message, type: "server_error", param: null, code: "verification_failed" } }
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
        controller.close()
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

function auditLines(record: AuditRecord, model: string) {
  return attestationLines({
    model,
    checkedAt: record.at,
    durationMs: 0,
    encryption: "X25519 + AES-256-GCM",
    gateway: { ...record.gateway.cpu, keysExpire: record.gateway.notAfter },
    upstream: record.upstream,
    receiptId: record.receiptId,
  })
}

export function createLocalApi(opts: LocalApiOptions) {
  let catalog: { at: number; rows: Promise<ConfidentialModel[]> } | undefined
  const models = () => {
    if (catalog && Date.now() - catalog.at < MODELS_FOR) return catalog.rows
    const rows = opts.models().then((rows) => {
      for (const row of rows) registerConfidentialModel(row.id)
      return rows
    })
    const entry = { at: Date.now(), rows }
    catalog = entry
    rows.catch(() => {
      if (catalog === entry) catalog = undefined
    })
    return rows
  }

  async function chat(req: Request) {
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY)
      return error(413, "The request body is too large.", "request_too_large")
    const text = await req.text()
    if (Buffer.byteLength(text) > MAX_BODY) return error(413, "The request body is too large.", "request_too_large")
    let body: any
    try {
      body = JSON.parse(text)
    } catch {
      return error(400, "The request body is not valid JSON.", "invalid_json")
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return error(400, "The request body must be a JSON object.", "invalid_json")
    if (!Array.isArray(body.messages) || body.messages.length === 0)
      return error(400, "`messages` must be a non-empty array.", "invalid_messages")
    const available = await models()
    if (!available.length)
      return error(503, "No end-to-end encrypted model is available right now.", "model_unavailable", "server_error")
    const model = body.model === undefined || body.model === null || body.model === "" ? available[0]!.id : body.model
    if (!available.some((m) => m.id === model))
      return error(
        404,
        `The local API serves only end-to-end encrypted models: ${available.map((m) => m.id).join(", ")}.`,
        "model_not_found",
      )
    const headers = await opts.headers()
    headers.set("content-type", "application/json")
    const res = await confidentialFetch({
      model,
      base: opts.base,
      fetch: opts.fetch,
      strict: true,
      init: { method: "POST", headers, body: JSON.stringify({ ...body, model }), signal: req.signal },
    })
    if (!res.ok) {
      return new Response(res.body, {
        status: res.status,
        headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
      })
    }
    if (body.stream === true && res.body)
      return new Response(guarded(res.body), {
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      })
    return res
  }

  async function attestation(url: URL, signal: AbortSignal) {
    const available = await models()
    const first = available[0]
    if (!first)
      return error(503, "No end-to-end encrypted model is available right now.", "model_unavailable", "server_error")
    const name = (id: string) => available.find((m) => m.id === id)?.name ?? id
    if (url.searchParams.get("fresh") === "1") {
      const report = await runAttestation({
        model: first.id,
        base: opts.base,
        headers: await opts.headers(),
        fetch: opts.fetch,
        signal,
      })
      return Response.json({
        object: "attestation",
        verified: true,
        checked_at: report.checkedAt,
        checks: attestationLines({ model: name(first.id), ...report }),
      })
    }
    const last = lastAudit()
    if (!last)
      return Response.json({
        object: "attestation",
        verified: false,
        message: "No reply has been verified yet. Send a request, or add ?fresh=1 to run every check now.",
      })
    return Response.json({
      object: "attestation",
      verified: true,
      checked_at: last.at,
      checks: auditLines(last, name(last.model)),
    })
  }

  async function handle(req: Request): Promise<Response> {
    const host = (req.headers.get("host") ?? "").toLowerCase()
    const at = host.lastIndexOf(":")
    if (at < 0 || !HOSTS.has(host.slice(0, at)) || host.slice(at + 1) !== String(opts.port()))
      return error(403, "The local API accepts only requests addressed to 127.0.0.1 or localhost.", "forbidden_host")
    if (req.headers.has("origin") || req.method === "OPTIONS")
      return error(403, "The local API does not accept requests from web browsers.", "forbidden_origin")
    const auth = req.headers.get("authorization") ?? ""
    const given = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : ""
    if (!given || !sameKey(given, opts.key))
      return error(
        401,
        "Send the key printed by `corleth api` as `Authorization: Bearer <key>`.",
        "invalid_api_key",
        "authentication_error",
      )
    const url = new URL(req.url)
    const path = url.pathname.replace(/\/+$/, "")
    try {
      if (path === "/v1/chat/completions") {
        if (req.method !== "POST") return error(405, "Use POST for /v1/chat/completions.", "method_not_allowed")
        return await chat(req)
      }
      if (path === "/v1/models" || path === "/v1/attestation") {
        if (req.method !== "GET") return error(405, `Use GET for ${path}.`, "method_not_allowed")
        if (path === "/v1/attestation") return await attestation(url, req.signal)
        const available = await models()
        return Response.json({
          object: "list",
          data: available.map((m) => ({ id: m.id, object: "model", created: 0, owned_by: "corleth", name: m.name })),
        })
      }
      return error(
        404,
        "Not found. The local API serves /v1/chat/completions, /v1/models and /v1/attestation.",
        "not_found",
      )
    } catch (e) {
      return failure(e)
    }
  }

  return {
    async fetch(req: Request) {
      const started = Date.now()
      const res = await handle(req)
      opts.log?.(
        `${req.method} ${new URL(req.url).pathname} → ${res.status} (${((Date.now() - started) / 1000).toFixed(1)} s)`,
      )
      return res
    },
  }
}
