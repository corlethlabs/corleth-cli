import type { Argv } from "yargs"
import { Effect } from "effect"
import { brandConfig } from "@/kilocode/corleth"
import { effectCmd, CliError } from "../../cli/effect-cmd"
import { UI } from "../../cli/ui"

const failure = (error: unknown) =>
  new CliError({ message: error instanceof Error ? error.message : "Account operation failed" })

export const LoginCommand = effectCmd({
  command: "login",
  describe: "sign in to Corleth Labs with browser device approval",
  instance: false,
  handler: () =>
    Effect.tryPromise({
      try: async () => {
        const account = await import("@/kilocode/corleth/account")
        UI.println(UI.logo())
        await account.login((authorization) => {
          UI.println("Sign in to Corleth Labs.")
          UI.println("Open or copy this link into a browser on your own device:")
          UI.println(authorization.verificationUrl)
          UI.println(`Code: ${authorization.userCode}`)
          UI.println("Waiting for approval... (Ctrl+C to cancel)")
          void account.openBrowser(authorization.verificationUrl).catch(() => false)
        })
        UI.println("Logged in to Corleth. Run corleth to start chatting.")
      },
      catch: failure,
    }),
})

export const LogoutCommand = effectCmd({
  command: "logout",
  describe: "sign out and revoke this device's access",
  instance: false,
  handler: () =>
    Effect.tryPromise({
      try: async () => {
        const account = await import("@/kilocode/corleth/account")
        const result = await account.logout()
        UI.println("Logged out from Corleth.")
        if (!result.revoked)
          UI.println(
            "Warning: server revocation failed. Revoke this device in the dashboard; local access was removed.",
          )
      },
      catch: failure,
    }),
})

export const StatusCommand = effectCmd({
  command: "status",
  describe: "show your Corleth sign-in status",
  instance: false,
  handler: () =>
    Effect.tryPromise({
      try: async () => {
        const account = await import("@/kilocode/corleth/account")
        UI.println((await account.status()) ? "Logged in to Corleth" : "Not logged in. Run corleth login to sign in.")
        UI.println(`Service: ${new URL(brandConfig().dashboardUrl).origin}`)
      },
      catch: failure,
    }),
})

export const AccountCommand = {
  command: "account <command>",
  describe: "manage Corleth Labs device login",
  builder: (yargs: Argv) => yargs.command(LoginCommand).command(LogoutCommand).command(StatusCommand).demandCommand(),
  handler: () => {},
}

export const AttestCommand = effectCmd({
  command: "attest",
  describe: "verify the end-to-end encrypted model's CPU and GPU TEEs with a fresh attestation",
  instance: false,
  handler: () =>
    Effect.tryPromise({
      try: async () => {
        const account = await import("@/kilocode/corleth/account")
        const { attestationLines } = await import("@/kilocode/corleth/tee/report")
        UI.println("Verifying the CPU and GPU TEEs and sending an encrypted test request...")
        const result = await account.attestation(AbortSignal.timeout(180_000))
        UI.println("Verified: hardware-attested and end-to-end encrypted.")
        for (const line of attestationLines(result))
          UI.println(`  ${line.label.padEnd(17)}${line.value}${line.warn ? "  (update pending)" : ""}`)
      },
      catch: failure,
    }),
})

const KEY_FILE = "corleth-api-key"

async function savedLocalKey(fresh: boolean) {
  const path = await import("node:path")
  const fs = await import("node:fs/promises")
  const { Global } = await import("@opencode-ai/core/global")
  const { localKey } = await import("@/kilocode/corleth/local-api")
  const file = path.join(Global.Path.data, KEY_FILE)
  if (!fresh) {
    const saved = await fs.readFile(file, "utf8").then(
      (s) => s.trim(),
      () => "",
    )
    if (/^corleth-local-[A-Za-z0-9_-]{32}$/.test(saved)) return saved
  }
  const key = localKey()
  await fs.mkdir(Global.Path.data, { recursive: true })
  await fs.rm(file, { force: true })
  await fs.writeFile(file, key + "\n", { mode: 0o600, flag: "wx" })
  return key
}

export const ApiCommand = effectCmd({
  command: "api",
  describe: "run a local OpenAI-compatible API for the end-to-end encrypted models",
  instance: false,
  builder: (yargs: Argv) =>
    yargs
      .option("port", { type: "number", default: 8787, describe: "port on 127.0.0.1 to listen on" })
      .option("new-key", { type: "boolean", default: false, describe: "replace the saved local API key" }),
  handler: (args) =>
    Effect.tryPromise({
      try: async () => {
        const port = Number(args.port)
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--port must be from 1 to 65535.")
        const account = await import("@/kilocode/corleth/account")
        const { createLocalApi } = await import("@/kilocode/corleth/local-api")
        const { setAttestationObserver } = await import("@/kilocode/corleth/tee/client")
        const signedOut = "Sign in with corleth login to use the local API."
        const models = await account.confidentialModels(await account.confidentialHeaders(signedOut))
        if (!models.length) throw new Error("No end-to-end encrypted model is available right now.")
        const key = await savedLocalKey(args["new-key"] === true)
        const time = () => new Date().toLocaleTimeString("en-US", { hour12: false })
        const api = createLocalApi({
          port: () => port,
          key,
          base: brandConfig().apiUrl,
          headers: () => account.confidentialHeaders(signedOut),
          models: async () => account.confidentialModels(await account.confidentialHeaders(signedOut)),
          fetch,
          log: (line) => UI.println(`${time()}  ${line}`),
        })
        let server: ReturnType<typeof Bun.serve>
        try {
          server = Bun.serve({
            hostname: "127.0.0.1",
            port,
            fetch: api.fetch,
            idleTimeout: 0,
            maxRequestBodySize: 17 * 1024 * 1024,
          })
        } catch (e) {
          if (e instanceof Error && /in use|EADDRINUSE/i.test(e.message))
            throw new Error(`Port ${port} is already in use. Pick another with --port.`)
          throw e
        }
        const unobserve = setAttestationObserver((status) => {
          if (status.checking === "hardware")
            UI.println(`${time()}  ${status.refresh ? "Re-verifying secure hardware…" : "Verifying secure hardware…"}`)
          else if (status.checking === "gpu") UI.println(`${time()}  Verifying the secure GPU…`)
          else if (status.result === "verified") UI.println(`${time()}  ✓ Verified · end-to-end encrypted`)
          else if (status.result === "failed")
            UI.println(`${time()}  ✗ Verification failed; affected requests return an error`)
        })
        UI.println(UI.logo())
        UI.println("Local end-to-end encrypted API (OpenAI-compatible)")
        UI.println(`  Base URL  http://127.0.0.1:${port}/v1`)
        UI.println(`  API key   ${key}`)
        UI.println(
          `  Model     ${models[0]!.id}${models.length > 1 ? ` (+${models.length - 1} more at /v1/models)` : ""}`,
        )
        UI.println("Requests are encrypted and every reply is verified on this computer before your app gets it.")
        UI.println("Only programs on this computer can connect. Usage bills to your signed-in account. Ctrl+C stops.")
        await new Promise<void>((resolve) => {
          const stop = () => {
            process.off("SIGINT", stop)
            process.off("SIGTERM", stop)
            resolve()
          }
          process.on("SIGINT", stop)
          process.on("SIGTERM", stop)
        })
        unobserve()
        await server.stop(true)
        UI.println("Local API stopped.")
      },
      catch: failure,
    }),
})
