/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { WaitingIndicator } from "../../../src/kilocode/corleth/waiting-indicator"
import { WORDS } from "../../../src/kilocode/corleth/waiting-words"
import { ThemeProvider } from "../../../src/context/theme"
import { KVProvider } from "../../../src/context/kv"
import { TuiConfigProvider } from "../../../src/config"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { tmpdir } from "../../fixture/fixture"

test("renders motion, respects disabled animation, and yields to activity", async () => {
  await using dir = await tmpdir()
  await Bun.write(dir.path + "/kv.json", "{}")
  const [animated, animate] = createSignal(true)
  const [active, activate] = createSignal(false)
  const ready = Promise.withResolvers<void>()
  function Indicator() {
    ready.resolve()
    return <WaitingIndicator animated={animated()} />
  }
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state: dir.path }}>
        <TuiConfigProvider config={createTuiResolvedConfig({})}>
          <KVProvider>
            <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
              <Show when={!active()} fallback={<text>Thinking...</text>}>
                <Indicator />
              </Show>
            </ThemeProvider>
          </KVProvider>
        </TuiConfigProvider>
      </TestTuiContexts>
    ),
    { width: 60, height: 8 },
  )
  try {
    await app.renderer.getPalette({ size: 16 })
    await ready.promise
    await app.waitForFrame((frame) => WORDS.some((word) => frame.includes(word + "...")))
    const frame = app.captureCharFrame()
    const word = WORDS.find((word) => frame.includes(word + "..."))!
    await Bun.sleep(180)
    await app.waitForFrame((next) => next.includes(word + "...") && next !== frame)
    await Bun.sleep(3200)
    await app.waitForFrame((next) => !next.includes(word + "...") && WORDS.some((word) => next.includes(word + "...")))
    const next = WORDS.find((word) => app.captureCharFrame().includes(word + "..."))!
    animate(false)
    await app.waitForFrame((frame) => frame.includes("* " + next + "..."))
    activate(true)
    await app.waitForFrame((frame) => frame.includes("Thinking...") && !frame.includes("*"))
    expect(app.captureCharFrame()).toContain("Thinking...")
  } finally {
    app.renderer.destroy()
  }
})
