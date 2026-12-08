import { expect, test } from "bun:test"
import { Show } from "solid-js"
import { testRender } from "@opentui/solid"
import { readFileSync } from "node:fs"

test("the actual reasoning wrapper has no orphan inline whitespace", () => {
  const source = readFileSync(new URL("../../../src/routes/session/index.tsx", import.meta.url), "utf8")
  expect(source).toContain('<Show when={(content() || hidden()) && (isDone() || (props.last && !props.message.time.completed))} /* kilocode_change */>')
  expect(source).not.toContain('<Show when={content() || hidden()}> ')
})

test("diagnose the inline-comment whitespace in the Spark reasoning wrapper", async () => {
  let error: unknown
  try {
    const render = await testRender(() => <box><Show when={true}> { }
      <box><text>Thought: 300ms</text></box>
    </Show></box>, { width: 80, height: 24 })
    render.renderer.destroy()
  } catch (value) { error = value }
  expect(String(error)).toContain('Orphan text error: " "')
})

test("the same reasoning wrapper without the stray text renders normally", async () => {
  const render = await testRender(() => <box><Show when={true} >
    <box><text>Thought: 300ms</text></box>
  </Show></box>, { width: 80, height: 24 })
  try { await render.renderOnce(); expect(render.captureCharFrame()).toContain('Thought: 300ms') }
  finally { render.renderer.destroy() }
})
