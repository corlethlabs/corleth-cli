import { afterEach, expect, test } from "bun:test"
import { createRoot, createMemo } from "solid-js"
import { RGBA } from "@opentui/core"
import { fun, funCommand, rainbow } from "../../../src/kilocode/corleth/fun"
import { lockedTheme } from "../../../src/kilocode/corleth/locked-theme"
import { corleth } from "../../../src/kilocode/corleth/theme"
import { resolveTheme } from "../../../src/theme"

afterEach(() => {
  if (fun()) funCommand(() => {}).run()
})

test("fun toggles the live locked palette and restores the normal theme", () => {
  createRoot((dispose) => {
    try {
      let closed = 0
      const state = lockedTheme({ setBackgroundColor: () => {} }, createMemo)
      const original = state.theme.primary
      expect(fun()).toBe(false)
      const command = funCommand(() => {
        closed++
      })
      expect(command.slashName).toBe("fun")
      command.run()
      expect(fun()).toBe(true)
      expect(state.theme.primary).toEqual(RGBA.fromHex("#ff9ecb"))
      expect(state.theme.primary).not.toEqual(original)
      expect(state.theme.background).toEqual(resolveTheme(corleth, "dark").background)
      expect(state.set("untrusted-custom-theme")).toBe(false)
      expect(state.locked()).toBe(true)
      expect(funCommand(() => {}).title).toBe("Turn off rainbow colors")
      command.run()
      expect(fun()).toBe(false)
      expect(state.theme.primary).toEqual(original)
      expect(closed).toBe(2)
    } finally {
      dispose()
    }
  })
})

test("rainbow keeps readable body text and semantic error/diff colors", () => {
  const normal = resolveTheme(corleth, "dark"),
    colors = resolveTheme(rainbow, "dark")
  for (const key of [
    "text",
    "textMuted",
    "background",
    "error",
    "warning",
    "success",
    "diffAdded",
    "diffRemoved",
  ] as const)
    expect(colors[key]).toEqual(normal[key])
  expect(Object.keys(colors).sort()).toEqual(Object.keys(normal).sort())
})
