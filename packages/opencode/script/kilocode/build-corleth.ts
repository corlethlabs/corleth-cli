#!/usr/bin/env bun
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"
import { serviceEndpoints, PROTOTYPE_SERVICE_URL } from "../../src/kilocode/corleth/service"
import { stageBubblewrap } from "./bubblewrap"
import { KiloSandboxWorker } from "./kilo-sandbox-worker"
import { KiloSandboxNetwork } from "./kilo-sandbox-network"
import { LanceDBRuntime } from "../../src/kilocode/lancedb"
import { corlethTelemetry } from "./corleth-telemetry"
import { executable, releaseTargets, releasePlatform } from "../../src/kilocode/corleth/platform"
import { directory } from "./corleth-output"

const root = path.resolve(import.meta.dirname, "../..")
process.chdir(root)
const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const service = serviceEndpoints(option("service-url") ?? PROTOTYPE_SERVICE_URL)
const version = option("version") ?? "0.0.0-dev"
const target = releaseTargets.find((value) => value === (option("target") ?? releasePlatform()))
if (!target) throw new Error(`Unsupported Corleth target: ${option("target")}`)
const arch = target.includes("arm64") ? "arm64" : "x64"
const system = target.startsWith("windows-") ? "win32" : target.split("-")[0]
const name = `corleth-${target}`
const out = path.join(directory(root, option("dist"), !service.prototype), name)
const workspace = path.resolve(root, "../..")
const machineDetails = (process.env.CORLETH_BUILD_PRIVATE_TERMS ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter((value) => value.length >= 3)
const home = os.homedir()
const user = os.userInfo().username
if (
  !service.prototype &&
  (workspace.startsWith(home + path.sep) ||
    workspace.split(path.sep).includes(user) ||
    machineDetails.some((value) => workspace.includes(value)))
)
  throw new Error(`Build releases from a neutral copy of the CLI workspace (for example /tmp/corleth-build/cli), not ${workspace}`)
const bin = path.join(out, "bin")
await fs.mkdir(bin, { recursive: true })
await fs.writeFile(path.join(bin, "CORLETH-RUNTIME.txt"), "1\n")
console.log(`Building Corleth ${version} (${target}), bundled service ${service.origin}`)

const bwrap = system === "linux" ? await stageBubblewrap(arch, bin) : undefined
const mutation = await KiloSandboxWorker.bundle()
const network = system === "linux" ? await KiloSandboxNetwork.bundle() : undefined
const mutationName = "corleth-sandbox-mutation-worker.js"
const networkNames = { relay: "corleth-sandbox-network-relay.js", seccomp: "corleth-sandbox-seccomp" }
const parser = "opentui-tree-sitter-worker.js"
const worker = "./src/cli/tui/worker.ts"
const tree = await Bun.file(fileURLToPath(import.meta.resolve("@opentui/core/parser.worker"))).text()
const result = await Bun.build({
  conditions: ["bun", "node"],
  tsconfig: "./tsconfig.json",
  plugins: [corlethTelemetry, createSolidTransformPlugin()],
  sourcemap: "none",
  external: ["node-gyp", ...LanceDBRuntime.external],
  format: "esm",
  minify: true,
  splitting: false,
  compile: {
    autoloadBunfig: false,
    autoloadDotenv: false,
    autoloadTsconfig: true,
    autoloadPackageJson: true,
    target: `bun-${target}`,
    outfile: path.join(bin, executable(target)),
    execArgv: [`--user-agent=corleth/${version}`, "--use-system-ca", "--"],
  },
  files: { [parser]: tree },
  entrypoints: ["./src/index.ts", worker, parser],
  define: {
    CORLETH_CODE_BUILD: "true",
    CORLETH_SPARK_ONLY_RELEASE: process.argv.includes('--spark-only-release') ? "true" : "false",
    CORLETH_BUNDLED_SERVICE_URL: JSON.stringify(service.origin),
    FFF_LIBC: JSON.stringify("gnu"),
    KILO_VERSION: JSON.stringify(version),
    KILO_MODELS_DEV: "{}",
    KILO_CHANNEL: JSON.stringify("corleth"),
    KILO_LIBC: system === "linux" ? JSON.stringify("glibc") : "undefined",
    KILO_BUILD_KIND: JSON.stringify("release"),
    KILO_WORKER_PATH: JSON.stringify(worker),
    OTUI_TREE_SITTER_WORKER_PATH: JSON.stringify((system === "win32" ? "B:/~BUN/root/" : "/$bunfs/root/") + parser),
    KILO_BWRAP_SHA256: bwrap ? JSON.stringify(bwrap) : "undefined",
    KILO_SANDBOX_MUTATION_WORKER_PATH: JSON.stringify(mutationName),
    KILO_SANDBOX_NETWORK_RELAY_PATH: system === "linux" ? JSON.stringify(networkNames.relay) : "undefined",
    KILO_SANDBOX_SECCOMP_PATH: system === "linux" ? JSON.stringify(networkNames.seccomp) : "undefined",
    ...(system === "linux" ? { "process.env.OPENTUI_LIBC": JSON.stringify("glibc") } : {}),
  },
})
if (!result.success) throw new AggregateError(result.logs, "Corleth compilation failed")
if (!service.prototype) {
  const binary = await fs.readFile(path.join(bin, executable(target)))
  const found = [...(/^\/(home|Users)\/[^/]+$/.test(home) ? [home + "/"] : []), ...machineDetails].filter((value) => binary.includes(value))
  if (found.length) throw new Error(`Release binary contains build-machine details: ${found.join(", ")}`)
}
await KiloSandboxWorker.copy(mutation, bin, mutationName)
if (network) await KiloSandboxNetwork.copy(network, bin, arch, networkNames)
if (system === "win32") {
  const compile = Bun.spawn(
    [
      process.env.ZIG ?? "zig",
      "cc",
      "-target",
      arch === "arm64" ? "aarch64-windows-gnu" : "x86_64-windows-gnu",
      "-Os",
      "-s",
      "-municode",
      "-Werror",
      "-Wall",
      "script/kilocode/corleth-launcher.c",
      "-o",
      path.join(bin, "corleth-launcher.exe"),
    ],
    { stdout: "inherit", stderr: "inherit", windowsHide: true },
  )
  if (await compile.exited) throw new Error("Windows launcher compilation failed")
}
for (const file of [KiloSandboxWorker.filename, KiloSandboxNetwork.relay, KiloSandboxNetwork.seccomp])
  await fs.rm(path.join(bin, file), { force: true })
await fs.copyFile(path.resolve(root, "../../LICENSE"), path.join(bin, "THIRD-PARTY-LICENSE.txt"))
await fs.writeFile(
  path.join(out, "package.json"),
  JSON.stringify(
    {
      name,
      version,
      corleth: {
        serviceUrl: service.origin,
      },
    },
    null,
    2,
  ) + "\n",
)
if (system === process.platform && arch === process.arch) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "corleth-build-smoke-"))
  const check = Bun.spawn([path.join(bin, executable(target)), "--version"], {
    env: {
      ...process.env,
      XDG_DATA_HOME: temp + "/data",
      XDG_CONFIG_HOME: temp + "/config",
      XDG_CACHE_HOME: temp + "/cache",
      XDG_STATE_HOME: temp + "/state",
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(check.stdout).text(),
    new Response(check.stderr).text(),
    check.exited,
  ])
  if (code !== 0 || stdout.trim() !== version) throw new Error(`Version smoke failed: ${stderr || stdout}`)
  await KiloSandboxWorker.smoke(path.join(bin, executable(target)), mutationName)
  await fs.rm(temp, { recursive: true, force: true })
}
console.log(`Built ${path.join(bin, executable(target))}`)
