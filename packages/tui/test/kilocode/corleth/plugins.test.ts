import { afterEach, expect, test } from "bun:test"
import { withKiloTuiPlugins } from "../../../../opencode/src/kilocode/plugins/internal"
import { createBuiltinPlugins } from "../../../src/feature-plugins/builtins"

const previous = process.env.CORLETH_CODE_INVOKED
const flags = { experimentalEventSystem: false, experimentalSessionSwitcher: false }
const builtin = { id: "test:stock-feature", tui: async () => {} }

afterEach(() => {
  if (previous === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = previous
})

test("Corleth retains local coding plugins and leaves the branded builtin footer in charge", () => {
  process.env.CORLETH_CODE_INVOKED = "1"
  expect(createBuiltinPlugins(flags).map((plugin) => plugin.id)).not.toContain("internal:home-tips")
  const plugins = withKiloTuiPlugins([builtin], flags)
  expect(plugins.at(-1)).toBe(builtin)
  expect(plugins.map((plugin) => plugin.id)).toEqual([
    "internal:kilo-attention",
    "internal:kilo-permissions",
    "internal:kilo-sidebar-background-processes",
    "internal:kilo-sidebar-pr",
    "internal:kilo-sidebar-usage",
    "internal:sandbox",
    "internal:reload",
    builtin.id,
  ])
})

test("upstream mode retains its service plugins", () => {
  process.env.CORLETH_CODE_INVOKED = "0"
  expect(createBuiltinPlugins(flags).map((plugin) => plugin.id)).toContain("internal:home-tips")
  const plugins = withKiloTuiPlugins([builtin], flags)
  expect(plugins.at(-1)).toBe(builtin)
  expect(plugins.map((plugin) => plugin.id)).toEqual(
    expect.arrayContaining([
      "internal:kilo-sidebar-footer",
      "internal:home-news",
      "internal:kilo-sidebar-memory",
      "internal:kilo-memory-palette",
      "internal:kilo-sidebar-indexing",
      "internal:remote",
    ]),
  )
})
