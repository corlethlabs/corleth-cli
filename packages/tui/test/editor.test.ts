import { afterEach, expect, test } from "bun:test"
import { normalizePromptContent, openEditor } from "../src/editor"

const editor = process.env.EDITOR
const visual = process.env.VISUAL
const corlethInvoked = process.env.CORLETH_CODE_INVOKED // kilocode_change

afterEach(() => {
  process.env.EDITOR = editor
  process.env.VISUAL = visual
  // kilocode_change start
  if (corlethInvoked === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = corlethInvoked
  // kilocode_change end
})

test("rejects when the external editor cannot start", async () => {
  delete process.env.VISUAL
  process.env.EDITOR = "opencode-editor-that-does-not-exist"
  const renderer = {
    suspend() {},
    resume() {},
    requestRender() {},
    currentRenderBuffer: { clear() {} },
  }

  await expect(openEditor({ value: "original", renderer: renderer as never })).rejects.toThrow()
})

// kilocode_change start
test("Corleth does not create an external-editor prompt file", async () => {
  process.env.CORLETH_CODE_INVOKED = "1"
  delete process.env.VISUAL
  process.env.EDITOR = "corleth-editor-that-does-not-exist"
  let suspended = false
  const renderer = {
    suspend() {
      suspended = true
    },
    resume() {},
    requestRender() {},
    currentRenderBuffer: { clear() {} },
  }

  expect(await openEditor({ value: "sensitive prompt", renderer: renderer as never })).toBe("sensitive prompt")
  expect(suspended).toBe(false)
})
// kilocode_change end

test("normalizes a single trailing editor newline for one-line prompts", () => {
  expect(normalizePromptContent("hello\n")).toBe("hello")
  expect(normalizePromptContent("hello\r\n")).toBe("hello")
})

test("preserves multiline prompts that end with a newline", () => {
  expect(normalizePromptContent("hello\nworld\n")).toBe("hello\nworld\n")
})
