import { describe, expect, test } from "bun:test"
import { createHash, generateKeyPairSync, sign, X509Certificate, type KeyObject } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import {
  INTEL_SGX_ROOT_SPKI_SHA256,
  replayRtmrs,
  runtimeEvents,
  verifyTdxQuote,
  type Collateral,
} from "../../../src/kilocode/corleth/tee/tdx"

const dir = path.join(import.meta.dir, "fixtures/tee")
const read = (name: string) => readFileSync(path.join(dir, name), "utf8")
const hasEvidence = existsSync(path.join(dir, "cpu-quote.hex"))
const optional = (name: string, fallback: string) => (hasEvidence ? read(name) : fallback)
const quotes = { cpu: optional("cpu-quote.hex", "").trim(), "gpu-host": optional("gpu-host-quote.hex", "").trim() }
const logs = {
  cpu: JSON.parse(optional("cpu-event-log.json", "[]")),
  "gpu-host": JSON.parse(optional("gpu-host-event-log.json", "[]")),
}
const recorded: Record<string, { status: number; headers: Record<string, string>; body: string }> = JSON.parse(
  optional("intel-collateral.json", "{}"),
)
const NOW = Date.parse("2026-12-07T15:00:00Z")

function replay(overrides: Record<string, (body: Buffer) => Buffer> = {}) {
  const calls: string[] = []
  const f = (async (url: string) => {
    calls.push(String(url))
    const r = recorded[String(url)]
    if (!r) return new Response("", { status: 404 })
    const body = Buffer.from(r.body, "base64")
    return new Response(new Uint8Array(overrides[String(url)]?.(body) ?? body), {
      status: r.status,
      headers: r.headers,
    })
  }) as unknown as typeof fetch
  return { fetch: f, calls }
}

const hexBytes = (h: string) => Buffer.from(h, "hex")
const flip = (quote: string, offset: number) => {
  const q = hexBytes(quote)
  q[offset] ^= 1
  return q.toString("hex")
}

describe.skipIf(!hasEvidence)("real quotes", () => {
  for (const name of ["cpu", "gpu-host"] as const) {
    test(`${name} quote verifies against Intel collateral`, async () => {
      const r = replay()
      const v = await verifyTdxQuote(quotes[name], { fetch: r.fetch, now: NOW })
      expect(v.tcbStatus).toBe("UpToDate")
      expect(v.advisoryIds).toEqual([])
      expect(v.debug).toBe(false)
      expect(v.fmspc).toBe(name === "cpu" ? "20a06f000000" : "00a06d080000")
      expect(v.collateralExpires).toBeGreaterThan(NOW)
      expect(v.report.rtmr).toEqual(replayRtmrs(logs[name]))
      expect(r.calls).toHaveLength(4)
      await verifyTdxQuote(quotes[name], { fetch: r.fetch, now: NOW + 1000 })
      expect(r.calls).toHaveLength(4)
      await verifyTdxQuote(quotes[name], { fetch: r.fetch, now: v.collateralExpires + 1 }).catch(() => {})
      expect(r.calls).toHaveLength(8)
    })
  }

  test("pinned root matches Intel's published root and the quote chain", () => {
    const published = new X509Certificate(read("intel-sgx-root-ca.pem"))
    const spki = published.publicKey.export({ type: "spki", format: "der" })
    expect(createHash("sha256").update(spki).digest("hex")).toBe(INTEL_SGX_ROOT_SPKI_SHA256)
    for (const quote of Object.values(quotes)) {
      const pem = hexBytes(quote)
        .toString("latin1")
        .match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g)!
      expect(new X509Certificate(pem[2]).raw.equals(published.raw)).toBe(true)
    }
  })

  test("event logs replay to the quoted RTMRs and runtime digests are checked", () => {
    for (const name of ["cpu", "gpu-host"] as const) {
      const v = hexBytes(quotes[name])
        .subarray(48 + 328, 48 + 520)
        .toString("hex")
      expect(replayRtmrs(logs[name]).join("")).toBe(v)
      const events = runtimeEvents(logs[name])
      expect(events[0].event).toBe("system-preparing")
      expect(events.at(-1)!.event).toBe("system-ready")
      expect(events.find((e) => e.event === "compose-hash")!.payload).toHaveLength(32)
    }
    const tampered = structuredClone(logs.cpu)
    const i = tampered.findIndex((e: any) => e.event === "compose-hash")
    tampered[i].event_payload = "00" + tampered[i].event_payload.slice(2)
    expect(() => runtimeEvents(tampered)).toThrow("event log digest does not match")
    expect(() => replayRtmrs(tampered)).toThrow("event log digest does not match")
  })

  test("a flipped bit in the TD report body fails the quote signature", async () => {
    await expect(verifyTdxQuote(flip(quotes.cpu, 48 + 400), { fetch: replay().fetch, now: NOW })).rejects.toThrow(
      "CPU TEE quote signature is invalid",
    )
  })

  test("a flipped bit in the enclave report fails its signature", async () => {
    await expect(verifyTdxQuote(flip(quotes.cpu, 636 + 134 + 10), { fetch: replay().fetch, now: NOW })).rejects.toThrow(
      "CPU TEE enclave report signature is invalid",
    )
  })

  test("an unpinned root is rejected", async () => {
    await expect(
      verifyTdxQuote(quotes.cpu, { fetch: replay().fetch, now: NOW, rootSpkiSha256: "00".repeat(32) }),
    ).rejects.toThrow("CPU TEE root certificate is not trusted")
  })

  test("expired collateral is rejected", async () => {
    await expect(
      verifyTdxQuote(quotes.cpu, { fetch: replay().fetch, now: Date.parse("2027-01-20T00:00:00Z") }),
    ).rejects.toThrow(/expired/)
  })

  test("TCB info edited after signing is rejected", async () => {
    const url = "https://api.trustedservices.intel.com/tdx/certification/v4/tcb?fmspc=20a06f000000"
    const r = replay({
      [url]: (b) => Buffer.from(b.toString().replace('"tcbStatus":"OutOfDate"', '"tcbStatus":"UpToDate"')),
    })
    await expect(verifyTdxQuote(quotes.cpu, { fetch: r.fetch, now: NOW })).rejects.toThrow(
      "CPU TEE TCB info signature is invalid",
    )
  })

  test("unavailable collateral fails closed", async () => {
    const f = (async () => new Response("", { status: 503 })) as unknown as typeof fetch
    await expect(verifyTdxQuote(quotes.cpu, { fetch: f, now: NOW })).rejects.toThrow(
      "CPU TEE collateral is unavailable",
    )
  })

  test("malformed quotes are rejected", async () => {
    await expect(verifyTdxQuote("zz", { now: NOW })).rejects.toThrow("CPU TEE quote is malformed")
    await expect(verifyTdxQuote(flip(quotes.cpu, 0), { now: NOW })).rejects.toThrow(
      "CPU TEE quote version is not supported",
    )
    await expect(verifyTdxQuote(quotes.cpu + "01", { now: NOW })).rejects.toThrow("CPU TEE quote is malformed")
  })
})

const len = (n: number) => (n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255])
const tlv = (tag: number, ...parts: Uint8Array[]) => {
  const v = Buffer.concat(parts)
  return Buffer.concat([Buffer.from([tag, ...len(v.length)]), v])
}
const seq = (...parts: Uint8Array[]) => tlv(0x30, ...parts)
const int = (n: number | bigint) => {
  let h = BigInt(n).toString(16)
  if (h.length % 2) h = "0" + h
  if (parseInt(h[0], 16) >= 8) h = "00" + h
  return tlv(0x02, Buffer.from(h, "hex"))
}
const oid = (s: string) => {
  const [a, b, ...rest] = s.split(".").map(Number)
  const out = [40 * a + b]
  for (const n of rest) {
    const groups = [n & 0x7f]
    for (let v = n >> 7; v; v >>= 7) groups.unshift((v & 0x7f) | 0x80)
    out.push(...groups)
  }
  return tlv(0x06, Buffer.from(out))
}
const octet = (b: Uint8Array) => tlv(0x04, b)
const name = (cn: string) => seq(tlv(0x31, seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(cn)))))
const utc = (ms: number) => tlv(0x17, Buffer.from(new Date(ms).toISOString().replace(/[-:T]/g, "").slice(2, 14) + "Z"))
const ALG = seq(oid("1.2.840.10045.4.3.2"))
const SGX = "1.2.840.113741.1.13.1"
const signDer = (data: Buffer, key: KeyObject) => tlv(0x03, Buffer.from([0]), sign("sha256", data, key))
const p1363 = (data: Uint8Array, key: KeyObject) => sign("sha256", data, { key, dsaEncoding: "ieee-p1363" })
const u16 = (n: number) => Buffer.from([n & 255, n >> 8])
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n)
  return b
}
const keypair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" })
const YEAR = 365 * 86400_000

function cert(o: {
  serial: number
  issuer: string
  subject: string
  pub: KeyObject
  signer: KeyObject
  ca?: boolean
  ext?: Buffer
}) {
  const exts = [
    ...(o.ca
      ? [seq(oid("2.5.29.19"), tlv(0x01, Buffer.from([0xff])), octet(seq(tlv(0x01, Buffer.from([0xff])))))]
      : []),
    ...(o.ext ? [seq(oid(SGX), octet(o.ext))] : []),
  ]
  const tbs = seq(
    tlv(0xa0, int(2)),
    int(o.serial),
    ALG,
    name(o.issuer),
    seq(utc(NOW - YEAR), utc(NOW + YEAR)),
    name(o.subject),
    o.pub.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(...exts)),
  )
  return seq(tbs, ALG, signDer(tbs, o.signer))
}

function crl(issuer: string, signer: KeyObject, revoked: number[], next = NOW + 30 * 86400_000) {
  const tbs = seq(
    int(1),
    ALG,
    name(issuer),
    utc(NOW - 86400_000),
    utc(next),
    ...(revoked.length ? [seq(...revoked.map((s) => seq(int(s), utc(NOW - 86400_000))))] : []),
  )
  return seq(tbs, ALG, signDer(tbs, signer))
}

const pem = (d: Buffer) =>
  `-----BEGIN CERTIFICATE-----\n${d.toString("base64").replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`

const CPU_SVN = [5, 5, 2, 2, 5, 255, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]
const comps = (svns: number[]) => svns.map((svn) => ({ svn }))
const tdxSvn = (third: number) => [5, 0, third, ...Array(13).fill(0)]

interface World {
  revokedLeaf?: boolean
  revokedCa?: boolean
  revokedSigner?: boolean
  foreignCrlSigner?: boolean
  debug?: boolean
  qeIsvSvn?: number
  badBinding?: boolean
  tcbStatus?: string
  tcbNext?: number
  moduleIsvSvn?: number
  platformTdx?: number
}

function world(o: World = {}) {
  const root = keypair()
  const ca = keypair()
  const leaf = keypair()
  const signer = keypair()
  const att = keypair()
  const R = "Intel SGX Root CA"
  const C = "Intel SGX PCK Platform CA"
  const sgxExt = seq(
    seq(oid(`${SGX}.1`), octet(Buffer.alloc(16))),
    seq(
      oid(`${SGX}.2`),
      seq(
        ...CPU_SVN.map((v, i) => seq(oid(`${SGX}.2.${i + 1}`), int(v))),
        seq(oid(`${SGX}.2.17`), int(13)),
        seq(oid(`${SGX}.2.18`), octet(Buffer.from(CPU_SVN))),
      ),
    ),
    seq(oid(`${SGX}.3`), octet(Buffer.alloc(2))),
    seq(oid(`${SGX}.4`), octet(Buffer.from("90c06f000000", "hex"))),
    seq(oid(`${SGX}.5`), tlv(0x0a, Buffer.from([1]))),
  )
  const rootCert = cert({ serial: 1, issuer: R, subject: R, pub: root.publicKey, signer: root.privateKey, ca: true })
  const caCert = cert({ serial: 2, issuer: R, subject: C, pub: ca.publicKey, signer: root.privateKey, ca: true })
  const leafCert = cert({
    serial: 3,
    issuer: C,
    subject: "Intel SGX PCK Certificate",
    pub: leaf.publicKey,
    signer: ca.privateKey,
    ext: sgxExt,
  })
  const signerCert = cert({
    serial: 4,
    issuer: R,
    subject: "Intel SGX TCB Signing",
    pub: signer.publicKey,
    signer: root.privateKey,
  })

  const header = Buffer.concat([
    Buffer.from("0400020081000000", "hex"),
    Buffer.alloc(4),
    Buffer.from("939a7233f79c4ca9940a0db3957f0607", "hex"),
    Buffer.alloc(20),
  ])
  const body = Buffer.concat([
    Buffer.from("0b010500000000000000000000000000", "hex"),
    Buffer.alloc(48, 0x5e),
    Buffer.alloc(48),
    Buffer.alloc(8),
    Buffer.from("0000001000000000", "hex"),
    Buffer.from("0702000000000000", "hex"),
    Buffer.alloc(48, 0x11),
    Buffer.alloc(48 * 3),
    Buffer.alloc(48 * 4, 0x22),
    Buffer.alloc(64, 0x33),
  ])
  if (o.debug) body[120] |= 1
  const attKey = att.publicKey.export({ type: "spki", format: "der" }).subarray(-64)
  const auth = Buffer.alloc(32, 7)
  const qeReport = Buffer.alloc(384)
  qeReport[48] = 0x11
  Buffer.from("dc9e2a7c6f948f17474e34a7fc43ed030f7c1563f1babddf6340c82e0e54a8c5", "hex").copy(qeReport, 128)
  qeReport.writeUInt16LE(2, 256)
  qeReport.writeUInt16LE(o.qeIsvSvn ?? 4, 258)
  createHash("sha256")
    .update(attKey)
    .update(o.badBinding ? Buffer.alloc(32) : auth)
    .digest()
    .copy(qeReport, 320)
  const chain = Buffer.from(pem(leafCert) + pem(caCert) + pem(rootCert))
  const inner = Buffer.concat([
    qeReport,
    p1363(qeReport, leaf.privateKey),
    u16(auth.length),
    auth,
    u16(5),
    u32(chain.length),
    chain,
  ])
  const sig = Buffer.concat([
    p1363(Buffer.concat([header, body]), att.privateKey),
    attKey,
    u16(6),
    u32(inner.length),
    inner,
  ])
  const quote = Buffer.concat([header, body, u32(sig.length), sig]).toString("hex")

  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z")
  const dates = { issueDate: iso(NOW - 3600_000), nextUpdate: iso(NOW + 30 * 86400_000) }
  const signed = (field: string, value: unknown) => {
    const raw = JSON.stringify(value)
    return {
      body: `{"${field}":${raw},"signature":"${p1363(Buffer.from(raw), signer.privateKey).toString("hex")}"}`,
      issuerChain: pem(signerCert) + pem(rootCert),
    }
  }
  const zero48 = "00".repeat(48)
  const collateral: Collateral = {
    rootCrl: crl(R, o.foreignCrlSigner ? keypair().privateKey : root.privateKey, [
      ...(o.revokedCa ? [2] : []),
      ...(o.revokedSigner ? [4] : []),
    ]),
    pckCrl: crl(C, ca.privateKey, o.revokedLeaf ? [99, 3] : [99]),
    qeIdentity: signed("enclaveIdentity", {
      id: "TD_QE",
      version: 2,
      ...dates,
      miscselect: "00000000",
      miscselectMask: "FFFFFFFF",
      attributes: "11000000000000000000000000000000",
      attributesMask: "FBFFFFFFFFFFFFFF0000000000000000",
      mrsigner: "DC9E2A7C6F948F17474E34A7FC43ED030F7C1563F1BABDDF6340C82E0E54A8C5",
      isvprodid: 2,
      tcbLevels: [
        { tcb: { isvsvn: 4 }, tcbStatus: "UpToDate" },
        { tcb: { isvsvn: 2 }, tcbStatus: "OutOfDate", advisoryIDs: ["INTEL-SA-QE"] },
      ],
    }),
    tcbInfo: signed("tcbInfo", {
      id: "TDX",
      version: 3,
      ...dates,
      ...(o.tcbNext ? { nextUpdate: iso(o.tcbNext) } : {}),
      fmspc: "90C06F000000",
      pceId: "0000",
      tcbType: 0,
      tdxModule: { mrsigner: zero48, attributes: "0000000000000000", attributesMask: "FFFFFFFFFFFFFFFF" },
      tdxModuleIdentities: [
        {
          id: "TDX_01",
          mrsigner: zero48,
          attributes: "0000000000000000",
          attributesMask: "FFFFFFFFFFFFFFFF",
          tcbLevels: [
            { tcb: { isvsvn: o.moduleIsvSvn ?? 11 }, tcbStatus: "UpToDate" },
            { tcb: { isvsvn: 2 }, tcbStatus: "OutOfDate", advisoryIDs: ["INTEL-SA-MODULE"] },
          ],
        },
      ],
      tcbLevels: [
        {
          tcb: { sgxtcbcomponents: comps(CPU_SVN), pcesvn: 13, tdxtcbcomponents: comps(tdxSvn(o.platformTdx ?? 5)) },
          tcbStatus: o.tcbStatus ?? "UpToDate",
        },
        {
          tcb: { sgxtcbcomponents: comps(CPU_SVN.map(() => 0)), pcesvn: 5, tdxtcbcomponents: comps(tdxSvn(2)) },
          tcbStatus: "OutOfDate",
          advisoryIDs: ["INTEL-SA-PLATFORM"],
        },
      ],
    }),
  }
  const pin = createHash("sha256")
    .update(root.publicKey.export({ type: "spki", format: "der" }))
    .digest("hex")
  return { quote, collateral, pin }
}

const check = (o: World = {}) => {
  const w = world(o)
  return verifyTdxQuote(w.quote, { collateral: w.collateral, now: NOW, rootSpkiSha256: w.pin })
}

describe("synthetic PKI", () => {
  test("a well-formed chain verifies", async () => {
    const v = await check()
    expect(v.tcbStatus).toBe("UpToDate")
    expect(v.fmspc).toBe("90c06f000000")
    expect(v.debug).toBe(false)
  })

  test("is not trusted under the Intel pin", async () => {
    const w = world()
    await expect(verifyTdxQuote(w.quote, { collateral: w.collateral, now: NOW })).rejects.toThrow(
      "CPU TEE root certificate is not trusted",
    )
  })

  test("a revoked PCK serial is rejected", async () => {
    await expect(check({ revokedLeaf: true })).rejects.toThrow("CPU TEE platform certificate is revoked")
  })

  test("a revoked intermediate is rejected", async () => {
    await expect(check({ revokedCa: true })).rejects.toThrow("CPU TEE platform certificate is revoked")
  })

  test("a revoked collateral signing certificate is rejected", async () => {
    await expect(check({ revokedSigner: true })).rejects.toThrow("signing certificate is revoked")
  })

  test("a revocation list with a foreign signature is rejected", async () => {
    await expect(check({ foreignCrlSigner: true })).rejects.toThrow("CPU TEE root revocation list is invalid")
  })

  test("expired TCB info is rejected", async () => {
    await expect(check({ tcbNext: NOW - 1000 })).rejects.toThrow("CPU TEE TCB info is expired")
  })

  test("an attestation key not bound to the enclave report is rejected", async () => {
    await expect(check({ badBinding: true })).rejects.toThrow(
      "CPU TEE attestation key is not bound to the enclave report",
    )
  })

  test("debug TDs are reported, not rejected", async () => {
    expect((await check({ debug: true })).debug).toBe(true)
  })

  test("an outdated quoting enclave downgrades the status", async () => {
    const v = await check({ qeIsvSvn: 3 })
    expect(v.tcbStatus).toBe("OutOfDate")
    expect(v.advisoryIds).toEqual(["INTEL-SA-QE"])
  })

  test("an outdated TDX module downgrades the status", async () => {
    const v = await check({ moduleIsvSvn: 12 })
    expect(v.tcbStatus).toBe("OutOfDate")
    expect(v.advisoryIds).toEqual(["INTEL-SA-MODULE"])
  })

  test("TDX components below the first level select the next one", async () => {
    const v = await check({ platformTdx: 6 })
    expect(v.tcbStatus).toBe("OutOfDate")
    expect(v.advisoryIds).toEqual(["INTEL-SA-PLATFORM"])
  })

  test("configuration statuses converge with an outdated enclave", async () => {
    expect((await check({ tcbStatus: "ConfigurationNeeded", qeIsvSvn: 3 })).tcbStatus).toBe(
      "OutOfDateConfigurationNeeded",
    )
  })

  test("revoked and unsupported TCBs fail closed", async () => {
    await expect(check({ tcbStatus: "Revoked" })).rejects.toThrow("CPU TEE TCB is revoked")
    await expect(check({ qeIsvSvn: 1 })).rejects.toThrow("CPU TEE enclave TCB is not supported")
  })
})
