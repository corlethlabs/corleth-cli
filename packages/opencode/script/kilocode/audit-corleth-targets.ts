import assert from "node:assert/strict"
import fs from "node:fs/promises"
import path from "node:path"
import { releaseTargets, releasePlatform, executable, runtimeFilesFor } from "../../src/kilocode/corleth/platform"
import { directory } from "./corleth-output"

const dist = directory(path.resolve(import.meta.dirname, "../.."), process.argv.find((arg) => arg.startsWith("--dist="))?.slice(7))
async function architecture(file: string) {
  const handle = await fs.open(file, "r")
  const bytes = Buffer.alloc(4096)
  try { await handle.read(bytes, 0, bytes.length, 0) }
  finally { await handle.close() }
  if (bytes.toString("ascii", 0, 4) === "\x7fELF") {
    assert.equal(bytes[4], 2, "ELF must be 64-bit")
    const machine = bytes.readUInt16LE(18)
    return { os: "linux", arch: machine === 183 ? "arm64" : machine === 62 ? "x64" : "unknown" }
  }
  if (bytes.toString("ascii", 0, 2) === "MZ") {
    const header = bytes.readUInt32LE(0x3c)
    assert.equal(bytes.toString("ascii", header, header + 4), "PE\0\0")
    const machine = bytes.readUInt16LE(header + 4)
    return { os: "windows", arch: machine === 0xaa64 ? "arm64" : machine === 0x8664 ? "x64" : "unknown" }
  }
  assert.equal(bytes.readUInt32LE(0), 0xfeedfacf, "Expected 64-bit Mach-O")
  const cpu = bytes.readUInt32LE(4)
  let offset = 32
  let signed = false
  for (let i = 0; i < bytes.readUInt32LE(16); i++) {
    if (bytes.readUInt32LE(offset) === 0x1d) signed = true
    offset += bytes.readUInt32LE(offset + 4)
    assert(offset <= bytes.length, "Mach-O load commands exceed audit buffer")
  }
  assert(signed, "macOS runtime requires an embedded code signature")
  return { os: "darwin", arch: cpu === 0x100000c ? "arm64" : cpu === 0x1000007 ? "x64" : "unknown" }
}
for (const platform of releaseTargets) {
  const dir = path.join(dist, `corleth-${platform}`)
  const info = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"))
  const expected = { os: platform.split("-")[0], arch: platform.includes("arm64") ? "arm64" : "x64" }
  assert.deepEqual(await architecture(path.join(dir, "bin", executable(platform))), expected)
  if (expected.os === "windows") assert.deepEqual(await architecture(path.join(dir, "bin/corleth-launcher.exe")), expected)
  for (const file of runtimeFilesFor(platform).filter((file) => file !== "CORLETH-RUNTIME.txt")) {
    const stat = await fs.lstat(path.join(dir, "bin", file))
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${platform}/${file}`)
  }
  console.log(JSON.stringify({ platform, version: info.version, binaryFormatAndArchitecture: "passed", runtimeFiles: "passed", nativeExecution: platform === releasePlatform() ? "build smoke passed" : "not available on this host" }))
}
