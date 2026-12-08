import { afterEach, beforeEach, expect, test } from "bun:test"
import { createLocalApi, localKey, type ConfidentialModel } from "../../../src/kilocode/corleth/local-api"
import { resetConfidentialState, verifiers } from "../../../src/kilocode/corleth/tee/client"
import { BASE, MODEL, RELAY_KEY, UPSTREAM, enclave, original } from "./fixtures/tee-enclave"

const PORT = 8787
const KEY = localKey()
const HOST = `127.0.0.1:${PORT}`

class SignedOutError extends Error {
  override name = "SignedOutError"
}

function api(
  fetcher: ReturnType<typeof enclave>["fetcher"],
  opts: { models?: ConfidentialModel[]; signedOut?: boolean } = {},
) {
  const log: string[] = []
  const server = createLocalApi({
    port: () => PORT,
    key: KEY,
    base: BASE,
    headers: async () => {
      if (opts.signedOut) throw new SignedOutError("Sign in with corleth login to use the local API.")
      return new Headers({ authorization: "Bearer device-token" })
    },
    models: async () => opts.models ?? [{ id: MODEL, name: "Test Model (E2EE)" }],
    fetch: fetcher,
    log: (line) => log.push(line),
  })
  return { server, log }
}

function call(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; key?: string | null } = {},
) {
  const headers = new Headers({ host: HOST, ...init.headers })
  if (init.key !== null) headers.set("authorization", `Bearer ${init.key ?? KEY}`)
  if (init.body !== undefined) headers.set("content-type", "application/json")
  return new Request(`http://${HOST}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers,
    body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
  })
}

const chat = (extra: Record<string, unknown> = {}) => ({
  model: MODEL,
  messages: [{ role: "user", content: "the secret phrase is aubergine" }],
  ...extra,
})

async function events(res: Response) {
  return (await res.text())
    .split("\n\n")
    .filter((b) => b.startsWith("data: "))
    .map((b) => b.slice(6))
}

beforeEach(() => {
  resetConfidentialState()
  process.env.CORLETH_ENVELOPE_KEY = RELAY_KEY
})
afterEach(() => {
  delete process.env.CORLETH_ENVELOPE_KEY
  verifiers.gateway = original.gateway
  verifiers.session = original.session
})

test("only keyed requests to the loopback address from programs, not browsers, are served", async () => {
  const e = enclave()
  const { server } = api(e.fetcher)
  const status = async (req: Request) => {
    const res = await server.fetch(req)
    return [res.status, (await res.json()).error?.code]
  }
  expect(await status(call("/v1/models", { key: null }))).toEqual([401, "invalid_api_key"])
  expect(await status(call("/v1/models", { key: KEY + "x" }))).toEqual([401, "invalid_api_key"])
  expect(await status(call("/v1/models", { key: null, headers: { authorization: KEY } }))).toEqual([
    401,
    "invalid_api_key",
  ])
  expect(await status(call("/v1/models", { headers: { host: "attacker.example:8787" } }))).toEqual([
    403,
    "forbidden_host",
  ])
  expect(await status(call("/v1/models", { headers: { host: "127.0.0.1:9999" } }))).toEqual([403, "forbidden_host"])
  expect(await status(call("/v1/models", { headers: { host: "127.0.0.1" } }))).toEqual([403, "forbidden_host"])
  expect(await status(call("/v1/models", { headers: { origin: "https://example.com" } }))).toEqual([
    403,
    "forbidden_origin",
  ])
  expect(await status(call("/v1/chat/completions", { method: "OPTIONS" }))).toEqual([403, "forbidden_origin"])
  expect(await status(call("/v1/chat/completions"))).toEqual([405, "method_not_allowed"])
  expect(await status(call("/v1/embeddings", { body: {} }))).toEqual([404, "not_found"])
  expect(await status(call("/v1/models", { headers: { host: `localhost:${PORT}` } }))).toEqual([200, undefined])
  expect(e.seen.calls).toEqual([])
})

test("lists only the end-to-end encrypted models and refuses any other model before contacting Corleth", async () => {
  const e = enclave()
  const { server } = api(e.fetcher)
  const list = await (await server.fetch(call("/v1/models"))).json()
  expect(list).toEqual({
    object: "list",
    data: [{ id: MODEL, object: "model", created: 0, owned_by: "corleth", name: "Test Model (E2EE)" }],
  })
  const res = await server.fetch(call("/v1/chat/completions", { body: chat({ model: "deepseek-v4.1-flash" }) }))
  expect(res.status).toBe(404)
  const body = await res.json()
  expect(body.error.code).toBe("model_not_found")
  expect(body.error.message).toContain(MODEL)
  for (const bad of ["{", "[]", JSON.stringify({ model: MODEL }), JSON.stringify(chat({ messages: [] }))])
    expect((await server.fetch(call("/v1/chat/completions", { body: bad }))).status).toBe(400)
  expect(e.seen.calls).toEqual([])
})

test("a streamed request is encrypted, and the reply is decrypted and verified before [DONE]", async () => {
  const e = enclave()
  const { server, log } = api(e.fetcher)
  const res = await server.fetch(call("/v1/chat/completions", { body: chat({ model: undefined, stream: true }) }))
  expect(res.status).toBe(200)
  expect(res.headers.get("content-type")).toBe("text/event-stream")
  const data = await events(res)
  expect(data.at(-1)).toBe("[DONE]")
  const objects = data.slice(0, -1).map((d) => JSON.parse(d))
  expect(objects.map((o) => o.choices[0]?.delta?.content ?? "").join("")).toBe("Hello world")
  expect(objects.every((o) => o.model === MODEL)).toBe(true)
  expect(e.seen.calls.at(-1)).toBe(`/v1/confidential/sessions/${e.upstream.sessionId}`)
  expect(JSON.stringify(e.seen.wire[0])).not.toContain("aubergine")
  for (const bytes of e.seen.transit) expect(bytes.toString("latin1")).not.toContain("aubergine")
  expect(e.seen.plain[0].messages[0].content).toBe("the secret phrase is aubergine")
  expect(log).toHaveLength(1)
  expect(log[0]).toMatch(/^POST \/v1\/chat\/completions → 200 \(\d+\.\d s\)$/)
})

test("a buffered request returns the verified reply as JSON", async () => {
  const e = enclave()
  const { server } = api(e.fetcher)
  const res = await server.fetch(call("/v1/chat/completions", { body: chat() }))
  expect(res.status).toBe(200)
  const body = await res.json()
  expect(body.choices[0].message.content).toBe("ok")
  expect(body.model).toBe(MODEL)
})

test("a reply that fails verification is an error, never an answer", async () => {
  const e = enclave()
  const { server } = api(e.fetcher)
  e.knobs.receiptDigest = "sha256:" + "cd".repeat(32)
  const res = await server.fetch(call("/v1/chat/completions", { body: chat() }))
  expect(res.status).toBe(502)
  const body = await res.json()
  expect(body.error.code).toBe("verification_failed")
  expect(body.error.message).toContain("not signed by the attested service")
  expect(JSON.stringify(body)).not.toContain(UPSTREAM)
})

test("a streamed tool call whose GPU check fails ends with an error event instead of [DONE]", async () => {
  const e = enclave()
  const { server } = api(e.fetcher)
  e.knobs.toolCall = true
  e.knobs.failSession = true
  const data = await events(await server.fetch(call("/v1/chat/completions", { body: chat({ stream: true }) })))
  expect(data).not.toContain("[DONE]")
  const last = JSON.parse(data.at(-1)!)
  expect(last.error.code).toBe("verification_failed")
  expect(last.error.message).toContain("NVIDIA did not verify the GPUs")
  e.knobs.toolCall = false
  e.knobs.failSession = false
  const next = await events(await server.fetch(call("/v1/chat/completions", { body: chat({ stream: true }) })))
  expect(next.at(-1)).toBe("[DONE]")
})

test("service errors pass through and a signed-out CLI is told to sign in", async () => {
  const e = enclave()
  const fetcher = async (input: any, init?: any) =>
    String(input).endsWith("/chat/completions")
      ? Response.json({ error: { message: "Insufficient credits", code: "insufficient_credits" } }, { status: 402 })
      : e.fetcher(input, init)
  const paid = await api(fetcher).server.fetch(call("/v1/chat/completions", { body: chat() }))
  expect(paid.status).toBe(402)
  expect((await paid.json()).error.message).toBe("Insufficient credits")
  const out = await api(e.fetcher, { signedOut: true }).server.fetch(call("/v1/chat/completions", { body: chat() }))
  expect(out.status).toBe(401)
  expect((await out.json()).error).toMatchObject({
    code: "signed_out",
    message: "Sign in with corleth login to use the local API.",
  })
})

test("the attestation endpoint reports the last verified reply, or a fresh check, in neutral terms", async () => {
  const e = enclave()
  const { server } = api(e.fetcher)
  expect(await (await server.fetch(call("/v1/attestation"))).json()).toMatchObject({ verified: false })
  await (await server.fetch(call("/v1/chat/completions", { body: chat() }))).json()
  const last = await (await server.fetch(call("/v1/attestation"))).json()
  expect(last.verified).toBe(true)
  expect(last.checks.find((c: any) => c.label === "Model").value).toBe("Test Model (E2EE)")
  expect(last.checks.some((c: any) => c.value.includes("rcpt-1"))).toBe(true)
  const fresh = await (await server.fetch(call("/v1/attestation?fresh=1"))).json()
  expect(fresh.verified).toBe(true)
  expect(e.seen.calls.filter((c) => c.endsWith("/attestation"))).toHaveLength(2)
  expect(JSON.stringify([last, fresh])).not.toContain(UPSTREAM)
})

test("serves real HTTP clients on the loopback address", async () => {
  const e = enclave()
  let port = 0
  const local = createLocalApi({
    port: () => port,
    key: KEY,
    base: BASE,
    headers: async () => new Headers({ authorization: "Bearer device-token" }),
    models: async () => [{ id: MODEL, name: "Test Model (E2EE)" }],
    fetch: e.fetcher,
  })
  const http = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: local.fetch })
  port = http.port!
  try {
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
      body: JSON.stringify(chat({ stream: true })),
    })
    expect((await events(res)).at(-1)).toBe("[DONE]")
    const other = await fetch(`http://127.0.0.1:${port}/v1/models`, {
      headers: { authorization: `Bearer ${KEY}`, host: `rebind.example:${port}` },
    })
    expect(other.status).toBe(403)
  } finally {
    await http.stop(true)
  }
})

test("local keys are random and well formed", () => {
  const a = localKey()
  expect(a).toMatch(/^corleth-local-[A-Za-z0-9_-]{32}$/)
  expect(localKey()).not.toBe(a)
})
