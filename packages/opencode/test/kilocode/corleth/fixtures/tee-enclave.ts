import { expect } from "bun:test"
import crypto from "node:crypto"
import {
  ALGO,
  decryptObject,
  encryptRequest,
  jcs,
  keyPair,
  open,
  openBytes,
  scramble,
  seal,
} from "../../../../src/kilocode/corleth/tee/e2ee"
import {
  AttestationError,
  sha256Tag,
  type GatewayAttestation,
  type UpstreamAttestation,
} from "../../../../src/kilocode/corleth/tee/verify"
import { verifiers } from "../../../../src/kilocode/corleth/tee/client"
import { Route } from "../../../../src/kilocode/corleth/tee/route"

export const MODEL = "test-model-e2ee"
export const UPSTREAM = "upstream/test-model"
export const BASE = "https://api.example.test/v1"
export const FIELD = "aci.e2ee.v2.1.x25519"
export const original = { gateway: verifiers.gateway, session: verifiers.session }

export const relay = keyPair()
export const RELAY_KEY = relay.publicRaw.toString("hex")
export function relayKeys(header: string | null) {
  const m = /^([0-9a-f]{64})\.([0-9a-f]{64})$/.exec(header ?? "")
  expect(m?.[1]).toBe(RELAY_KEY)
  const client = Buffer.from(m![2]!, "hex")
  const shared = crypto.diffieHellman({
    privateKey: relay.privateKey,
    publicKey: crypto.createPublicKey({
      key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), client]),
      format: "der",
      type: "spki",
    }),
  })
  const salt = Buffer.concat([client, relay.publicRaw])
  const key = (label: string) =>
    Buffer.from(crypto.hkdfSync("sha256", shared, salt, Buffer.from(`corleth.confidential.envelope.v1:${label}`), 32))
  return {
    open(label: string, aad: string, bytes: Buffer) {
      const d = crypto.createDecipheriv("aes-256-gcm", key(label), bytes.subarray(0, 12))
      d.setAAD(Buffer.from(aad))
      d.setAuthTag(bytes.subarray(bytes.length - 16))
      return Buffer.concat([d.update(bytes.subarray(12, bytes.length - 16)), d.final()])
    },
    seal(label: string, aad: string, bytes: Buffer) {
      const iv = crypto.randomBytes(12)
      const c = crypto.createCipheriv("aes-256-gcm", key(label), iv)
      c.setAAD(Buffer.from(aad))
      return Buffer.concat([iv, c.update(bytes), c.final(), c.getAuthTag()])
    },
    stream: (label: string, bytes: Buffer) =>
      crypto.createCipheriv("aes-256-ctr", key(label), Buffer.alloc(16)).update(bytes),
  }
}

export function enclave() {
  const e2ee = keyPair()
  const gateway: GatewayAttestation = {
    digest: "sha256:" + "ab".repeat(32),
    e2eeKey: e2ee.publicRaw.toString("hex"),
    notAfter: Date.now() + 86400_000,
    verifiedAt: Date.now(),
    cpu: { tcbStatus: "UpToDate", advisoryIds: [], tcbCurrent: true, mrTd: "00", composeHash: "11" },
  }
  const sessionId = "cd".repeat(32)
  const upstream: UpstreamAttestation = {
    sessionId,
    establishedAt: Date.now() - 60_000,
    expiresAt: Date.now() + 3600_000,
    cpu: { tcbStatus: "UpToDate", advisoryIds: [], tcbCurrent: true, mrTd: "22", composeHash: "33" },
    gpus: [0, 1].map((i) => ({
      id: `GPU-${i}`,
      arch: "BLACKWELL",
      model: "GB110",
      measurementsMatch: true,
      secureBoot: true,
      debugDisabled: true,
      driverVersion: "595.91.07",
      vbiosVersion: "97.10.64.00.0C",
    })),
    gpuArch: "BLACKWELL",
    gpuCheckedAt: Date.now(),
  }
  const receipts = new Map<string, any>()
  const seen: {
    wire: any[]
    plain: any[]
    calls: string[]
    sessionFetches: number
    transit: Buffer[]
  } = {
    wire: [],
    plain: [],
    calls: [],
    sessionFetches: 0,
    transit: [],
  }
  const knobs = {
    tamperByte: false,
    receiptDigest: gateway.digest,
    receiptResponseHash: undefined as string | undefined,
    toolCall: false,
    nonStreamCost: true,
    failSession: false,
    chunkSize: 0,
  }

  function chat(body: Buffer, headers: Headers) {
    const nonce = headers.get("x-e2ee-nonce")!
    expect(headers.get("content-type")).toBe("application/octet-stream")
    seen.transit.push(body)
    const box = relayKeys(headers.get("x-corleth-envelope"))
    const inner = box.open("request", nonce, body)
    expect(inner.toString("latin1")).not.toContain(UPSTREAM)
    const wire = JSON.parse(scramble("request", nonce, inner).toString("utf8"))
    const ts = Number(headers.get("x-e2ee-timestamp"))
    const clientPub = headers.get("x-client-pub-key")!
    const model = wire.model
    const keyBlob = openBytes(
      e2ee.privateKey,
      headers.get("x-e2ee-request-key"),
      null,
      "aci.e2ee.v2.1.x25519.request-key",
      jcs({ purpose: "aci.e2ee.request-key.v2.1", algo: ALGO, model, client_pub_key: clientPub, nonce, ts }),
    )
    const secret = keyBlob.subarray(0, 32)
    expect(keyBlob.subarray(32).toString("hex")).toBe(crypto.createHash("sha256").update(jcs(wire)).digest("hex"))
    const plain = structuredClone(wire)
    plain.messages.forEach((m: any, i: number) => {
      if (typeof m.content === "string")
        m.content = JSON.parse(
          open(
            e2ee.privateKey,
            m.content,
            secret,
            FIELD,
            jcs({ purpose: "aci.e2ee.request.v2.1", algo: ALGO, model, field: `messages.${i}.content`, nonce, ts }),
          ),
        )
    })
    seen.wire.push(wire)
    seen.plain.push(plain)
    const id = "chatcmpl-test"
    const macKey = Buffer.from(
      crypto.hkdfSync("sha256", secret, Buffer.alloc(0), Buffer.from("aci.e2ee.v2.1.response-mac"), 32),
    )
    const enc = (field: string, text: string) =>
      seal(
        Buffer.from(clientPub, "hex"),
        Buffer.from(text),
        secret,
        FIELD,
        jcs({ purpose: "aci.e2ee.response.v2.1", algo: ALGO, model, id, field, nonce, ts }),
      )
    const mac = (o: any) => ({ ...o, e2ee_mac: crypto.createHmac("sha256", macKey).update(jcs(o)).digest("hex") })
    const usage = { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13, cost: 0.0001, reasoning_tokens: 1 }
    let raw: string
    if (plain.stream) {
      const key = "delta"
      const chunk = (delta: any, finish: string | null = null) =>
        mac({
          id,
          object: "chat.completion.chunk",
          created: 1,
          model,
          provider: "secret-backend",
          choices: [{ index: 0, [key]: { ...delta, provider_specific: "x" }, finish_reason: finish, native: "y" }],
        })
      const events = [
        chunk({ role: "assistant", reasoning_content: enc("choices.0.delta.reasoning_content", "thinking") }),
        chunk({ content: enc("choices.0.delta.content", "Hello ") }),
        chunk({ content: enc("choices.0.delta.content", "world") }),
      ]
      if (knobs.toolCall)
        events.push(
          chunk(
            {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "f", arguments: enc("choices.0.delta.tool_calls.0.function.arguments", '{"a":1}') },
                },
              ],
            },
            "tool_calls",
          ),
        )
      else events.push(chunk({}, "stop"))
      events.push(mac({ id, object: "chat.completion.chunk", created: 1, model, choices: [], usage }))
      raw = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n"
    } else {
      raw = JSON.stringify(
        mac({
          id,
          object: "chat.completion",
          created: 1,
          model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: enc("choices.0.message.content", "ok") },
              finish_reason: "stop",
            },
          ],
          usage,
        }),
      )
    }
    if (knobs.tamperByte) {
      const at = raw.indexOf('"content":"') + 20
      raw = raw.slice(0, at) + (raw[at] === "a" ? "b" : "a") + raw.slice(at + 1)
    }
    const receiptId = `rcpt-${receipts.size + 1}`
    receipts.set(receiptId, {
      object: "confidential.receipt",
      receipt_id: receiptId,
      signature_verified: true,
      keyset_digest: knobs.receiptDigest,
      served_at: Math.floor(Date.now() / 1000),
      request_hash: sha256Tag(JSON.stringify(plain)),
      response_hash: knobs.receiptResponseHash ?? sha256Tag(raw),
      session_id: sessionId,
    })
    const sealed = box.stream("reply", scramble("reply", nonce, Buffer.from(raw)))
    seen.transit.push(sealed)
    const size = knobs.chunkSize
    const reply = size
      ? new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < sealed.length; i += size) controller.enqueue(sealed.subarray(i, i + size))
            controller.close()
          },
        })
      : sealed
    return new Response(reply, {
      headers: {
        "content-type": plain.stream ? "text/event-stream" : "application/json",
        "x-e2ee-applied": "true",
        "x-e2ee-version": "2.1",
        "x-e2ee-algo": ALGO,
        "x-aci-keyset-digest": gateway.digest,
        "x-receipt-id": receiptId,
      },
    })
  }

  const fetcher = async (input: any, init?: any) => {
    const url = new URL(String(input))
    seen.calls.push(url.pathname)
    const headers = new Headers(init?.headers)
    expect(headers.get("authorization")).toBe("Bearer device-token")
    if (url.pathname === "/v1/confidential/attestation") {
      relayKeys(headers.get("x-corleth-envelope"))
      return Response.json({ object: "confidential.attestation", model: MODEL, report: {} })
    }
    if (url.pathname === "/v1/confidential/chat/completions") return chat(Buffer.from(init.body), headers)
    const receipt = /^\/v1\/confidential\/receipts\/(.+)$/.exec(url.pathname)
    if (receipt) return Response.json(receipts.get(decodeURIComponent(receipt[1]!)))
    if (url.pathname === `/v1/confidential/sessions/${sessionId}`) {
      seen.sessionFetches++
      return Response.json({ session: true })
    }
    return new Response("not found", { status: 404 })
  }

  verifiers.gateway = async () => ({ ...gateway, route: Route.take(Buffer.from(UPSTREAM))!, verifiedAt: Date.now() })
  verifiers.session = async () => {
    if (knobs.failSession) throw new AttestationError("NVIDIA did not verify the GPUs")
    return upstream
  }
  return { fetcher, seen, knobs, gateway, upstream }
}
