import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { createHash } from "node:crypto"

const root = path.resolve(import.meta.dirname, "../..")
const lock = await fs.readFile(path.resolve(root, "../../bun.lock"), "utf8")
for (const name of ["@opentui/core", "@ff-labs/fff-bun", "@parcel/watcher"]) {
  const manifest = await fs.realpath(path.join(root, "node_modules", name, "package.json"))
  const pkg = JSON.parse(await fs.readFile(manifest, "utf8"))
  const modules = path.resolve(path.dirname(manifest), "../..")
  for (const [dependency, version] of Object.entries(pkg.optionalDependencies) as [string, string][]) {
    if (!/(?:darwin|win32)-(?:arm64|x64)$/.test(dependency)) continue
    const target = path.join(modules, dependency)
    const present = await fs.stat(path.join(target, "package.json")).catch((error) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (present) continue
    const entry = lock.split("\n").find((line) => line.trim().startsWith(JSON.stringify(dependency) + ": ["))
    const integrity = entry?.match(/"(sha512-[A-Za-z0-9+/=]+)"\],?$/)?.[1]
    if (!integrity || !entry?.includes(JSON.stringify(dependency + "@" + version))) throw new Error(`Unpinned native package: ${dependency}`)
    const metadata = await fetch(`https://registry.npmjs.org/${encodeURIComponent(dependency)}/${version}`, { signal: AbortSignal.timeout(30000), redirect: "error" })
    if (!metadata.ok) throw new Error(`Native package unavailable: ${dependency}`)
    const info = await metadata.json()
    const url = new URL(info.dist.tarball)
    if (info.dist.integrity !== integrity || url.origin !== "https://registry.npmjs.org") throw new Error("Native package metadata disagrees with lockfile")
    const response = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: "error" })
    if (!response.ok) throw new Error(`Native download unavailable: ${dependency}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length > 64 * 1024 * 1024 || "sha512-" + createHash("sha512").update(bytes).digest("base64") !== integrity) throw new Error("Native package checksum mismatch")
    const stage = await fs.mkdtemp(path.join(os.tmpdir(), "corleth-native-"))
    try {
      const archive = path.join(stage, "package.tgz")
      await fs.writeFile(archive, bytes)
      const listing = Bun.spawn(["tar", "-tzf", archive], { stdout: "pipe", stderr: "inherit" })
      const files = (await new Response(listing.stdout).text()).trim().split("\n")
      if (await listing.exited || files.some((file) => !file.startsWith("package/") || file.split("/").includes(".."))) throw new Error("Unsafe native package archive")
      await fs.mkdir(target, { recursive: true })
      const unpack = Bun.spawn(["tar", "-xzf", archive, "--strip-components=1", "--no-same-owner", "-C", target], { stdout: "inherit", stderr: "inherit" })
      if (await unpack.exited) throw new Error("Native package extraction failed")
      console.log(`Staged locked ${dependency}@${version}`)
    } finally {
      await fs.rm(stage, { recursive: true, force: true })
    }
  }
}
