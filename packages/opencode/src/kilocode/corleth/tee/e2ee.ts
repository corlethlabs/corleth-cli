import crypto, { type KeyObject } from "node:crypto"

export const ALGO = "x25519-aes-256-gcm-hkdf-sha256-v2.1"
const SPKI_X25519 = Buffer.from("302a300506032b656e032100", "hex")
const FIELD_INFO = "aci.e2ee.v2.1.x25519"

export class E2eeError extends Error {
  constructor(reason: string) {
    super(`End-to-end encryption failed: ${reason}`)
    this.name = "E2eeError"
  }
}

export function jcs(v: unknown): string {
  if (v === null || typeof v !== "object") {
    if (typeof v === "number" && !Number.isFinite(v)) throw new E2eeError("non-finite number")
    return JSON.stringify(v)
  }
  if (Array.isArray(v)) return "[" + v.map((x) => (x === undefined ? "null" : jcs(x))).join(",") + "]"
  const o = v as Record<string, unknown>
  return (
    "{" +
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort(utf16Order)
      .map((k) => JSON.stringify(k) + ":" + jcs(o[k]))
      .join(",") +
    "}"
  )
}
function utf16Order(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

export const sha256 = (b: string | Uint8Array) => crypto.createHash("sha256").update(b).digest()
const hkdf = (ikm: Uint8Array, salt: Uint8Array | null, info: string) =>
  Buffer.from(crypto.hkdfSync("sha256", ikm, salt ?? Buffer.alloc(0), Buffer.from(info), 32))
const publicKey = (raw: Uint8Array) =>
  crypto.createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: "der", type: "spki" })
const rawPublic = (key: KeyObject) => key.export({ format: "der", type: "spki" }).subarray(12)

export function keyPair() {
  const { publicKey: pub, privateKey } = crypto.generateKeyPairSync("x25519")
  return { privateKey, publicRaw: rawPublic(pub) }
}
const ecdh = (privateKey: KeyObject, peer: Uint8Array) =>
  crypto.diffieHellman({ privateKey, publicKey: publicKey(peer) })

export type Bind = (text: string) => Buffer
const plainBind: Bind = (text) => Buffer.from(text)
const bound = <T>(bind: Bind, text: string, fn: (bytes: Buffer) => T): T => {
  const bytes = bind(text)
  try {
    return fn(bytes)
  } finally {
    bytes.fill(0)
  }
}

export function seal(
  peer: Uint8Array,
  plaintext: Uint8Array,
  salt: Uint8Array | null,
  info: string,
  aad: string | Uint8Array,
) {
  const e = keyPair()
  const key = hkdf(ecdh(e.privateKey, peer), salt, info)
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv("aes-256-gcm", key, iv)
  c.setAAD(typeof aad === "string" ? Buffer.from(aad) : aad)
  const ct = Buffer.concat([c.update(plaintext), c.final()])
  return Buffer.concat([e.publicRaw, iv, ct, c.getAuthTag()]).toString("hex")
}

export function openBytes(
  privateKey: KeyObject,
  hex: unknown,
  salt: Uint8Array | null,
  info: string,
  aad: string | Uint8Array,
) {
  if (typeof hex !== "string" || hex.length % 2 || !/^[0-9a-f]+$/.test(hex) || hex.length < 2 * (32 + 12 + 16))
    throw new E2eeError("malformed ciphertext")
  const b = Buffer.from(hex, "hex")
  const key = hkdf(ecdh(privateKey, b.subarray(0, 32)), salt, info)
  const d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(32, 44))
  d.setAAD(typeof aad === "string" ? Buffer.from(aad) : aad)
  d.setAuthTag(b.subarray(b.length - 16))
  try {
    return Buffer.concat([d.update(b.subarray(44, b.length - 16)), d.final()])
  } catch {
    throw new E2eeError("a reply field failed authentication")
  }
}

export const open = (
  privateKey: KeyObject,
  hex: unknown,
  salt: Uint8Array | null,
  info: string,
  aad: string | Uint8Array,
) => openBytes(privateKey, hex, salt, info, aad).toString("utf8")

const position = (entry: any, pos: number) =>
  Number.isSafeInteger(entry?.index) && entry.index >= 0 ? entry.index : pos

export interface E2eeContext {
  privateKey: KeyObject
  secret: Buffer
  nonce: string
  ts: number
  model: string
  macKey: Buffer
  bind: Bind
}

export interface EncryptedRequest {
  body: Record<string, any>
  headers: Record<string, string>
  ctx: E2eeContext
}

export function encryptRequest(
  body: Record<string, any>,
  servicePublicHex: string,
  now = Date.now(),
  bind: Bind = plainBind,
): EncryptedRequest {
  const service = Buffer.from(servicePublicHex, "hex")
  if (service.length !== 32 || !/^[0-9a-f]{64}$/.test(servicePublicHex)) throw new E2eeError("invalid enclave key")
  const model = body.model
  if (typeof model !== "string") throw new E2eeError("missing model")
  const client = keyPair()
  const secret = crypto.randomBytes(32)
  const nonce = crypto.randomBytes(32).toString("hex")
  const ts = Math.floor(now / 1000)
  const enc = (field: string, text: string) =>
    bound(bind, jcs({ purpose: "aci.e2ee.request.v2.1", algo: ALGO, model, field, nonce, ts }), (aad) =>
      seal(service, Buffer.from(text, "utf8"), secret, FIELD_INFO, aad),
    )
  const out = structuredClone(body)
  let count = 0
  ;(Array.isArray(out.messages) ? out.messages : []).forEach((m: any, i: number) => {
    if (m.content !== null && m.content !== undefined) {
      m.content = enc(`messages.${i}.content`, JSON.stringify(m.content))
      count++
    }
    for (const k of ["reasoning", "reasoning_content"])
      if (typeof m[k] === "string") {
        m[k] = enc(`messages.${i}.${k}`, m[k])
        count++
      }
    if (Array.isArray(m.tool_calls))
      m.tool_calls.forEach((t: any, j: number) => {
        if (typeof t?.function?.arguments === "string") {
          t.function.arguments = enc(
            `messages.${i}.tool_calls.${position(t, j)}.function.arguments`,
            t.function.arguments,
          )
          count++
        }
      })
  })
  if (!count) throw new E2eeError("nothing to encrypt")
  const clientHex = client.publicRaw.toString("hex")
  const digest = bound(bind, jcs(out), sha256)
  const requestKey = bound(
    bind,
    jcs({ purpose: "aci.e2ee.request-key.v2.1", algo: ALGO, model, client_pub_key: clientHex, nonce, ts }),
    (aad) => seal(service, Buffer.concat([secret, digest]), null, "aci.e2ee.v2.1.x25519.request-key", aad),
  )
  return {
    body: out,
    headers: {
      "X-E2EE-Version": "2.1",
      "X-Client-Pub-Key": clientHex,
      "X-Model-Pub-Key": servicePublicHex,
      "X-E2EE-Nonce": nonce,
      "X-E2EE-Timestamp": String(ts),
      "X-E2EE-Request-Key": requestKey,
    },
    ctx: {
      privateKey: client.privateKey,
      secret,
      nonce,
      ts,
      model,
      macKey: hkdf(secret, null, "aci.e2ee.v2.1.response-mac"),
      bind,
    },
  }
}

export function decryptObject(ctx: E2eeContext, obj: unknown, stream: boolean): Record<string, any> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new E2eeError("malformed reply")
  const { e2ee_mac, ...rest } = obj as Record<string, any>
  if (typeof e2ee_mac !== "string") throw new E2eeError("a reply object was not authenticated")
  const mac = bound(ctx.bind, jcs(rest), (bytes) => crypto.createHmac("sha256", ctx.macKey).update(bytes).digest())
  const got = Buffer.from(/^[0-9a-f]{64}$/.test(e2ee_mac) ? e2ee_mac : "", "hex")
  if (got.length !== 32 || !crypto.timingSafeEqual(mac, got))
    throw new E2eeError("a reply object failed authentication")
  if (rest.choices !== undefined && !Array.isArray(rest.choices)) throw new E2eeError("malformed reply")
  const id = typeof rest.id === "string" ? rest.id : ""
  const dec = (field: string, hex: string) =>
    bound(
      ctx.bind,
      jcs({ purpose: "aci.e2ee.response.v2.1", algo: ALGO, model: ctx.model, id, field, nonce: ctx.nonce, ts: ctx.ts }),
      (aad) => open(ctx.privateKey, hex, ctx.secret, FIELD_INFO, aad),
    )
  ;(rest.choices ?? []).forEach((c: any, p: number) => {
    const i = position(c, p)
    const key = stream ? "delta" : "message"
    const m = c?.[key]
    if (m && typeof m === "object") {
      for (const k of ["content", "reasoning", "reasoning_content", "refusal"])
        if (typeof m[k] === "string" && !(stream && k === "content" && m[k] === ""))
          m[k] = dec(`choices.${i}.${key}.${k}`, m[k])
      if (!stream && typeof m.audio?.data === "string")
        m.audio.data = dec(`choices.${i}.message.audio.data`, m.audio.data)
      if (Array.isArray(m.tool_calls))
        m.tool_calls.forEach((t: any, j: number) => {
          if (typeof t?.function?.arguments === "string")
            t.function.arguments = dec(
              `choices.${i}.${key}.tool_calls.${position(t, j)}.function.arguments`,
              t.function.arguments,
            )
        })
    }
    if (typeof c?.logprobs === "string") c.logprobs = JSON.parse(dec(`choices.${i}.logprobs`, c.logprobs))
  })
  return rest
}

export function scrambler(label: "route" | "keyset" | "request" | "reply", nonce: string) {
  return crypto.createCipheriv("aes-256-ctr", sha256(`corleth.confidential.${label}.v1:${nonce}`), Buffer.alloc(16))
}
export function scramble(label: "route" | "keyset" | "request" | "reply", nonce: string, bytes: Uint8Array) {
  const c = scrambler(label, nonce)
  return Buffer.concat([c.update(bytes), c.final()])
}

export function envelope(server: string) {
  const peer = Buffer.from(server, "hex")
  if (peer.length !== 32 || !/^[0-9a-f]{64}$/.test(server)) throw new E2eeError("invalid service key")
  const own = keyPair()
  const shared = ecdh(own.privateKey, peer)
  const salt = Buffer.concat([own.publicRaw, peer])
  const key = (label: "route" | "keyset" | "request" | "reply") =>
    Buffer.from(crypto.hkdfSync("sha256", shared, salt, Buffer.from(`corleth.confidential.envelope.v1:${label}`), 32))
  return {
    header: `${server}.${own.publicRaw.toString("hex")}`,
    seal(label: "route" | "keyset" | "request" | "reply", aad: string, bytes: Uint8Array) {
      const iv = crypto.randomBytes(12)
      const c = crypto.createCipheriv("aes-256-gcm", key(label), iv)
      c.setAAD(Buffer.from(aad))
      return Buffer.concat([iv, c.update(bytes), c.final(), c.getAuthTag()])
    },
    open(label: "route" | "keyset" | "request" | "reply", aad: string, bytes: Uint8Array) {
      const b = Buffer.from(bytes)
      if (b.length < 28) throw new E2eeError("the service envelope is malformed")
      const d = crypto.createDecipheriv("aes-256-gcm", key(label), b.subarray(0, 12))
      d.setAAD(Buffer.from(aad))
      d.setAuthTag(b.subarray(b.length - 16))
      try {
        return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()])
      } catch {
        throw new E2eeError("the service envelope failed authentication")
      }
    },
    stream: (label: "route" | "keyset" | "request" | "reply") =>
      crypto.createDecipheriv("aes-256-ctr", key(label), Buffer.alloc(16)),
  }
}
export type Envelope = ReturnType<typeof envelope>
