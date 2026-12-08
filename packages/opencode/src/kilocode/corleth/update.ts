import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import semver from "semver"
import { InstallationBuildKind, InstallationVersion } from "@opencode-ai/core/installation/version"
import { brandConfig } from "./index"
import { fetchReleaseManifest, releasePlatform, type ReleaseManifest } from "./release"
import { commandFile, executable, runtimeFilesFor } from "./platform"
import { updateLock } from "./update-lock"
import { windowsPrivate } from "./windows-install"

export const runtimeFiles = runtimeFilesFor("linux-arm64")
const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const optional = (err: unknown) => {
  if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined
  throw err
}
export const launcher = (file: string) => `#!/usr/bin/env bash\nexec '${file.replaceAll("'", "'\\''")}' "$@"\n`
export const launchContent = (file: string, platform: string) => platform.startsWith("windows-")
  ? path.basename(path.dirname(file)) + "\n" : launcher(file)

const advice = {
  type: "An installation path is a symlink or has an unexpected file type. Reinstall using the website installer.",
  owner: "Installation ownership does not match the current user. Run Corleth as the installing user, or reinstall without sudo in your own directory.",
  writable: "An installation path is group- or world-writable. Remove group/other write permissions from the installation paths and retry.",
}

class InstallError extends Error {
  constructor(readonly reason: keyof typeof advice) {
    super("Installation is not privately managed")
  }
}

export function updateWarning(err: unknown) {
  const detail = err instanceof InstallError ? `\n${advice[err.reason]}` : ""
  return `Corleth update unavailable; continuing with the installed version.${detail}\n`
}

async function owned(file: string, directory: boolean) {
  const info = await fs.lstat(file)
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile())) throw new InstallError("type")
  if (process.platform === "win32") return
  if (info.uid !== process.getuid!()) throw new InstallError("owner")
  if (info.mode & 0o022) throw new InstallError("writable")
}

async function layout(exec: string, version: string, origin: string, platform: string) {
  const dir = path.dirname(exec)
  const root = path.resolve(dir, "../../..")
  if (
    root === path.parse(root).root ||
    path.basename(exec) !== executable(platform) ||
    path.basename(path.dirname(dir)) !== "corleth" ||
    path.basename(path.resolve(dir, "../..")) !== "lib"
  )
    throw new Error("Reinstall Corleth with the website installer to enable automatic updates")
  for (const name of [root, path.join(root, "bin"), path.join(root, "lib"), path.dirname(dir), dir])
    await owned(name, true)
  const command = path.join(root, "bin", commandFile(platform))
  for (const file of [exec, command, path.join(dir, "CORLETH-RELEASE.json")]) await owned(file, false)
  const previous = JSON.parse(await fs.readFile(path.join(dir, "CORLETH-RELEASE.json"), "utf8"))
  const content = await fs.readFile(command, "utf8")
  if (process.platform === "win32") {
    await windowsPrivate([root, path.join(root, "bin"), path.join(root, "lib"), path.dirname(dir), dir,
      command, path.join(root, "bin/corleth.exe"), path.join(dir, "CORLETH-RELEASE.json"),
      ...runtimeFilesFor(platform).map((file) => path.join(dir, file))])
    if (previous.launcher_binary_sha256 !== createHash("sha256").update(await fs.readFile(path.join(root, "bin/corleth.exe"))).digest("hex"))
      throw new Error("Corleth launcher binary was modified")
  }
  if (
    previous.version !== version ||
    previous.service_url !== origin ||
    previous.platform !== platform ||
    !/^[a-f0-9]{64}$/.test(previous.sha256) ||
    path.basename(dir) !== `${version}-${previous.sha256.slice(0, 12)}` ||
    previous.launcher_sha256 !== digest(content)
  )
    throw new Error("Installation metadata does not match its launcher")
  await fs.access(path.dirname(command), constants.W_OK)
  await fs.access(path.dirname(dir), constants.W_OK)
  return { root, dir, command, content, launcherHash: previous.launcher_binary_sha256 as string | undefined }
}

async function download(release: ReleaseManifest, file: string) {
  const response = await fetch(release.url, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(120000),
  })
  if (!response.ok || !response.body) throw new Error("Corleth download failed")
  const output = await fs.open(file, "wx", 0o600)
  const hash = createHash("sha256")
  let size = 0
  try {
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > 256 * 1024 * 1024) throw new Error("Corleth download is too large")
      hash.update(chunk)
      await output.writeFile(chunk)
    }
  } finally {
    await output.close()
  }
  if (hash.digest("hex") !== release.sha256) throw new Error("Corleth download checksum failed")
}

async function unpack(archive: string, root: string, platform: string) {
  const tar = Bun.which("tar")
  if (!tar) throw new Error("The tar utility is required to update Corleth")
  for (const file of runtimeFilesFor(platform)) {
    const target = path.join(root, file)
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 })
    const output = await fs.open(target, "wx", 0o600)
    const proc = Bun.spawn([tar, "-xzOf", archive, "--", file], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    })
    const timer = setTimeout(() => proc.kill(), 30000)
    let size = 0
    try {
      for await (const chunk of proc.stdout) {
        size += chunk.byteLength
        if (size > (file === executable(platform) ? 256 : 16) * 1024 * 1024) throw new Error("Corleth runtime file is too large")
        await output.writeFile(chunk)
      }
      if ((await proc.exited) || !size) throw new Error("Corleth archive is incomplete")
    } finally {
      clearTimeout(timer)
      proc.kill()
      await proc.exited
      await output.close()
    }
    await fs.chmod(target, [executable(platform), "corleth-launcher.exe", "bwrap", "corleth-sandbox-seccomp"].includes(file) ? 0o755 : 0o644)
  }
  if ((await fs.readFile(path.join(root, "CORLETH-RUNTIME.txt"), "utf8")).trim() !== "1")
    throw new Error("Unsupported Corleth runtime")
}

async function verify(dir: string, release: ReleaseManifest) {
  for (const file of runtimeFilesFor(release.platform)) {
    await owned(path.join(dir, file), false)
    if (!(await fs.stat(path.join(dir, file))).size) throw new Error("Incomplete Corleth runtime")
  }
  const proc = Bun.spawn([path.join(dir, executable(release.platform)), "--version"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  })
  const timer = setTimeout(() => proc.kill(), 10000)
  try {
    let text = ""
    for await (const chunk of proc.stdout) {
      text += new TextDecoder().decode(chunk)
      if (text.length > 4096) throw new Error("Invalid Corleth version response")
    }
    if ((await proc.exited) || text.trim() !== release.version) throw new Error("Corleth release version check failed")
  } finally {
    clearTimeout(timer)
    proc.kill()
    await proc.exited
  }
}

export async function update(input: {
  exec: string
  version: string
  origin: string
  platform?: string
  notify?: (message: string) => void
}) {
  const platform = input.platform ?? releasePlatform()
  const release = await fetchReleaseManifest({ origin: input.origin, platform })
  if (!semver.valid(input.version) || !semver.gt(release.version, input.version)) return undefined
  const installed = await layout(input.exec, input.version, input.origin, platform)
  const root = path.dirname(installed.dir)
  const held = await updateLock(root)
  if (!held) return undefined
  let stage: string | undefined
  const pending = path.join(installed.root, "bin", `.corleth-update-${randomUUID()}`)
  try {
    stage = await fs.mkdtemp(path.join(root, ".update-"))
    if ((await fs.readFile(installed.command, "utf8")) !== installed.content) return undefined
    input.notify?.(`Updating Corleth to ${release.version}...`)
    const target = path.join(root, `${release.version}-${release.sha256.slice(0, 12)}`)
    const content = launchContent(path.join(target, executable(platform)), platform)
    const existing = await fs.lstat(target).catch(optional)
    if (existing) {
      await owned(target, true)
      await owned(path.join(target, "CORLETH-RELEASE.json"), false)
      const metadata = JSON.parse(await fs.readFile(path.join(target, "CORLETH-RELEASE.json"), "utf8"))
      if (
        metadata.sha256 !== release.sha256 ||
        metadata.service_url !== input.origin ||
        metadata.platform !== platform ||
        metadata.version !== release.version ||
        metadata.launcher_binary_sha256 !== installed.launcherHash ||
        metadata.launcher_sha256 !== digest(content)
      )
        throw new Error("Conflicting Corleth runtime")
      await verify(target, release)
    } else {
      const archive = path.join(stage, "archive.tar.gz")
      await download(release, archive)
      const dir = path.join(stage, "runtime")
      await unpack(archive, dir, platform)
      await verify(dir, release)
      await fs.writeFile(
        path.join(dir, "CORLETH-RELEASE.json"),
        JSON.stringify({ ...release, launcher_sha256: digest(content), launcher_binary_sha256: installed.launcherHash }) + "\n",
        { mode: 0o644 },
      )
      await fs.rename(dir, target)
    }
    await fs.writeFile(pending, content, { flag: "wx", mode: 0o755 })
    await owned(installed.command, false)
    if (!held.alive() || (await fs.readFile(installed.command, "utf8")) !== installed.content)
      throw new Error("Corleth launcher changed during the update")
    await fs.rename(pending, installed.command)
    return path.join(target, executable(platform))
  } finally {
    try {
      await fs.unlink(pending).catch(optional)
      if (stage) await fs.rm(stage, { recursive: true, force: true })
    } finally {
      await held.release()
    }
  }
}

export async function startup() {
  const handoff = process.env.CORLETH_UPDATE_HANDOFF
  delete process.env.CORLETH_UPDATE_HANDOFF
  if (handoff === process.execPath || InstallationBuildKind !== "release" || process.env.BUN_BE_BUN === "1")
    return false
  const args = process.argv.slice(2)
  if (
    args.some((arg) => ["--version", "-v", "--help", "-h"].includes(arg)) ||
    args[0] === "completion" ||
    args[0]?.startsWith("__")
  )
    return false
  try {
    const next = await update({
      exec: process.execPath,
      version: InstallationVersion,
      origin: new URL(brandConfig().dashboardUrl).origin,
      notify: (message) => process.stderr.write(message + "\n"),
    })
    if (!next) return false
    process.stderr.write("Corleth updated. Continuing with the new version.\n")
    const env = Object.fromEntries(
      Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined),
    )
    if (process.platform === "win32") {
      const child = Bun.spawn([next, ...args], { env: { ...env, CORLETH_UPDATE_HANDOFF: next },
        stdin: "inherit", stdout: "inherit", stderr: "inherit", windowsHide: true })
      process.exit(await child.exited)
    }
    process.execve!(next, [next, ...args], { ...env, CORLETH_UPDATE_HANDOFF: next })
    return true
  } catch (err) {
    process.stderr.write(updateWarning(err))
    return false
  }
}
