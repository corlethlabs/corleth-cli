import { afterEach, beforeEach, expect, test } from "bun:test"
import crypto from "node:crypto"
import {
  ALGO,
  E2eeError,
  decryptObject,
  encryptRequest,
  envelope,
  jcs,
  keyPair,
  open,
  openBytes,
  scramble,
  seal,
} from "../../../src/kilocode/corleth/tee/e2ee"
import {
  AttestationError,
  sha256Tag,
  verifyGateway,
  verifyReceipt,
  verifySession,
  type GatewayAttestation,
  type UpstreamAttestation,
} from "../../../src/kilocode/corleth/tee/verify"
import {
  confidentialFetch,
  confidentialModelOf,
  envelopeKey,
  lastAudit,
  registerConfidentialModel,
  resetConfidentialState,
  runAttestation,
  setAttestationObserver,
  verifiers,
  type AttestationStatus,
} from "../../../src/kilocode/corleth/tee/client"
import { attestationLines } from "../../../src/kilocode/corleth/tee/report"
import { Route } from "../../../src/kilocode/corleth/tee/route"
import { readKeyset } from "../../../src/kilocode/corleth/tee/keyset"
import { inspect } from "node:util"

import { BASE, MODEL, RELAY_KEY, UPSTREAM, enclave, original, relayKeys } from "./fixtures/tee-enclave"

const request = (body: Record<string, unknown>) => ({
  method: "POST",
  headers: { authorization: "Bearer device-token", "content-type": "application/json" },
  body: JSON.stringify(body),
})
const chatBody = (extra: Record<string, unknown> = {}) => ({
  model: MODEL,
  messages: [
    { role: "system", content: "Be brief. Ünïcode ✓" },
    { role: "user", content: [{ type: "text", text: "the secret phrase is aubergine" }] },
  ],
  stream: true,
  ...extra,
})
async function events(res: Response) {
  const text = await res.text()
  return text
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

test("encrypts the prompt, decrypts the stream, and audits the signed receipt", async () => {
  const e = enclave()
  const res = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })
  const data = await events(res)
  expect(data.at(-1)).toBe("[DONE]")
  const objects = data.slice(0, -1).map((d) => JSON.parse(d))
  expect(objects.map((o) => o.choices[0]?.delta?.content ?? "").join("")).toBe("Hello world")
  expect(objects[0].choices[0].delta.reasoning_content).toBe("thinking")
  for (const o of objects) {
    expect(o.model).toBe(MODEL)
    expect(o.e2ee_mac).toBeUndefined()
    expect(o.provider).toBeUndefined()
    for (const c of o.choices) {
      expect(c.native).toBeUndefined()
      expect(c.delta.provider_specific).toBeUndefined()
    }
  }
  const usage = objects.at(-1).usage
  expect(usage).toEqual({
    prompt_tokens: 10,
    completion_tokens: 3,
    total_tokens: 13,
    completion_tokens_details: { reasoning_tokens: 1 },
  })
  const wire = JSON.stringify(e.seen.wire[0])
  expect(wire).not.toContain("aubergine")
  expect(wire).not.toContain("Be brief")
  for (const bytes of e.seen.transit) {
    expect(bytes.toString("latin1")).not.toContain(UPSTREAM)
    expect(bytes.toString("latin1")).not.toContain("secret-backend")
  }
  expect(e.seen.plain[0].messages[1].content[0].text).toBe("the secret phrase is aubergine")
  expect(e.seen.plain[0].model).toBe(UPSTREAM)
  expect(e.seen.plain[0].max_tokens).toBe(32768)
  expect(e.seen.plain[0].stream_options).toEqual({ include_usage: true })
  expect(lastAudit()?.receiptId).toBe("rcpt-1")
  expect(e.seen.calls).toEqual([
    "/v1/confidential/attestation",
    "/v1/confidential/chat/completions",
    "/v1/confidential/receipts/rcpt-1",
    `/v1/confidential/sessions/${e.upstream.sessionId}`,
  ])
  await (
    await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody({ max_tokens: 50 })), fetch: e.fetcher })
  ).text()
  expect(e.seen.calls.filter((c) => c.endsWith("/attestation"))).toHaveLength(1)
  expect(e.seen.sessionFetches).toBe(1)
  expect(e.seen.plain[1].max_tokens).toBe(50)
})

test("hardware checks are reported, and a gateway check near its end is renewed in the background", async () => {
  const e = enclave()
  const check = verifiers.gateway
  verifiers.gateway = async (...args) => ({ ...(await check(...args)), verifiedAt: Date.now() - 9 * 60_000 })
  const statuses: AttestationStatus[] = []
  const stop = setAttestationObserver((status) => statuses.push(status))
  try {
    await (await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })).text()
    expect(statuses).toEqual([
      { checking: "hardware", refresh: false },
      { result: "verified" },
      { checking: "gpu", refresh: false },
      { result: "verified" },
    ])
    statuses.length = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    verifiers.gateway = async (...args) => {
      await gate
      return { ...(await check(...args)), verifiedAt: Date.now() }
    }
    await (await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })).text()
    expect(e.seen.calls.filter((c) => c.endsWith("/chat/completions"))).toHaveLength(2)
    expect(statuses).toEqual([{ checking: "hardware", refresh: true }])
    release()
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(statuses).toEqual([{ checking: "hardware", refresh: true }, { result: "verified" }])
    expect(e.seen.calls.filter((c) => c.endsWith("/attestation"))).toHaveLength(2)
    await (await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })).text()
    expect(e.seen.calls.filter((c) => c.endsWith("/attestation"))).toHaveLength(2)
    expect(statuses).toHaveLength(2)
  } finally {
    stop()
  }
})

test("a reply changed in transit fails authentication", async () => {
  const e = enclave()
  e.knobs.tamperByte = true
  const res = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })
  await expect(res.text()).rejects.toBeInstanceOf(E2eeError)
})

test("a receipt for different reply bytes fails the stream before it completes", async () => {
  const e = enclave()
  e.knobs.receiptResponseHash = sha256Tag("something else")
  const res = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })
  await expect(res.text()).rejects.toThrow("the reply was changed after it left the TEE")
})

test("a receipt from a key set other than the attested one is rejected", async () => {
  const e = enclave()
  e.knobs.receiptDigest = "sha256:" + "cd".repeat(32)
  const res = await confidentialFetch({
    model: MODEL,
    base: BASE,
    init: request(chatBody({ stream: false })),
    fetch: e.fetcher,
  }).catch((x) => x)
  expect(res).toBeInstanceOf(AttestationError)
  expect(String(res.message)).toContain("not signed by the attested service")
})

test("a GPU attestation failure after a tool call is reported on the next request", async () => {
  const e = enclave()
  e.knobs.toolCall = true
  e.knobs.failSession = true
  const res = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })
  const data = await events(res)
  const tool = data
    .map((d) => (d === "[DONE]" ? undefined : JSON.parse(d)))
    .find((o) => o?.choices?.[0]?.delta?.tool_calls)
  expect(tool.choices[0].delta.tool_calls[0].function.arguments).toBe('{"a":1}')
  e.knobs.toolCall = false
  const next = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher }).catch(
    (x) => x,
  )
  expect(next).toBeInstanceOf(AttestationError)
  expect(String(next.message)).toContain("NVIDIA did not verify the GPUs")
  expect(e.seen.wire).toHaveLength(1)
  e.knobs.failSession = false
  const after = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })
  expect((await events(after)).at(-1)).toBe("[DONE]")
})

test("buffered replies are decrypted and audited before they are returned", async () => {
  const e = enclave()
  const res = await confidentialFetch({
    model: MODEL,
    base: BASE,
    init: request(chatBody({ stream: false })),
    fetch: e.fetcher,
  })
  const body = await res.json()
  expect(body.choices[0].message.content).toBe("ok")
  expect(body.model).toBe(MODEL)
  expect(body.usage.cost).toBeUndefined()
  expect(lastAudit()?.receiptId).toBe("rcpt-1")
})

test("service errors pass through without attempting decryption", async () => {
  const e = enclave()
  const fetcher = async (input: any, init?: any) =>
    String(input).endsWith("/chat/completions")
      ? Response.json({ error: { message: "Insufficient credits" } }, { status: 402 })
      : e.fetcher(input, init)
  const res = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: fetcher })
  expect(res.status).toBe(402)
})

test("the attestation report runs fresh checks and reads neutrally", async () => {
  const e = enclave()
  const report = await runAttestation({
    model: MODEL,
    base: BASE,
    headers: new Headers({ authorization: "Bearer device-token" }),
    fetch: e.fetcher,
  })
  expect(e.seen.plain[0].max_tokens).toBe(16)
  expect(report.upstream.gpus).toHaveLength(2)
  const text = attestationLines({ model: "DeepSeek E2EE", ...report })
    .map((l) => `${l.label} ${l.value}`)
    .join("\n")
  expect(text).toContain("Intel TDX CPU verified")
  expect(text).toContain("2 × NVIDIA BLACKWELL GB110 verified by NVIDIA")
  expect(text).toContain("595.91.07 / 97.10.64.00.0C")
  expect(text).not.toContain(UPSTREAM)
})

test("confidential requests are recognized by the model they name", () => {
  registerConfidentialModel(MODEL)
  expect(confidentialModelOf(JSON.stringify({ model: MODEL, messages: [] }))).toBe(MODEL)
  expect(confidentialModelOf(JSON.stringify({ messages: [], model: MODEL }))).toBe(MODEL)
  expect(confidentialModelOf(JSON.stringify({ model: "other", messages: [] }))).toBeUndefined()
  expect(
    confidentialModelOf(JSON.stringify({ model: "other", messages: [{ role: "user", content: MODEL }] })),
  ).toBeUndefined()
  expect(confidentialModelOf(undefined)).toBeUndefined()
})

test("request encryption round-trips every encrypted field and binds the body", () => {
  const service = keyPair()
  const body = {
    model: UPSTREAM,
    messages: [
      {
        role: "assistant",
        content: null,
        reasoning_content: "why",
        tool_calls: [{ id: "c", type: "function", function: { name: "f", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "c", content: "result" },
    ],
  }
  const { body: wire, headers, ctx } = encryptRequest(body, service.publicRaw.toString("hex"))
  expect(wire.messages[0].content).toBeNull()
  expect(wire.messages[0].reasoning_content).not.toBe("why")
  expect(wire.messages[0].tool_calls[0].function.arguments).not.toBe("{}")
  expect(headers["X-E2EE-Version"]).toBe("2.1")
  expect(() => decryptObject(ctx, { id: "x", choices: [] }, true)).toThrow(E2eeError)
  expect(() => decryptObject(ctx, { id: "x", choices: [], e2ee_mac: "00".repeat(32) }, true)).toThrow(E2eeError)
  expect(() => encryptRequest({ model: UPSTREAM, messages: [] }, service.publicRaw.toString("hex"))).toThrow(E2eeError)
})

test("receipts must be verified, from the attested key set, and record the exact request and reply", () => {
  const e = enclave()
  const receipt = {
    object: "confidential.receipt",
    receipt_id: "r",
    signature_verified: true,
    keyset_digest: e.gateway.digest,
    served_at: 1,
    request_hash: sha256Tag("req"),
    response_hash: sha256Tag("res"),
    session_id: "ef".repeat(32),
  }
  const expectHashes = { requestHashes: [sha256Tag("req")], responseHash: sha256Tag("res") }
  expect(verifyReceipt(receipt, e.gateway, expectHashes)).toEqual({
    receiptId: "r",
    sessionId: "ef".repeat(32),
    servedAt: 1000,
  })
  expect(() => verifyReceipt({ ...receipt, signature_verified: false }, e.gateway, expectHashes)).toThrow(
    "signature is invalid",
  )
  expect(() => verifyReceipt(receipt, e.gateway, { ...expectHashes, requestHashes: [sha256Tag("other")] })).toThrow(
    "different request",
  )
  expect(() => verifyReceipt(receipt, e.gateway, { ...expectHashes, responseHash: sha256Tag("other") })).toThrow(
    "changed after it left the TEE",
  )
  expect(() => verifyReceipt({ ...receipt, session_id: undefined }, e.gateway, expectHashes)).toThrow(
    "cites no attested session",
  )
})

test("gateway reports must carry the route and bind this check's nonce before any quote is fetched", async () => {
  const nonce = "aa".repeat(32)
  const keysetDoc = {
    subject: null,
    not_after: Math.floor(Date.now() / 1000) + 3600,
    e2ee_public_keys: [{ key_id: "k-backend", algo: ALGO, public_key: "34".repeat(32) }],
    receipt_signing_keys: [{ key_id: "r-backend", algo: "ed25519", public_key: "56".repeat(32) }],
  }
  const digest = "sha256:" + crypto.createHash("sha256").update(jcs(keysetDoc)).digest("hex")
  const noNetwork = (() => {
    throw new Error("network used")
  }) as unknown as typeof fetch
  const box = envelope(RELAY_KEY)
  const relayed = relayKeys(box.header)
  const sealed = (bytes: Buffer, at = nonce) => relayed.seal("route", at, bytes).toString("base64")
  const route = sealed(scramble("route", nonce, Buffer.from(UPSTREAM)))
  const sealedKeyset = (text: string) =>
    relayed.seal("keyset", nonce, scramble("keyset", nonce, Buffer.from(text))).toString("base64")
  const keyset = sealedKeyset(jcs(keysetDoc))
  const report = (over: Record<string, unknown> = {}) => ({
    object: "confidential.attestation",
    tee_type: "tdx",
    keyset_digest: digest,
    report_data: crypto
      .createHash("sha256")
      .update(jcs({ keyset_digest: digest, nonce, purpose: "aci.report_data.v1" }))
      .digest("hex"),
    not_after: Math.floor(Date.now() / 1000) + 3600,
    e2ee_public_key: "34".repeat(32),
    evidence: {},
    route,
    keyset,
    ...over,
  })
  await expect(verifyGateway(report({ route: undefined }), nonce, box, { fetch: noNetwork })).rejects.toThrow(
    "model route is missing",
  )
  await expect(
    verifyGateway(
      report({ route: sealed(scramble("route", nonce, Buffer.from(UPSTREAM)), "bb".repeat(32)) }),
      nonce,
      box,
      {
        fetch: noNetwork,
      },
    ),
  ).rejects.toThrow("envelope failed authentication")
  await expect(verifyGateway(report(), nonce, envelope(RELAY_KEY), { fetch: noNetwork })).rejects.toThrow(
    "envelope failed authentication",
  )
  await expect(
    verifyGateway(report({ route: sealed(scramble("route", "bb".repeat(32), Buffer.from(UPSTREAM))) }), nonce, box, {
      fetch: noNetwork,
    }),
  ).rejects.toThrow("model route is missing")
  await expect(
    verifyGateway(report({ route: scramble("route", nonce, Buffer.from(UPSTREAM)).toString("base64") }), nonce, box, {
      fetch: noNetwork,
    }),
  ).rejects.toThrow("service envelope")
  await expect(
    verifyGateway(
      report({ route: scramble("route", nonce, Buffer.from(UPSTREAM.repeat(3))).toString("base64") }),
      nonce,
      box,
      {
        fetch: noNetwork,
      },
    ),
  ).rejects.toThrow("envelope failed authentication")
  await expect(verifyGateway(report({ report_data: "00" }), nonce, box, { fetch: noNetwork })).rejects.toThrow(
    "not bound to this check's nonce",
  )
  await expect(verifyGateway(report({ keyset: undefined }), nonce, box, { fetch: noNetwork })).rejects.toThrow(
    "key set is missing",
  )
  const swapped = jcs({
    ...keysetDoc,
    e2ee_public_keys: [{ key_id: "k-backend", algo: ALGO, public_key: "99".repeat(32) }],
  })
  await expect(
    verifyGateway(report({ keyset: sealedKeyset(swapped) }), nonce, box, { fetch: noNetwork }),
  ).rejects.toThrow("does not match its attested digest")
  await expect(
    verifyGateway(
      report({ keyset: relayed.seal("route", nonce, Buffer.from(jcs(keysetDoc))).toString("base64") }),
      nonce,
      box,
      {
        fetch: noNetwork,
      },
    ),
  ).rejects.toThrow("envelope failed authentication")
  await expect(verifyGateway(report(), nonce, box, { fetch: noNetwork })).rejects.toThrow("quote is missing")
})

test("the key set is read from its exact bytes: only a matching digest yields its key", () => {
  const doc = {
    subject: null,
    not_after: 2000000000,
    receipt_signing_keys: [{ key_id: "backend-kms", algo: "ed25519", public_key: "ab".repeat(32) }],
    e2ee_public_keys: [
      { key_id: "backend-a", algo: "secp256k1", public_key: "04" + "11".repeat(64) },
      { key_id: "backend-b", algo: "x25519-aes-256-gcm-hkdf-sha256", public_key: "22".repeat(32) },
      { key_id: "backend-c", algo: ALGO, public_key: "33".repeat(32) },
    ],
    tls_public_keys: [{ spki_sha256: "44".repeat(32), domain: "a.example" }],
  }
  const text = jcs(doc)
  const tag = (t: string) => "sha256:" + crypto.createHash("sha256").update(t).digest("hex")
  const bytes = Buffer.from(text)
  expect(readKeyset(bytes, tag(text), ALGO)).toEqual({ e2eeKey: "33".repeat(32), notAfter: 2000000000 * 1000 })
  expect(bytes.every((x) => x === 0)).toBe(true)
  expect(readKeyset(Buffer.from(text), tag(text + " "), ALGO)).toBeUndefined()
  const noKey = jcs({ ...doc, e2ee_public_keys: doc.e2ee_public_keys.slice(0, 2) })
  expect(readKeyset(Buffer.from(noKey), tag(noKey), ALGO)).toBeUndefined()
  const badKey = jcs({ ...doc, e2ee_public_keys: [{ algo: ALGO, public_key: "ZZ".repeat(32) }] })
  expect(readKeyset(Buffer.from(badKey), tag(badKey), ALGO)).toBeUndefined()
  for (const junk of ["", "{", '{"not_after":1', "[1]", '{"not_after":1}x'])
    expect(readKeyset(Buffer.from(junk), tag(junk), ALGO)).toBeUndefined()
})

test("sessions must match the receipt and carry evidence before any quote is fetched", async () => {
  const id = "cd".repeat(32)
  await expect(verifySession(id, { session_id: "00".repeat(32), attestations: [{}] })).rejects.toThrow(
    "does not match the receipt",
  )
  await expect(verifySession(id, { session_id: id, attestations: [] })).rejects.toThrow("evidence is malformed")
  await expect(verifySession(id, { session_id: id, attestations: [{}] })).rejects.toThrow("quote is missing")
})

test("the envelope key is pinned for Corleth's service; other services need one named", () => {
  delete process.env.CORLETH_ENVELOPE_KEY
  expect(envelopeKey("https://corleth.com/v1")).toMatch(/^[0-9a-f]{64}$/)
  expect(() => envelopeKey(BASE)).toThrow("no known encryption key")
  process.env.CORLETH_ENVELOPE_KEY = RELAY_KEY
  expect(envelopeKey(BASE)).toBe(RELAY_KEY)
  expect(envelopeKey("https://corleth.com/v1")).not.toBe(RELAY_KEY)
})

test("the route is held masked and only ever spliced into short-lived bytes", () => {
  expect(Route.take(Buffer.from("short"))).toBeUndefined()
  expect(Route.take(Buffer.from('has"quote/model'))).toBeUndefined()
  expect(Route.take(Buffer.from("has space/model"))).toBeUndefined()
  const given = Buffer.from(UPSTREAM)
  const route = Route.take(given)!
  expect(given.every((x) => x === 0)).toBe(true)
  expect(String(route)).not.toContain(UPSTREAM)
  expect(JSON.stringify({ route })).not.toContain(UPSTREAM)
  expect(inspect(route, { showHidden: true, depth: 5 })).not.toContain(UPSTREAM)
  const link = route.link()
  expect(link.stand).toMatch(/^[a-z0-9]{32}$/)
  expect(route.link().stand).not.toBe(link.stand)
  const text = JSON.stringify({ model: link.stand, note: "x" })
  const bound = link.bind(text)
  expect(bound.toString()).toBe(JSON.stringify({ model: UPSTREAM, note: "x" }))
  expect(link.hide(bound).toString()).toBe(text)
  const reply = Buffer.from(
    `data: {"model":"${UPSTREAM}"}\n\ndata: {"model":"${UPSTREAM}","x":"${UPSTREAM.slice(0, 5)}"}\n\n`,
  )
  const expected = link.hide(reply).toString()
  for (const size of [1, 2, 3, 7, UPSTREAM.length - 1, UPSTREAM.length, 64])
    for (let offset = 0; offset < size; offset++) {
      const hider = link.hider()
      const parts: Buffer[] = []
      for (let i = 0, cut = offset || size; i < reply.length; i = cut, cut += size)
        parts.push(hider.push(reply.subarray(i, Math.min(cut, reply.length))))
      parts.push(hider.end())
      const shown = Buffer.concat(parts).toString()
      expect(shown).toBe(expected)
      expect(shown).not.toContain(UPSTREAM)
    }
})

test("replies split into tiny chunks still decrypt and audit, with the route hidden", async () => {
  for (const size of [1, 5]) {
    resetConfidentialState()
    const e = enclave()
    e.knobs.chunkSize = size
    const res = await confidentialFetch({ model: MODEL, base: BASE, init: request(chatBody()), fetch: e.fetcher })
    const text = await res.text()
    expect(text).not.toContain(UPSTREAM)
    const data = text
      .split("\n\n")
      .filter((b) => b.startsWith("data: "))
      .map((b) => b.slice(6))
    expect(data.at(-1)).toBe("[DONE]")
    const objects = data.slice(0, -1).map((d) => JSON.parse(d))
    expect(objects.map((o) => o.choices[0]?.delta?.content ?? "").join("")).toBe("Hello world")
    expect(e.seen.plain[0].model).toBe(UPSTREAM)
    expect(lastAudit()?.receiptId).toBe("rcpt-1")
  }
})
