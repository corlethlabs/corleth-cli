export const releaseTargets = [
  "linux-arm64", "linux-x64-baseline", "darwin-arm64", "darwin-x64-baseline",
  "windows-arm64", "windows-x64-baseline",
] as const
export type ReleaseTarget = (typeof releaseTargets)[number]

export function releasePlatform(system: string = process.platform, arch: string = process.arch): ReleaseTarget {
  const os = system === "win32" ? "windows" : system
  const target = `${os}-${arch === "x64" ? "x64-baseline" : arch}`
  const found = releaseTargets.find((value) => value === target)
  if (!found) throw new Error("Corleth requires macOS, Windows or glibc Linux on x86-64 or ARM64")
  return found
}

export const executable = (platform: string) => platform.startsWith("windows-") ? "corleth.exe" : "corleth"
export const commandFile = (platform: string) => platform.startsWith("windows-") ? "corleth-path.txt" : "corleth"

export function runtimeFilesFor(platform: string) {
  if (!releaseTargets.some((target) => target === platform)) throw new Error("Unsupported Corleth platform")
  return [
    executable(platform), "THIRD-PARTY-LICENSE.txt", "CORLETH-RUNTIME.txt", "corleth-sandbox-mutation-worker.js",
    ...(platform.startsWith("windows-") ? ["corleth-launcher.exe"] : []),
    ...(platform.startsWith("linux-") ? [
      "bwrap", "corleth-sandbox-network-relay.js", "corleth-sandbox-seccomp",
      "licenses/sandbox-runtime/LICENSE", "licenses/bubblewrap/NOTICE", "licenses/bubblewrap/COPYING",
      "licenses/bubblewrap/MUSL-COPYRIGHT", "licenses/bubblewrap/build.ts",
      "licenses/bubblewrap/bubblewrap-1b80120ef26a28e065e67f89bfef873f13bdd317.tar.gz",
    ] : []),
  ]
}
