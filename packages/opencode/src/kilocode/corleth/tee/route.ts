import crypto from "node:crypto"

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789"
const STAND_LENGTH = 32
const valid = (x: number) => x >= 0x21 && x <= 0x7e && x !== 0x22 && x !== 0x5c

function replace(src: Uint8Array, from: Uint8Array, to: Uint8Array) {
  const b = Buffer.from(src.buffer, src.byteOffset, src.byteLength)
  const parts: Buffer[] = []
  let pos = 0
  let at: number
  while ((at = b.indexOf(from, pos)) >= 0) {
    parts.push(b.subarray(pos, at), Buffer.from(to.buffer, to.byteOffset, to.byteLength))
    pos = at + from.length
  }
  if (!parts.length) return Buffer.from(b)
  parts.push(b.subarray(pos))
  return Buffer.concat(parts)
}

function standIn() {
  const bytes = crypto.randomBytes(STAND_LENGTH)
  return Array.from(bytes, (x) => ALPHABET[x % ALPHABET.length]).join("")
}

export class Route {
  #pad: Buffer
  #masked: Buffer

  private constructor(bytes: Uint8Array) {
    this.#pad = crypto.randomBytes(bytes.length)
    this.#masked = Buffer.alloc(bytes.length)
    for (let i = 0; i < bytes.length; i++) this.#masked[i] = bytes[i]! ^ this.#pad[i]!
  }

  static take(bytes: Uint8Array): Route | undefined {
    const ok = bytes.length >= 8 && bytes.length <= 200 && bytes.every(valid)
    const route = ok ? new Route(bytes) : undefined
    bytes.fill(0)
    return route
  }

  #with<T>(fn: (bytes: Buffer) => T): T {
    const bytes = Buffer.alloc(this.#masked.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = this.#masked[i]! ^ this.#pad[i]!
    try {
      return fn(bytes)
    } finally {
      bytes.fill(0)
    }
  }

  link() {
    const stand = standIn()
    const standBytes = Buffer.from(stand)
    return {
      stand,
      bind: (text: string | Uint8Array) =>
        this.#with((route) => replace(typeof text === "string" ? Buffer.from(text) : text, standBytes, route)),
      hide: (bytes: Uint8Array) => this.#with((route) => replace(bytes, route, standBytes)),
      hider: () => {
        let carry = Buffer.alloc(0)
        return {
          push: (chunk: Uint8Array) =>
            this.#with((route) => {
              const joined = Buffer.concat([carry, chunk])
              carry.fill(0)
              const out = replace(joined, route, standBytes)
              joined.fill(0)
              let keep = Math.min(route.length - 1, out.length)
              while (keep > 0 && !out.subarray(out.length - keep).equals(route.subarray(0, keep))) keep--
              carry = Buffer.from(out.subarray(out.length - keep))
              const shown = Buffer.from(out.subarray(0, out.length - keep))
              out.fill(0)
              return shown
            }),
          end: () => {
            const rest = carry
            carry = Buffer.alloc(0)
            return rest
          },
        }
      },
    }
  }

  toJSON() {
    return "[route]"
  }
  toString() {
    return "[route]"
  }
  [Symbol.for("nodejs.util.inspect.custom")]() {
    return "[route]"
  }
}

export type RouteLink = ReturnType<Route["link"]>
