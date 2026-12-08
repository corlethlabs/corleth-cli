#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { serviceEndpoints } from "../../src/kilocode/corleth/service"
import { releaseTargets, runtimeFilesFor } from "../../src/kilocode/corleth/platform"
import { directory } from "./corleth-output"

const root = path.resolve(import.meta.dirname, "../..")
const override = process.argv.find((arg) => arg.startsWith("--dist="))?.slice(7)
const dist = directory(root, override)
const selected = process.argv.find((arg) => arg.startsWith("--target="))?.slice(9)
if (selected && !releaseTargets.some((target) => target === selected)) throw new Error("Unsupported release target")
const targets = releaseTargets.filter((target) => !selected || target === selected)
const out = path.join(dist, "corleth-release")
await fs.mkdir(out, { recursive: true })
const manifest: {
  name: string
  platform: string
  version: string
  url: string
  sha256: string
  service_url: string
}[] = []
for (const target of targets) {
  const dir = path.join(dist, `corleth-${target}`)
  const info = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf8"))
  const service = serviceEndpoints(info.corleth.serviceUrl)
  directory(root, override, !service.prototype)
  if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,79}$/.test(info.version)) throw new Error("Invalid release version")
  if (manifest.some((item) => item.version !== info.version || item.service_url !== service.origin))
    throw new Error("Release targets must have matching versions and endpoints")
  const bin = path.join(dir, "bin")
  await fs.writeFile(path.join(bin, "CORLETH-RUNTIME.txt"), "1\n")
  await fs.writeFile(
    path.join(bin, "README.txt"),
    [
      "Corleth Labs CLI",
      `Version: ${info.version}`,
      `Bundled service: ${service.origin}`,
      "",
      target.startsWith("windows-")
        ? `Install in PowerShell: irm ${service.origin}/install-cli.ps1 | iex`
        : `Install: curl -fsSL ${service.origin}/install-cli.sh | sh`,
      "Or extract the entire archive into one directory and run its corleth executable (manual installs do not auto-update).",
      "Sign in: corleth login. Sign out: corleth logout. No API keys or endpoint setup are required.",
      "Installed releases check the bundled service for newer CLI releases at startup, verify the download's SHA-256, then continue. Failed updates keep the installed version.",
      "Models come from your account's catalog. Select one with /models.",
      "Web search sends the query to the Corleth service; page fetching contacts the requested website directly from your machine.",
      "Conversations are saved locally in $XDG_DATA_HOME/corleth/sessions.db (normally ~/.local/share/corleth/sessions.db), private to your OS user and not encrypted. /sessions resumes or deletes them.",
      "Telemetry, cloud session sync and sharing are not included.",
      "/permissions starts in Standard each run. Always approve is never saved.",
      "Source code and license: see the Corleth CLI repository.",
      ...(service.prototype ? ["LOCAL PROTOTYPE: keep the local development server running."] : []),
      "",
    ].join("\n"),
  )
  const files = [...runtimeFilesFor(target), "README.txt"]
  for (const file of files) {
    const stat = await fs.lstat(path.join(bin, file))
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) throw new Error(`Incomplete runtime: ${target}/${file}`)
  }
  const filename = `corleth-${info.version}-${target}.tar.gz`
  const archive = path.join(out, filename)
  const tar = Bun.spawn(["tar", "-czf", archive, "-C", bin, ...files], { stdout: "inherit", stderr: "inherit" })
  if ((await tar.exited) !== 0) throw new Error(`Archive failed: ${target}`)
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  manifest.push({
    name: "Corleth",
    platform: target,
    version: info.version,
    url: new URL(filename, service.releaseUrl + "/").pathname,
    sha256: hash.digest("hex"),
    service_url: service.origin,
  })
}
await fs.writeFile(
  path.join(out, selected ? `downloads-${selected}.json` : "downloads.json"),
  JSON.stringify(manifest, null, 2) + "\n",
)
console.log(`Packaged ${manifest.length} Corleth targets in ${out}`)
