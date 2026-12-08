import { spawn } from "node:child_process"
import { withoutCorlethServiceCredentials } from "@opencode-ai/core/kilocode/corleth/product"
import { brandConfig } from "@/kilocode/corleth"

export function browserCommand(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] | undefined {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return
  if (platform === "darwin") return ["open"]
  if (platform === "win32") return ["rundll32.exe", "url.dll,FileProtocolHandler"]
  if (platform === "linux" && (env.DISPLAY || env.WAYLAND_DISPLAY)) return ["xdg-open"]
}

export async function openBrowser(value: string) {
  const url = URL.parse(value)
  const dashboard = new URL(brandConfig().dashboardUrl)
  if (!url || url.origin !== dashboard.origin || url.username || url.password) return false
  const command = browserCommand(process.platform, process.env)
  if (!command) return false
  return new Promise<boolean>((resolve) => {
    const child = spawn(command[0], [...command.slice(1), url.href], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: withoutCorlethServiceCredentials(process.env),
    })
    child.once("error", () => resolve(false))
    child.once("spawn", () => {
      child.unref()
      resolve(true)
    })
  })
}
