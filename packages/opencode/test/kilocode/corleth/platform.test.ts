import { expect, test } from "bun:test"
import path from "node:path"
import { releasePlatform, releaseTargets, runtimeFilesFor, executable } from "../../../src/kilocode/corleth/platform"
import { launchContent } from "../../../src/kilocode/corleth/update"
import { updateLock } from "../../../src/kilocode/corleth/update-lock"
import { randomUUID } from "node:crypto"
import { browserCommand } from "../../../src/kilocode/corleth/browser"

test("all six native platform selections match build and packaging targets", () => {
  const values = ["linux", "darwin", "win32"].flatMap((os) => ["arm64", "x64"].map((arch) => releasePlatform(os, arch)))
  expect(values).toEqual([...releaseTargets])
  for (const os of ["linux", "darwin", "win32"]) {
    expect(() => releasePlatform(os, "ia32")).toThrow()
    expect(() => releasePlatform(os, "arm")).toThrow()
  }
  expect(() => releasePlatform("freebsd", "arm64")).toThrow()
})

test("runtimes contain exactly their OS helpers, with no Linux executables on Mac or Windows", () => {
  for (const platform of releaseTargets) {
    const files = runtimeFilesFor(platform)
    expect(files).toContain(executable(platform))
    expect(files).toContain("corleth-sandbox-mutation-worker.js")
    expect(files.includes("bwrap")).toBe(platform.startsWith("linux-"))
    expect(files.includes("corleth-sandbox-seccomp")).toBe(platform.startsWith("linux-"))
    expect(files.includes("corleth-launcher.exe")).toBe(platform.startsWith("windows-"))
    expect(new Set(files).size).toBe(files.length)
    expect(files.every((file) => !file.includes("..") && !path.isAbsolute(file))).toBe(true)
  }
})

test("Windows pointer contains only the version directory, never a shell command or user path", () => {
  const file = path.join("/a path with spaces/user's folder", "0.1.0-alpha.17-abc123456789", "corleth.exe")
  expect(launchContent(file, "windows-arm64")).toBe("0.1.0-alpha.17-abc123456789\n")
  expect(launchContent("/tmp/corleth", "darwin-arm64")).toContain("exec '/tmp/corleth'")
})

test("portable kernel lock excludes concurrent updates and is reusable after release", async () => {
  const root = "corleth-synthetic-lock-" + randomUUID()
  const first = await updateLock(root)
  expect(first?.alive()).toBe(true)
  try { expect(await updateLock(root)).toBeUndefined() }
  finally { await first?.release() }
  const next = await updateLock(root)
  try { expect(next?.alive()).toBe(true) }
  finally { await next?.release() }
})

test("device sign-in uses native browser launchers or a copyable link on remote terminals", () => {
  expect(browserCommand("darwin", {})).toEqual(["open"])
  expect(browserCommand("win32", {})).toEqual(["rundll32.exe", "url.dll,FileProtocolHandler"])
  for (const os of ["linux", "darwin", "win32"] as const) expect(browserCommand(os, { SSH_CONNECTION: "synthetic" })).toBeUndefined()
})
