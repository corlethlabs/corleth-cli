import crypto from "node:crypto"

export interface KeysetKeys {
  e2eeKey: string
  notAfter: number
}

const enc = (s: string) => Buffer.from(s)
const KEY_NOT_AFTER = enc("not_after")
const KEY_E2EE = enc("e2ee_public_keys")
const KEY_ALGO = enc("algo")
const KEY_PUBLIC = enc("public_key")

class Malformed extends Error {}

class Reader {
  pos = 0
  constructor(readonly b: Buffer) {}
  peek() {
    while (
      this.pos < this.b.length &&
      (this.b[this.pos] === 0x20 || this.b[this.pos] === 0x0a || this.b[this.pos] === 0x0d || this.b[this.pos] === 0x09)
    )
      this.pos++
    if (this.pos >= this.b.length) throw new Malformed()
    return this.b[this.pos]!
  }
  expect(c: number) {
    if (this.peek() !== c) throw new Malformed()
    this.pos++
  }
  string() {
    this.expect(0x22)
    const start = this.pos
    while (this.pos < this.b.length && this.b[this.pos] !== 0x22) this.pos += this.b[this.pos] === 0x5c ? 2 : 1
    if (this.pos >= this.b.length) throw new Malformed()
    return this.b.subarray(start, this.pos++)
  }
  number() {
    const start = this.pos
    while (this.pos < this.b.length && /[-+.eE0-9]/.test(String.fromCharCode(this.b[this.pos]!))) this.pos++
    const n = Number(this.b.subarray(start, this.pos).toString("latin1"))
    if (start === this.pos || !Number.isFinite(n)) throw new Malformed()
    return n
  }
  skip(): void {
    const c = this.peek()
    if (c === 0x22) return void this.string()
    if (c === 0x7b) return this.object(() => this.skip())
    if (c === 0x5b) return this.array(() => this.skip())
    for (const word of ["true", "false", "null"])
      if (this.b.subarray(this.pos, this.pos + word.length).equals(enc(word))) return void (this.pos += word.length)
    this.number()
  }
  object(field: (key: Buffer) => void) {
    this.expect(0x7b)
    if (this.peek() === 0x7d) return void this.pos++
    for (;;) {
      const key = this.string()
      this.expect(0x3a)
      field(key)
      if (this.peek() === 0x7d) return void this.pos++
      this.expect(0x2c)
    }
  }
  array(item: () => void) {
    this.expect(0x5b)
    if (this.peek() === 0x5d) return void this.pos++
    for (;;) {
      item()
      if (this.peek() === 0x5d) return void this.pos++
      this.expect(0x2c)
    }
  }
}

export function readKeyset(bytes: Buffer, digest: string, algo: string): KeysetKeys | undefined {
  try {
    const actual = "sha256:" + crypto.createHash("sha256").update(bytes).digest("hex")
    if (actual !== digest) return undefined
    const want = enc(algo)
    const r = new Reader(bytes)
    let notAfter: number | undefined
    let e2eeKey: string | undefined
    r.object((key) => {
      if (key.equals(KEY_NOT_AFTER)) notAfter = r.number()
      else if (key.equals(KEY_E2EE) && r.peek() === 0x5b)
        r.array(() => {
          if (r.peek() !== 0x7b) return r.skip()
          let match = false
          let pub: Buffer | undefined
          r.object((k) => {
            if (k.equals(KEY_ALGO) && r.peek() === 0x22) match = r.string().equals(want)
            else if (k.equals(KEY_PUBLIC) && r.peek() === 0x22) pub = r.string()
            else r.skip()
          })
          if (match && !e2eeKey && pub && pub.length === 64 && /^[0-9a-f]{64}$/.test(pub.toString("latin1")))
            e2eeKey = pub.toString("latin1")
        })
      else r.skip()
    })
    if (r.pos !== bytes.length && bytes.subarray(r.pos).some((x) => x > 0x20)) return undefined
    return e2eeKey && notAfter !== undefined ? { e2eeKey, notAfter: notAfter * 1000 } : undefined
  } catch (e) {
    if (e instanceof Malformed) return undefined
    throw e
  } finally {
    bytes.fill(0)
  }
}
