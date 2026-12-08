import { EOL } from "os"
import { Effect } from "effect"
import { ModelsDev } from "@opencode-ai/core/models-dev"
import { effectCmd, fail } from "../effect-cmd"
import { UI } from "../ui"
import { ProviderV2 } from "@opencode-ai/core/provider"
// kilocode_change start
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"
import { details } from "@/kilocode/corleth/model-details"
import { modelOrder } from "@opencode-ai/core/kilocode/corleth/models"
// kilocode_change end

export const ModelsCommand = effectCmd({
  command: "models [provider]",
  describe: "list all available models",
  builder: (yargs) =>
    yargs
      .positional("provider", {
        describe: "provider ID to filter models by",
        type: "string",
        array: false,
      })
      .option("verbose", {
        describe: isCorleth() ? "show model details" : "use more verbose model output (includes metadata like costs)", // kilocode_change
        type: "boolean",
      })
      .option("refresh", {
        describe: "refresh the models cache from models.dev",
        type: "boolean",
      }),
  handler: Effect.fn("Cli.models")(function* (args) {
    const { Provider } = yield* Effect.promise(() => import("@/provider/provider"))
    if (args.refresh) {
      yield* ModelsDev.Service.use((s) => s.refresh(true))
      UI.println(UI.Style.TEXT_SUCCESS_BOLD + "Models cache refreshed" + UI.Style.TEXT_NORMAL)
    }

    const provider = yield* Provider.Service
    const providers = yield* provider.list()

    const print = (providerID: ProviderV2.ID, verbose?: boolean) => {
      const p = providers[providerID]
      const sorted = Object.entries(p.models).sort(([a], [b]) => isCorleth() ? modelOrder(a) - modelOrder(b) : a.localeCompare(b)) // kilocode_change
      for (const [modelID, model] of sorted) {
        if (isCorleth() && args.provider && modelID.split('/')[0] !== args.provider) continue // kilocode_change
        process.stdout.write(isCorleth() ? modelID : `${providerID}/${modelID}`) // kilocode_change
        process.stdout.write(EOL)
        if (verbose) {
          process.stdout.write(details(model)) // kilocode_change
          process.stdout.write(EOL)
        }
      }
    }

    if (args.provider) {
      // kilocode_change start
      if (isCorleth()) {
        if (!Object.values(providers).some(p => Object.keys(p.models).some(id => id.split('/')[0] === args.provider)))
          return yield* fail(`Publisher not found: ${args.provider}`)
        for (const id of Object.keys(providers)) print(ProviderV2.ID.make(id), args.verbose)
        return
      }
      // kilocode_change end
      const providerID = ProviderV2.ID.make(args.provider)
      if (!providers[providerID]) return yield* fail(`Provider not found: ${args.provider}`)
      print(providerID, args.verbose)
      return
    }

    // kilocode_change start
    const ids = Object.keys(providers).sort((a, b) => {
      const aIsKilo = a === "kilo" || a.startsWith("opencode")
      const bIsKilo = b === "kilo" || b.startsWith("opencode")
      if (aIsKilo && !bIsKilo) return -1
      if (!aIsKilo && bIsKilo) return 1
      return a.localeCompare(b)
    })
    // kilocode_change end

    for (const providerID of ids) print(ProviderV2.ID.make(providerID), args.verbose)
  }),
})
