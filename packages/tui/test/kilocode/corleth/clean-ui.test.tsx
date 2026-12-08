/** @jsxImportSource @opentui/solid */
import { afterEach, expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender, type JSX } from "@opentui/solid"
import type { TuiPluginApi, TuiSlotPlugin } from "@kilocode/plugin/tui"
import { authorizedHostedProvider } from "../../../../opencode/src/kilocode/corleth/catalog"
import { createCostAlertController } from "../../../../opencode/src/kilocode/cli/cmd/tui/cost-alert"
import { ModelInfoPanel } from "../../../../opencode/src/kilocode/components/model-info-panel"
import SidebarContext from "../../../src/feature-plugins/sidebar/context"
import { ThemeProvider } from "../../../src/context/theme"
import { details } from "../../../../opencode/src/kilocode/corleth/model-details"

const previous = process.env.CORLETH_CODE_INVOKED

afterEach(() => {
  if (previous === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = previous
})

for (const hosted of [true, false]) {
  test(`${hosted ? "Corleth hides" : "upstream preserves"} prices in verbose model listings`, () => {
    process.env.CORLETH_CODE_INVOKED = hosted ? "1" : "0"
    const model = {
      name: "Orren 1",
      cost: { input: 2, output: 10 },
      limit: { context: 131_072 },
      terminalBench: { overallScore: 0.66, avgAttemptCostUsd: 4.25 },
    }
    const result = JSON.parse(details(model))
    expect(result.name).toBe(model.name)
    expect(result.limit).toEqual(model.limit)
    expect(result.terminalBench.overallScore).toBe(0.66)
    expect("cost" in result).toBe(!hosted)
    expect("avgAttemptCostUsd" in result.terminalBench).toBe(!hosted)
    expect(model.cost.output).toBe(10)
    if (!hosted) expect(details(model)).toBe(JSON.stringify(model, null, 2))
  })

  test(`${hosted ? "Corleth hides" : "upstream preserves"} nonzero spending in expanded and collapsed context`, async () => {
    process.env.CORLETH_CODE_INVOKED = hosted ? "1" : "0"
    let view: (() => JSX.Element) | undefined
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
    const api = {
      theme: { current: { text: RGBA.fromHex("#ffffff"), textMuted: RGBA.fromHex("#888888") } },
      state: {
        provider: [{ id: "corleth-labs", models: { "orren-1": { limit: { context: 131_072 } } } }],
        session: {
          get: () => ({ cost: 12.34 }),
          messages: () => [
            {
              role: "assistant",
              providerID: "corleth-labs",
              modelID: "orren-1",
              cost: 10,
              tokens: { input: 1000, output: 128, reasoning: 0, cache: { read: 0, write: 0 } },
            },
          ],
        },
      },
      slots: {
        register(plugin: TuiSlotPlugin) {
          view = () => plugin.slots.sidebar_content?.({ theme: api.theme.current }, { session_id: "synthetic" })
          return "context-test"
        },
      },
    } as unknown as TuiPluginApi
    await SidebarContext.tui(api)
    expect(view).toBeDefined()
    const app = await testRender(() => view!(), { width: 45, height: 5 })
    try {
      await app.renderOnce()
      expect(app.captureCharFrame()).toContain("1,128 tokens")
      expect(app.captureCharFrame()).toContain("1% used")
      expect(app.captureCharFrame().includes("$12.34 spent")).toBe(!hosted)
      if (hosted) expect(app.captureCharFrame()).not.toMatch(/\$|spent|cost/i)
      await app.mockMouse.click(4, 0)
      await app.renderOnce()
      expect(app.captureCharFrame()).not.toContain("1,128 tokens")
      expect(app.captureCharFrame()).toContain(hosted ? "Context (1%)" : "Context (1% · $12.34)")
    } finally {
      app.renderer.destroy()
    }
  })
}

test("Corleth model details omit nonzero prices without hiding context and capabilities", async () => {
  process.env.CORLETH_CODE_INVOKED = "1"
  const catalog = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
    Response.json({
      data: [
        {
          id: "fixture-model",
          name: "Fixture Model",
          enabled: true,
          context_window: 262_144,
          capabilities: { reasoning: true, tool_calling: true },
        },
      ],
    })) as unknown as typeof fetch)
  const model = {
    ...catalog.models["fixture-model"],
    cost: { input: 2, output: 10, cache: { read: 1, write: 2 } },
    terminalBench: { overallScore: 0.66, avgAttemptCostUsd: 4.25 },
  }
  const app = await testRender(
    () => (
      <ThemeProvider mode="dark">
        <ModelInfoPanel model={model} provider="Corleth Labs" />
      </ThemeProvider>
    ),
    { width: 80, height: 50 },
  )
  try {
    await app.waitForFrame((frame) => frame.includes("Completion"))
    const frame = app.captureCharFrame()
    expect(frame).toContain("Fixture Model")
    expect(frame).toContain("Context")
    expect(frame).toContain("Reasoning")
    expect(frame).not.toMatch(/\$|Cost|Cached|Input|Output/)
  } finally {
    app.renderer.destroy()
  }
})

test("Corleth cannot activate the removed spending alert through a typed command", () => {
  process.env.CORLETH_CODE_INVOKED = "1"
  const fail = () => {
    throw new Error("Removed spending controls must not run")
  }
  const controller = createCostAlertController({
    prefill: fail,
    clearPrompt: fail,
    sessionID: fail,
    toast: { show: fail, dismiss: fail, error: fail, currentToast: null },
    nudge: { setLimit: fail, clearLimit: fail, formatCost: fail },
  })
  controller.start()
  for (const text of ["/cost-alert", "/cost-alert 5", "/cost off", "hello"]) {
    expect(controller.handle(text)).toBe(false)
  }
})
