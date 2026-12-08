import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto"
import * as der from "./der"

const { Tag } = der

export interface TdxReport {
  teeTcbSvn: string
  mrSeam: string
  mrSignerSeam: string
  seamAttributes: string
  tdAttributes: string
  xfam: string
  mrTd: string
  mrConfigId: string
  mrOwner: string
  mrOwnerConfig: string
  rtmr: [string, string, string, string]
  reportData: string
}

export interface TdxVerdict {
  report: TdxReport
  tcbStatus: string
  advisoryIds: string[]
  debug: boolean
  fmspc: string
  collateralExpires: number
}

export interface SignedCollateral {
  body: string
  issuerChain: string
}

export interface Collateral {
  rootCrl: Uint8Array
  pckCrl: Uint8Array
  qeIdentity: SignedCollateral
  tcbInfo: SignedCollateral
}

export interface VerifyOptions {
  fetch?: typeof fetch
  now?: number
  collateral?: Collateral
  rootSpkiSha256?: string
}

export interface EventLogEntry {
  imr: number
  event_type: number
  digest: string
  event: string
  event_payload: string
}

export const INTEL_SGX_ROOT_SPKI_SHA256 = "a0af031289f5d5d4132f9186068a7fc13628633ba235777472e29b6b6c67a49e"
export const ROOT_CRL_URL = "https://certificates.trustedservices.intel.com/IntelSGXRootCA.der"
export const PCS_URL = "https://api.trustedservices.intel.com"

const QE_VENDOR_ID = "939a7233f79c4ca9940a0db3957f0607"
const HEADER = 48
const BODY = 584
const QE_REPORT = 384
const OID = {
  ecdsaSha256: "1.2.840.10045.4.3.2",
  commonName: "2.5.4.3",
  basicConstraints: "2.5.29.19",
  sgx: "1.2.840.113741.1.13.1",
}
const P256_SPKI_PREFIX = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex")

function fail(message: string): never {
  throw new Error(`CPU TEE ${message}`)
}

const sha256 = (...parts: Uint8Array[]) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest()
const sha384 = (...parts: Uint8Array[]) => parts.reduce((h, p) => h.update(p), createHash("sha384")).digest()

function hex(value: string, bytes: number | undefined, what: string): Buffer {
  if (typeof value !== "string" || !/^([0-9a-fA-F]{2})*$/.test(value)) fail(`${what} is malformed`)
  const out = Buffer.from(value, "hex")
  if (bytes !== undefined && out.length !== bytes) fail(`${what} is malformed`)
  return out
}

function ecdsa(data: Uint8Array, key: KeyObject, sig: Uint8Array, encoding: "der" | "ieee-p1363") {
  try {
    return verify("sha256", data, { key, dsaEncoding: encoding }, sig)
  } catch {
    return false
  }
}

interface Cert {
  tbs: Buffer
  sig: Buffer
  sigAlg: string
  serial: string
  issuer: Buffer
  subject: Buffer
  cn: string
  notBefore: number
  notAfter: number
  spki: Buffer
  key: KeyObject
  ca: boolean
  ext: Map<string, Buffer>
}

function commonName(name: Buffer) {
  for (const rdn of der.children(der.parse(name, Tag.sequence))) {
    for (const atv of der.children(rdn, Tag.set)) {
      const [type, value] = der.children(atv, Tag.sequence)
      if (der.oid(type) === OID.commonName) return value.value.toString("utf8")
    }
  }
  return ""
}

function parseCert(buf: Buffer): Cert {
  const [tbs, alg, sig] = der.children(der.parse(buf, Tag.sequence))
  const fields = der.children(der.expect(tbs, Tag.sequence))
  const [serial, , issuer, validity, subject, spki, ...rest] = fields[0].tag === 0xa0 ? fields.slice(1) : fields
  const [notBefore, notAfter] = der.children(der.expect(validity, Tag.sequence))
  const ext = new Map<string, Buffer>()
  const extNode = rest.find((n) => n.tag === 0xa3)
  if (extNode) {
    for (const e of der.children(der.children(extNode)[0], Tag.sequence)) {
      const parts = der.children(e, Tag.sequence)
      ext.set(der.oid(parts[0]), der.expect(parts.at(-1), Tag.octetString).value)
    }
  }
  const bc = ext.get(OID.basicConstraints)
  const bcFields = bc ? der.children(der.parse(bc, Tag.sequence)) : []
  const key = createPublicKey({ key: der.expect(spki, Tag.sequence).raw, format: "der", type: "spki" })
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error()
  return {
    tbs: tbs.raw,
    sig: der.bitString(sig),
    sigAlg: der.oid(der.children(der.expect(alg, Tag.sequence))[0]),
    serial: der.integer(serial).toString(16),
    issuer: der.expect(issuer, Tag.sequence).raw,
    subject: der.expect(subject, Tag.sequence).raw,
    cn: commonName(subject.raw),
    notBefore: der.time(notBefore),
    notAfter: der.time(notAfter),
    spki: spki.raw,
    key,
    ca: bcFields[0]?.tag === Tag.boolean && bcFields[0].value[0] !== 0,
    ext,
  }
}

function pemChain(pem: string, what: string): Cert[] {
  const blocks = [...pem.matchAll(/-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+?)-----END CERTIFICATE-----/g)]
  if (!blocks.length) fail(`${what} certificate chain is malformed`)
  try {
    return blocks.map((m) => parseCert(Buffer.from(m[1].replace(/\s+/g, ""), "base64")))
  } catch {
    fail(`${what} certificate chain is malformed`)
  }
}

function verifyChain(chain: Cert[], pin: string, now: number, what: string) {
  const root = chain.at(-1)!
  if (sha256(root.spki).toString("hex") !== pin) fail("root certificate is not trusted")
  chain.forEach((cert, i) => {
    const issuer = chain[i + 1] ?? cert
    if (
      !cert.issuer.equals(issuer.subject) ||
      cert.sigAlg !== OID.ecdsaSha256 ||
      !ecdsa(cert.tbs, issuer.key, cert.sig, "der")
    )
      fail(`${what} certificate chain is invalid`)
    if (i > 0 && !cert.ca) fail(`${what} certificate chain is invalid`)
    if (now < cert.notBefore || now > cert.notAfter) fail(`${what} certificate is expired`)
  })
}

interface Crl {
  nextUpdate: number
  revoked: Set<string>
}

function parseCrl(buf: Uint8Array, issuer: Cert, now: number, what: string): Crl {
  let crl: Crl & { thisUpdate: number }
  try {
    const [tbs, alg, sig] = der.children(der.parse(Buffer.from(buf), Tag.sequence))
    const fields = der.children(der.expect(tbs, Tag.sequence))
    const [, , name, thisUpdate, nextUpdate, list] = fields[0].tag === Tag.integer ? fields : [undefined, ...fields]
    if (der.oid(der.children(der.expect(alg, Tag.sequence))[0]) !== OID.ecdsaSha256) throw new Error()
    if (!der.expect(name, Tag.sequence).raw.equals(issuer.subject)) throw new Error()
    if (!ecdsa(tbs.raw, issuer.key, der.bitString(sig), "der")) throw new Error()
    const entries = list?.tag === Tag.sequence ? der.children(list) : []
    crl = {
      thisUpdate: der.time(der.expect(thisUpdate)),
      nextUpdate: der.time(der.expect(nextUpdate)),
      revoked: new Set(entries.map((e) => der.integer(der.children(e, Tag.sequence)[0]).toString(16))),
    }
  } catch {
    fail(`${what} revocation list is invalid`)
  }
  if (now < crl.thisUpdate || now > crl.nextUpdate) fail(`${what} revocation list is expired`)
  return crl
}

function rawJsonField(body: string, key: string): string {
  let depth = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch === '"') {
      let end = i + 1
      while (end < body.length && body[end] !== '"') end += body[end] === "\\" ? 2 : 1
      const name = body.slice(i + 1, end)
      i = end
      if (depth !== 1 || name !== key) continue
      let j = end + 1
      while (/\s/.test(body[j] ?? "")) j++
      if (body[j] !== ":") continue
      j++
      while (/\s/.test(body[j] ?? "")) j++
      if (body[j] !== "{") break
      let d = 0
      for (let k = j; k < body.length; k++) {
        const c = body[k]
        if (c === '"') {
          k++
          while (k < body.length && body[k] !== '"') k += body[k] === "\\" ? 2 : 1
        } else if (c === "{" || c === "[") d++
        else if (c === "}" || c === "]") {
          if (--d === 0) return body.slice(j, k + 1)
        }
      }
      break
    } else if (ch === "{" || ch === "[") depth++
    else if (ch === "}" || ch === "]") depth--
  }
  return fail("collateral is malformed")
}

function signedJson(
  input: SignedCollateral,
  field: "tcbInfo" | "enclaveIdentity",
  pin: string,
  rootCrl: Crl,
  now: number,
  what: string,
) {
  const chain = pemChain(input.issuerChain, what)
  verifyChain(chain, pin, now, what)
  if (chain.slice(0, -1).some((c) => rootCrl.revoked.has(c.serial))) fail(`${what} signing certificate is revoked`)
  const raw = rawJsonField(input.body, field)
  let signature: unknown
  let value: any
  try {
    signature = JSON.parse(input.body).signature
    value = JSON.parse(raw)
  } catch {
    fail(`${what} is malformed`)
  }
  if (!ecdsa(Buffer.from(raw, "utf8"), chain[0].key, hex(signature as string, 64, what), "ieee-p1363"))
    fail(`${what} signature is invalid`)
  const issued = Date.parse(value.issueDate)
  const next = Date.parse(value.nextUpdate)
  if (!(issued <= now) || !(now <= next)) fail(`${what} is expired`)
  return { value, nextUpdate: next }
}

interface PckInfo {
  fmspc: string
  pceId: string
  pceSvn: number
  cpuSvn: number[]
}

function pckInfo(cert: Cert): PckInfo {
  const ext = cert.ext.get(OID.sgx)
  if (!ext) fail("platform certificate is malformed")
  try {
    const items = new Map(
      der.children(der.parse(ext, Tag.sequence)).map((n) => {
        const [id, value] = der.children(n, Tag.sequence)
        return [der.oid(id), value] as const
      }),
    )
    const tcb = new Map(
      der.children(der.expect(items.get(`${OID.sgx}.2`), Tag.sequence)).map((n) => {
        const [id, value] = der.children(n, Tag.sequence)
        return [der.oid(id), value] as const
      }),
    )
    const cpuSvn = Array.from({ length: 16 }, (_, i) =>
      Number(der.integer(der.expect(tcb.get(`${OID.sgx}.2.${i + 1}`)))),
    )
    return {
      cpuSvn,
      pceSvn: Number(der.integer(der.expect(tcb.get(`${OID.sgx}.2.17`)))),
      pceId: der.expect(items.get(`${OID.sgx}.3`), Tag.octetString).value.toString("hex"),
      fmspc: der.expect(items.get(`${OID.sgx}.4`), Tag.octetString).value.toString("hex"),
    }
  } catch {
    fail("platform certificate is malformed")
  }
}

interface ParsedQuote {
  signed: Buffer
  body: Buffer
  quoteSig: Buffer
  attestationKey: Buffer
  qeReport: Buffer
  qeReportSig: Buffer
  qeAuth: Buffer
  pckPem: string
}

function parseQuote(quoteHex: string): ParsedQuote {
  const q = hex(quoteHex.trim(), undefined, "quote")
  if (q.length < HEADER + BODY + 4) fail("quote is malformed")
  if (q.readUInt16LE(0) !== 4) fail("quote version is not supported")
  if (q.readUInt16LE(2) !== 2) fail("quote attestation key type is not supported")
  if (q.readUInt32LE(4) !== 0x81) fail("quote is not a TDX quote")
  if (q.subarray(12, 28).toString("hex") !== QE_VENDOR_ID) fail("quote enclave vendor is not Intel")
  const sigLen = q.readUInt32LE(HEADER + BODY)
  const s = q.subarray(HEADER + BODY + 4, HEADER + BODY + 4 + sigLen)
  if (s.length !== sigLen || q.subarray(HEADER + BODY + 4 + sigLen).some((b) => b !== 0)) fail("quote is malformed")
  let pos = 0
  const take = (n: number) => {
    if (pos + n > s.length) fail("quote is malformed")
    pos += n
    return s.subarray(pos - n, pos)
  }
  const quoteSig = take(64)
  const attestationKey = take(64)
  if (take(2).readUInt16LE(0) !== 6) fail("quote certification data is not supported")
  const outerLen = take(4).readUInt32LE(0)
  if (pos + outerLen !== s.length) fail("quote is malformed")
  const qeReport = take(QE_REPORT)
  const qeReportSig = take(64)
  const qeAuth = take(take(2).readUInt16LE(0))
  if (take(2).readUInt16LE(0) !== 5) fail("quote certification data is not supported")
  const pckPem = take(take(4).readUInt32LE(0)).toString("latin1")
  if (pos !== s.length) fail("quote is malformed")
  return {
    signed: q.subarray(0, HEADER + BODY),
    body: q.subarray(HEADER, HEADER + BODY),
    quoteSig,
    attestationKey,
    qeReport,
    qeReportSig,
    qeAuth,
    pckPem,
  }
}

function parseReport(body: Buffer): TdxReport {
  let pos = 0
  const f = (n: number) => body.subarray(pos, (pos += n)).toString("hex")
  return {
    teeTcbSvn: f(16),
    mrSeam: f(48),
    mrSignerSeam: f(48),
    seamAttributes: f(8),
    tdAttributes: f(8),
    xfam: f(8),
    mrTd: f(48),
    mrConfigId: f(48),
    mrOwner: f(48),
    mrOwnerConfig: f(48),
    rtmr: [f(48), f(48), f(48), f(48)],
    reportData: f(64),
  }
}

function masked(value: Buffer, expected: string, mask: string, what: string) {
  const e = hex(expected, value.length, what)
  const m = hex(mask, value.length, what)
  return value.every((b, i) => (b & m[i]) === (e[i] & m[i]))
}

const CONFIG_STATUSES = new Set(["ConfigurationNeeded", "ConfigurationAndSWHardeningNeeded"])

function converge(status: string, other: string) {
  if (other === "Revoked") return "Revoked"
  if (other !== "OutOfDate") return status
  if (status === "UpToDate" || status === "SWHardeningNeeded") return "OutOfDate"
  if (CONFIG_STATUSES.has(status)) return "OutOfDateConfigurationNeeded"
  return status
}

const advisories = (level: any): string[] => (Array.isArray(level?.advisoryIDs) ? level.advisoryIDs : [])

const cache = new WeakMap<object, Map<string, { collateral: Collateral; expires: number }>>()

async function fetchCollateral(f: typeof fetch, ca: string, fmspc: string): Promise<Collateral> {
  const get = async (url: string) => {
    const res = await f(url).catch(() => fail("collateral is unavailable"))
    if (!res.ok) fail("collateral is unavailable")
    return res
  }
  const signed = async (url: string, header: string): Promise<SignedCollateral> => {
    const res = await get(url)
    const chain = res.headers.get(header)
    if (!chain) fail("collateral is malformed")
    return { body: await res.text(), issuerChain: decodeURIComponent(chain) }
  }
  const [rootCrl, pckCrl, qeIdentity, tcbInfo] = await Promise.all([
    get(ROOT_CRL_URL).then((r) => r.arrayBuffer()),
    get(`${PCS_URL}/sgx/certification/v4/pckcrl?ca=${ca}&encoding=der`).then((r) => r.arrayBuffer()),
    signed(`${PCS_URL}/tdx/certification/v4/qe/identity`, "SGX-Enclave-Identity-Issuer-Chain"),
    signed(`${PCS_URL}/tdx/certification/v4/tcb?fmspc=${fmspc}`, "TCB-Info-Issuer-Chain"),
  ])
  return { rootCrl: new Uint8Array(rootCrl), pckCrl: new Uint8Array(pckCrl), qeIdentity, tcbInfo }
}

export async function verifyTdxQuote(quoteHex: string, opts: VerifyOptions = {}): Promise<TdxVerdict> {
  const now = opts.now ?? Date.now()
  const pin = opts.rootSpkiSha256 ?? INTEL_SGX_ROOT_SPKI_SHA256
  const q = parseQuote(quoteHex)
  const report = parseReport(q.body)

  const chain = pemChain(q.pckPem, "platform")
  if (chain.length !== 3) fail("platform certificate chain is invalid")
  verifyChain(chain, pin, now, "platform")
  const [leaf, intermediate, root] = chain
  const ca = { "Intel SGX PCK Platform CA": "platform", "Intel SGX PCK Processor CA": "processor" }[intermediate.cn]
  if (!ca || leaf.cn !== "Intel SGX PCK Certificate") fail("platform certificate chain is invalid")
  const pck = pckInfo(leaf)

  const attKey = createPublicKey({
    key: Buffer.concat([P256_SPKI_PREFIX, Buffer.from([4]), q.attestationKey]),
    format: "der",
    type: "spki",
  })
  if (!ecdsa(q.qeReport, leaf.key, q.qeReportSig, "ieee-p1363")) fail("enclave report signature is invalid")
  const qeReportData = q.qeReport.subarray(320, 384)
  if (
    !qeReportData.subarray(0, 32).equals(sha256(q.attestationKey, q.qeAuth)) ||
    qeReportData.subarray(32).some((b) => b !== 0)
  )
    fail("attestation key is not bound to the enclave report")
  if (!ecdsa(q.signed, attKey, q.quoteSig, "ieee-p1363")) fail("quote signature is invalid")

  const fetcher = opts.fetch ?? globalThis.fetch
  const byFetch = cache.get(fetcher) ?? new Map()
  const cacheKey = `${ca}:${pck.fmspc}`
  const cached = opts.collateral ? undefined : byFetch.get(cacheKey)
  const collateral =
    opts.collateral ??
    (cached && now < cached.expires ? cached.collateral : await fetchCollateral(fetcher, ca, pck.fmspc))

  const rootCrl = parseCrl(collateral.rootCrl, root, now, "root")
  const pckCrl = parseCrl(collateral.pckCrl, intermediate, now, "platform")
  if (rootCrl.revoked.has(intermediate.serial) || pckCrl.revoked.has(leaf.serial))
    fail("platform certificate is revoked")

  const qe = signedJson(collateral.qeIdentity, "enclaveIdentity", pin, rootCrl, now, "enclave identity")
  const tcb = signedJson(collateral.tcbInfo, "tcbInfo", pin, rootCrl, now, "TCB info")
  const qeId = qe.value
  const info = tcb.value

  if (qeId.id !== "TD_QE" || qeId.version !== 2) fail("enclave identity is not supported")
  const qr = q.qeReport
  if (
    !masked(qr.subarray(16, 20), qeId.miscselect, qeId.miscselectMask, "enclave identity") ||
    !masked(qr.subarray(48, 64), qeId.attributes, qeId.attributesMask, "enclave identity") ||
    !qr.subarray(128, 160).equals(hex(qeId.mrsigner, 32, "enclave identity")) ||
    qr.readUInt16LE(256) !== qeId.isvprodid
  )
    fail("enclave identity does not match")
  const qeSvn = qr.readUInt16LE(258)
  const qeLevel = (qeId.tcbLevels ?? []).find((l: any) => qeSvn >= l?.tcb?.isvsvn)
  if (!qeLevel) fail("enclave TCB is not supported")

  if (info.id !== "TDX" || info.version !== 3) fail("TCB info is not supported")
  if (String(info.fmspc).toLowerCase() !== pck.fmspc || String(info.pceId).toLowerCase() !== pck.pceId)
    fail("TCB info does not match the platform")

  const teeTcbSvn = q.body.subarray(0, 16)
  const moduleVersion = teeTcbSvn[1]
  const svns = (list: any, what: string): number[] => {
    if (!Array.isArray(list) || list.length !== 16) fail(`${what} is malformed`)
    return list.map((c: any) => c?.svn)
  }
  const level = (info.tcbLevels ?? []).find((l: any) => {
    const sgx = svns(l?.tcb?.sgxtcbcomponents, "TCB info")
    const tdx = svns(l?.tcb?.tdxtcbcomponents, "TCB info")
    return (
      sgx.every((svn, i) => pck.cpuSvn[i] >= svn) &&
      pck.pceSvn >= l.tcb.pcesvn &&
      tdx.every((svn, i) => (moduleVersion > 0 && i < 2) || teeTcbSvn[i] >= svn)
    )
  })
  if (!level) fail("TCB is not supported")

  const seamSigner = q.body.subarray(64, 112)
  const seamAttributes = q.body.subarray(112, 120)
  const module =
    moduleVersion > 0
      ? (info.tdxModuleIdentities ?? []).find(
          (m: any) => m?.id === `TDX_${moduleVersion.toString(16).padStart(2, "0").toUpperCase()}`,
        )
      : info.tdxModule
  if (
    !module ||
    !seamSigner.equals(hex(module.mrsigner, 48, "TCB info")) ||
    !masked(seamAttributes, module.attributes, module.attributesMask, "TCB info")
  )
    fail("TDX module identity does not match")
  const moduleLevel =
    moduleVersion > 0 ? (module.tcbLevels ?? []).find((l: any) => teeTcbSvn[0] >= l?.tcb?.isvsvn) : undefined
  if (moduleVersion > 0 && !moduleLevel) fail("TDX module TCB is not supported")

  let tcbStatus = String(level.tcbStatus)
  if (moduleLevel) tcbStatus = converge(tcbStatus, String(moduleLevel.tcbStatus))
  tcbStatus = converge(tcbStatus, String(qeLevel.tcbStatus))
  if (tcbStatus === "Revoked") fail("TCB is revoked")

  const collateralExpires = Math.min(rootCrl.nextUpdate, pckCrl.nextUpdate, qe.nextUpdate, tcb.nextUpdate)
  if (!opts.collateral) {
    byFetch.set(cacheKey, { collateral, expires: collateralExpires })
    cache.set(fetcher, byFetch)
  }

  return {
    report,
    tcbStatus,
    advisoryIds: [...new Set([...advisories(level), ...advisories(moduleLevel), ...advisories(qeLevel)])],
    debug: (q.body[120] & 1) === 1,
    fmspc: pck.fmspc,
    collateralExpires,
  }
}

function eventDigest(e: EventLogEntry) {
  const type = Buffer.alloc(4)
  type.writeUInt32LE(e.event_type >>> 0)
  return sha384(
    type,
    Buffer.from(":"),
    Buffer.from(e.event, "utf8"),
    Buffer.from(":"),
    hex(e.event_payload, undefined, "event log"),
  )
}

export function runtimeEvents(eventLog: EventLogEntry[]): { event: string; payload: Buffer }[] {
  return eventLog
    .filter((e) => e.imr === 3)
    .map((e) => {
      if (!Number.isInteger(e.event_type) || !eventDigest(e).equals(hex(e.digest, 48, "event log")))
        fail("event log digest does not match")
      return { event: e.event, payload: hex(e.event_payload, undefined, "event log") }
    })
}

export function replayRtmrs(eventLog: EventLogEntry[]): [string, string, string, string] {
  if (!Array.isArray(eventLog)) fail("event log is malformed")
  runtimeEvents(eventLog)
  const rtmr = Array.from({ length: 4 }, () => Buffer.alloc(48))
  for (const e of eventLog) {
    if (!Number.isInteger(e.imr) || e.imr < 0 || e.imr > 3) fail("event log is malformed")
    rtmr[e.imr] = sha384(rtmr[e.imr], hex(e.digest, 48, "event log"))
  }
  return rtmr.map((r) => r.toString("hex")) as [string, string, string, string]
}
