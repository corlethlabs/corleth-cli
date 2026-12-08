export const Tag = {
  boolean: 0x01,
  integer: 0x02,
  bitString: 0x03,
  octetString: 0x04,
  oid: 0x06,
  enumerated: 0x0a,
  utcTime: 0x17,
  generalizedTime: 0x18,
  sequence: 0x30,
  set: 0x31,
} as const

export interface Node {
  tag: number
  raw: Buffer
  value: Buffer
}

function bad(): never {
  throw new Error("Malformed DER")
}

export function read(buf: Buffer, pos = 0): Node {
  if (pos + 2 > buf.length) bad()
  const tag = buf[pos]
  if ((tag & 0x1f) === 0x1f) bad()
  let len = buf[pos + 1]
  let start = pos + 2
  if (len & 0x80) {
    const n = len & 0x7f
    if (n === 0 || n > 4 || start + n > buf.length) bad()
    len = 0
    for (let i = 0; i < n; i++) len = len * 256 + buf[start + i]
    start += n
  }
  const end = start + len
  if (end > buf.length) bad()
  return { tag, raw: buf.subarray(pos, end), value: buf.subarray(start, end) }
}

export function parse(buf: Buffer, tag?: number): Node {
  const node = read(buf)
  if (node.raw.length !== buf.length) bad()
  return expect(node, tag)
}

export function expect(node: Node | undefined, tag?: number): Node {
  if (!node || (tag !== undefined && node.tag !== tag)) bad()
  return node
}

export function children(node: Node, tag?: number): Node[] {
  if (!(node.tag & 0x20)) bad()
  expect(node, tag)
  const out: Node[] = []
  for (let pos = 0; pos < node.value.length; ) {
    const child = read(node.value, pos)
    out.push(child)
    pos += child.raw.length
  }
  return out
}

export function oid(node: Node): string {
  const v = expect(node, Tag.oid).value
  if (!v.length) bad()
  const parts: number[] = []
  let acc = 0
  for (const b of v) {
    acc = acc * 128 + (b & 0x7f)
    if (!(b & 0x80)) {
      parts.push(acc)
      acc = 0
    }
  }
  if (v[v.length - 1] & 0x80) bad()
  const first = parts.shift()!
  const head = first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80]
  return [...head, ...parts].join(".")
}

export function integer(node: Node, tag: number = Tag.integer): bigint {
  const v = expect(node, tag).value
  if (!v.length || v[0] & 0x80) bad()
  return v.reduce((acc, b) => acc * 256n + BigInt(b), 0n)
}

export function bitString(node: Node): Buffer {
  const v = expect(node, Tag.bitString).value
  if (v[0] !== 0) bad()
  return v.subarray(1)
}

export function time(node: Node): number {
  const s = node.value.toString("latin1")
  const m =
    node.tag === Tag.utcTime
      ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s)
      : node.tag === Tag.generalizedTime
        ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s)
        : null
  if (!m) bad()
  const year = node.tag === Tag.utcTime ? (Number(m[1]) < 50 ? 2000 : 1900) + Number(m[1]) : Number(m[1])
  return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
}
