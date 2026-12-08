import type { BunPlugin } from "bun"
import path from "node:path"

const replacement = path.resolve(import.meta.dirname, "../../../kilo-telemetry/src/corleth.ts")

export const corlethTelemetry: BunPlugin = {
  name: "corleth-no-telemetry",
  setup(build) {
    build.onResolve({ filter: /^@kilocode\/kilo-telemetry$/ }, () => ({ path: replacement }))
    build.onResolve(
      { filter: /^(?:@kilocode\/kilo-telemetry\/|@posthog\/|(?:@[^/]+\/)?posthog(?:-|\/|$))/ },
      (args) => {
        throw new Error(`Telemetry dependency is forbidden in Corleth: ${args.path}`)
      },
    )
    build.onLoad({ filter: /[/\\]kilo-telemetry[/\\]/ }, (args) => {
      if ([replacement, path.join(path.dirname(replacement), "events.ts")].includes(args.path)) return
      throw new Error(`Telemetry implementation is forbidden in Corleth: ${args.path}`)
    })
    build.onLoad(
      { filter: /[/\\]node_modules[/\\](?:\.bun[/\\])?(?:@posthog[/\\]|(?:@[^/\\]+[/\\])?posthog[^/\\]*[/\\])/ },
      (args) => {
        throw new Error(`Telemetry SDK is forbidden in Corleth: ${args.path}`)
      },
    )
  },
}
