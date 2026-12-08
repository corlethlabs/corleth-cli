import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fetchReleaseManifest } from "../../../src/kilocode/corleth/release"
import { launcher, launchContent, runtimeFiles, update, updateWarning } from "../../../src/kilocode/corleth/update"
import { runtimeFilesFor, executable, commandFile } from "../../../src/kilocode/corleth/platform"

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex")
const platform = process.arch === "arm64" ? "linux-arm64" : "linux-x64-baseline"

async function run(args: string[], input?: string, cwd?: string) {
  const proc = Bun.spawn(args, { stdin: input === undefined ? "ignore" : "pipe", stdout: "pipe", stderr: "pipe", cwd })
  if (input !== undefined && typeof proc.stdin !== "number") {
    await proc.stdin!.write(input)
    proc.stdin!.end()
  }
  const timer = setTimeout(() => proc.kill(), 60000)
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (code) throw new Error(stderr || `Fixture process failed: ${code}`)
    return stdout
  } finally {
    clearTimeout(timer)
  }
}

async function fixture(target = platform, location = os.tmpdir()) {
  await fs.mkdir(location, { recursive: true })
  const root = await fs.mkdtemp(path.join(location, "corleth-update-test-"))
  const prefix = path.join(root, "install space's")
  const version = "0.1.0-alpha.9"
  const dir = path.join(prefix, "lib/corleth", version + "-" + "a".repeat(12))
  const exec = path.join(dir, executable(target))
  const command = path.join(prefix, "bin", commandFile(target))
  const requests: { pathname: string; authorization: string | null; cookie: string | null }[] = []
  let archive = new Uint8Array()
  let manifest: unknown
  let intercept: ((request: Request) => Response | Promise<Response> | undefined) | undefined
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      requests.push({
        pathname: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        cookie: request.headers.get("cookie"),
      })
      const response = await intercept?.(request)
      if (response) return response
      if (new URL(request.url).pathname.endsWith("/downloads.json")) return Response.json(manifest)
      return new Response(archive, { headers: { "content-type": "application/gzip" } })
    },
  })
  cleanups.push(async () => {
    await server.stop(true)
    await fs.rm(root, { recursive: true, force: true })
  })
  const origin = server.url.origin
  const release = {
    name: "Corleth",
    version: "0.1.0-alpha.10",
    platform: target,
    service_url: origin,
    url: "/dashboard/releases/corleth.tar.gz",
    sha256: "b".repeat(64),
  }
  const script = (version: string) => `#!/bin/sh\nprintf '%s\\n' '${version}'\n`
  await fs.mkdir(path.dirname(command), { recursive: true, mode: 0o755 })
  await fs.mkdir(dir, { recursive: true, mode: 0o755 })
  await fs.writeFile(exec, script(version), { mode: 0o755 })
  await fs.writeFile(command, launchContent(exec, target), { mode: 0o755 })
  await fs.writeFile(
    path.join(dir, "CORLETH-RELEASE.json"),
    JSON.stringify({
      version,
      sha256: "a".repeat(64),
      platform: target,
      service_url: origin,
      launcher_sha256: hash(launchContent(exec, target)),
    }),
    { mode: 0o644 },
  )
  const auth = path.join(prefix, "share/corleth/corleth-auth.json")
  await fs.mkdir(path.dirname(auth), { recursive: true })
  await fs.writeFile(auth, "synthetic device grant stays unchanged", { mode: 0o600 })
  const stage = path.join(root, "stage")
  await fs.mkdir(stage)
  for (const file of runtimeFilesFor(target)) {
    await fs.mkdir(path.dirname(path.join(stage, file)), { recursive: true })
    await fs.writeFile(
      path.join(stage, file),
      file === executable(target)
        ? script(release.version)
        : file === "CORLETH-RUNTIME.txt"
          ? "1\n"
          : "synthetic runtime\n",
    )
  }
  const pack = async (files = runtimeFilesFor(target)) => {
    const file = path.join(root, "archive.tar.gz")
    await run(["tar", "-czf", file, "-C", stage, ...files])
    archive = new Uint8Array(await fs.readFile(file))
    release.sha256 = hash(archive)
    manifest = [release]
  }
  await pack()
  const options = { exec, version, origin, platform: target }
  return {
    root,
    prefix,
    dir,
    exec,
    command,
    auth,
    options,
    requests,
    release,
    origin,
    stage,
    pack,
    publish: (value: unknown) => {
      manifest = value
    },
    intercept: (value: typeof intercept) => {
      intercept = value
    },
  }
}

test("installs a verified runtime atomically, preserves sign-in, and handles alpha.9 to alpha.10 numerically", async () => {
  const f = await fixture()
  const next = await update(f.options)
  expect(next).toBe(
    path.join(f.prefix, "lib/corleth", f.release.version + "-" + f.release.sha256.slice(0, 12), "corleth"),
  )
  expect(await run([f.command, "--version"])).toBe(f.release.version + "\n")
  expect(await run([f.exec, "--version"])).toBe(f.options.version + "\n")
  expect(await fs.readFile(f.auth, "utf8")).toBe("synthetic device grant stays unchanged")
  expect((await fs.stat(f.auth)).mode & 0o777).toBe(0o600)
  for (const file of runtimeFiles) expect((await fs.stat(path.join(path.dirname(next!), file))).size).toBeGreaterThan(0)
  expect(await fs.readFile(f.command, "utf8")).toBe(launcher(next!))
  expect(await update({ ...f.options, exec: next!, version: f.release.version })).toBeUndefined()
  expect(f.requests.filter((r) => !r.pathname.endsWith("downloads.json"))).toHaveLength(1)
  expect(f.requests.every((r) => !r.authorization && !r.cookie)).toBe(true)
  expect((await fs.readdir(path.dirname(f.dir))).filter((name) => name.startsWith(".update-"))).toEqual([])
})

test.each(["darwin-arm64", "darwin-x64-baseline", "windows-arm64", "windows-x64-baseline"])(
  "%s layout uses only its own runtime files and commits the correct launcher or pointer",
  async (platform) => {
    const f = await fixture(platform)
    const next = await update(f.options)
    expect(next).toBeDefined()
    expect(await fs.readFile(f.command, "utf8")).toBe(launchContent(next!, platform))
    expect(await fs.readFile(f.auth, "utf8")).toBe("synthetic device grant stays unchanged")
    for (const file of runtimeFilesFor(platform))
      expect((await fs.stat(path.join(path.dirname(next!), file))).size).toBeGreaterThan(0)
    expect(await fs.exists(path.join(path.dirname(next!), "bwrap"))).toBe(false)
    expect(await update({ ...f.options, exec: next!, version: f.release.version })).toBeUndefined()
  },
)

test("equal releases and downgrades only check the manifest and never rewrite the launcher", async () => {
  const f = await fixture()
  for (const version of [f.options.version, "0.1.0-alpha.8"]) {
    f.publish([{ ...f.release, version }])
    expect(await update(f.options)).toBeUndefined()
  }
  expect(await fs.readFile(f.command, "utf8")).toBe(launcher(f.exec))
  expect(f.requests).toHaveLength(2)
  expect(f.requests.every((r) => r.pathname.endsWith("downloads.json"))).toBe(true)
})

test("explains writable parent permissions and updates after a narrow permission repair", async () => {
  const f = await fixture()
  await fs.chmod(f.prefix, 0o700)
  const lib = path.join(f.prefix, "lib")
  await fs.chmod(lib, 0o775)
  const err = await update(f.options).catch((err: unknown) => err)
  expect(err).toBeInstanceOf(Error)
  expect(updateWarning(err)).toContain("group- or world-writable")
  expect(updateWarning(err)).toContain("Remove group/other write permissions")
  expect(f.requests).toHaveLength(1)
  expect(await fs.readFile(f.command, "utf8")).toBe(launcher(f.exec))
  await fs.chmod(lib, (await fs.stat(lib)).mode & 0o777 & ~0o022)
  expect(await update(f.options)).toBeDefined()
  expect((await fs.stat(f.prefix)).mode & 0o777).toBe(0o700)
  expect(await fs.readFile(f.auth, "utf8")).toBe("synthetic device grant stays unchanged")
})

test("update warnings do not print uncontrolled errors or credentials", () => {
  const warning = "Corleth update unavailable; continuing with the installed version.\n"
  expect(updateWarning(new Error("https://example.invalid/?token=private"))).toBe(warning)
  expect(updateWarning({ reason: "owner", message: "private" })).toBe(warning)
  expect(updateWarning(undefined)).toBe(warning)
})

test.each(["checksum", "incomplete", "version", "download", "redirect"])(
  "a failed %s update preserves the working installation and releases the lock",
  async (failure) => {
    const f = await fixture()
    if (failure === "checksum") f.publish([{ ...f.release, sha256: "0".repeat(64) }])
    if (failure === "incomplete") await f.pack(runtimeFiles.filter((file) => file !== "corleth-sandbox-seccomp"))
    if (failure === "version") {
      await fs.writeFile(path.join(f.stage, "corleth"), "#!/bin/sh\nprintf 'wrong-version\\n'\n")
      await f.pack()
    }
    if (failure === "download" || failure === "redirect")
      f.intercept((request) => {
        if (new URL(request.url).pathname.endsWith("downloads.json")) return undefined
        return failure === "redirect"
          ? Response.redirect(f.origin + "/forbidden")
          : new Response("unavailable", { status: 503 })
      })
    await expect(update(f.options)).rejects.toThrow()
    expect(await fs.readFile(f.command, "utf8")).toBe(launcher(f.exec))
    expect(await fs.readFile(f.auth, "utf8")).toBe("synthetic device grant stays unchanged")
    expect((await fs.readdir(path.dirname(f.dir))).filter((name) => name.startsWith(".update-"))).toEqual([])
    expect(f.requests.some((r) => r.pathname === "/forbidden")).toBe(false)
    f.intercept(undefined)
    await fs.writeFile(path.join(f.stage, "corleth"), `#!/bin/sh\nprintf '${f.release.version}\\n'\n`)
    await f.pack()
    expect(await update(f.options)).toBeDefined()
  },
)

test("concurrent startups use one download without corrupting the installed launcher", async () => {
  const f = await fixture()
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  f.intercept(async (request) => {
    if (new URL(request.url).pathname.endsWith("downloads.json")) return undefined
    ready.resolve()
    await release.promise
    return undefined
  })
  const first = update(f.options)
  try {
    await ready.promise
    expect(await update(f.options)).toBeUndefined()
  } finally {
    release.resolve()
  }
  expect(await first).toBeDefined()
  expect(f.requests.filter((r) => !r.pathname.endsWith("downloads.json"))).toHaveLength(1)
})

test("refuses symlinked, shared-writable, or edited launchers without touching their targets", async () => {
  for (const mode of ["symlink", "writable", "edited"]) {
    const f = await fixture()
    if (mode === "symlink") {
      await fs.unlink(f.command)
      await fs.symlink(f.auth, f.command)
    }
    if (mode === "writable") await fs.chmod(f.command, 0o777)
    if (mode === "edited") await fs.writeFile(f.command, "#!/bin/sh\nexit 0\n")
    await expect(update(f.options)).rejects.toThrow()
    expect(await fs.readFile(f.auth, "utf8")).toBe("synthetic device grant stays unchanged")
    expect(f.requests).toHaveLength(1)
  }
})

test("rejects foreign providers, origins, ambiguous platforms, bad versions, and unsafe artifact paths", async () => {
  const f = await fixture()
  for (const changes of [
    { name: "Kilo" },
    { service_url: "https://elsewhere.example.org" },
    { platform: "other-platform" },
    { url: "https://elsewhere.example.org/release.tar.gz" },
    { url: "/other.tar.gz" },
    { url: "/dashboard/releases/../escape.tar.gz" },
    { url: "/dashboard/releases/a.tar.gz?token=private" },
    { url: "/dashboard/releases/a.tar.gz#fragment" },
    { version: "not-a-version" },
    { version: "1.2.3;echo" },
    { sha256: "bad" },
  ]) {
    f.publish([{ ...f.release, ...changes }])
    await expect(fetchReleaseManifest({ origin: f.origin, platform })).rejects.toThrow()
  }
  f.publish([f.release, f.release])
  await expect(fetchReleaseManifest({ origin: f.origin, platform })).rejects.toThrow()
  expect(f.requests.every((r) => r.pathname.endsWith("downloads.json") && !r.authorization && !r.cookie)).toBe(true)
})

test("manifest redirects, oversize responses, and service outages fail without modifying the installation", async () => {
  const f = await fixture()
  for (const response of [
    Response.redirect(f.origin + "/forbidden"),
    new Response(" ".repeat(65537)),
    new Response("offline", { status: 503 }),
  ]) {
    f.intercept(() => response.clone())
    await expect(update(f.options)).rejects.toThrow()
    expect(await fs.readFile(f.command, "utf8")).toBe(launcher(f.exec))
  }
  expect(f.requests.some((r) => r.pathname === "/forbidden")).toBe(false)
})

test("compiled startup replaces itself once and preserves arguments, stdin, cwd, and device state", async () => {
  const f = await fixture(platform, path.resolve(import.meta.dir, "../../../dist"))
  const source = path.join(f.root, "entry.ts")
  await fs.writeFile(
    source,
    `import { startup } from ${JSON.stringify(path.resolve(import.meta.dir, "../../../src/kilocode/corleth/update.ts"))}
    if (process.argv.includes("--version")) console.log(FIXTURE_VERSION)
    else { if (await startup()) process.exit(); console.log(JSON.stringify({ version: FIXTURE_VERSION,
      pid: process.pid, args: process.argv.slice(2), cwd: process.cwd(), handoff: process.env.CORLETH_UPDATE_HANDOFF ?? null, stdin: await Bun.stdin.text() })) }`,
  )
  for (const [version, outfile] of [
    [f.options.version, f.exec],
    [f.release.version, path.join(f.stage, "corleth")],
  ]) {
    const options = {
      entrypoints: [source],
      target: "bun",
      compile: {
        outfile,
        autoloadBunfig: false,
        autoloadDotenv: false,
        autoloadTsconfig: false,
        autoloadPackageJson: false,
      },
      tsconfig: path.resolve(import.meta.dir, "../../../tsconfig.json"),
      minify: true,
      define: {
        FIXTURE_VERSION: JSON.stringify(version),
        KILO_VERSION: JSON.stringify(version),
        KILO_BUILD_KIND: '"release"',
        CORLETH_CODE_BUILD: "true",
        CORLETH_BUNDLED_SERVICE_URL: JSON.stringify(f.origin),
      },
    }
    const builder = path.join(f.root, "build.ts")
    await fs.writeFile(
      builder,
      `const result = await Bun.build(${JSON.stringify(options)}); if (!result.success) throw new AggregateError(result.logs, "Fixture compilation failed")`,
    )
    await run([process.execPath, builder])
  }
  await f.pack()
  await fs.chmod(path.join(f.prefix, "lib"), 0o775)
  const denied = Bun.spawn([f.command, "status"], { stdin: "ignore", stdout: "pipe", stderr: "pipe", cwd: f.root })
  const [output, warning, status] = await Promise.all([
    new Response(denied.stdout).text(),
    new Response(denied.stderr).text(),
    denied.exited,
  ])
  expect(status).toBe(0)
  expect(JSON.parse(output).version).toBe(f.options.version)
  expect(warning).toContain("Remove group/other write permissions")
  expect(f.requests).toHaveLength(1)
  expect(await fs.readFile(f.command, "utf8")).toBe(launcher(f.exec))
  await fs.chmod(path.join(f.prefix, "lib"), 0o755)
  f.requests.length = 0
  const args = ["run", "prompt with spaces", "--", "literal argument"]
  const proc = Bun.spawn([f.command, ...args], { stdin: "pipe", stdout: "pipe", stderr: "pipe", cwd: f.root })
  await proc.stdin.write("input survives restart\n")
  proc.stdin.end()
  const timer = setTimeout(() => proc.kill(), 60000)
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  clearTimeout(timer)
  expect(code, stderr).toBe(0)
  const result = JSON.parse(stdout)
  expect(result, stderr + "\n" + JSON.stringify(f.requests)).toEqual({
    version: f.release.version,
    pid: proc.pid,
    args,
    cwd: f.root,
    handoff: null,
    stdin: "input survives restart\n",
  })
  expect(f.requests.filter((r) => r.pathname.endsWith("downloads.json"))).toHaveLength(1)
  expect(await fs.readFile(f.auth, "utf8")).toBe("synthetic device grant stays unchanged")
  const before = f.requests.length
  expect((await run([f.command, "--version"])).trim()).toBe(f.release.version)
  expect(f.requests).toHaveLength(before)
  f.intercept(() => new Response("offline", { status: 503 }))
  expect(JSON.parse(await run([f.command, "status"], "", f.root)).version).toBe(f.release.version)
}, 120000)
