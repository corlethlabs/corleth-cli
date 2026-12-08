import { describe, expect, test } from "bun:test"
import { appearance, waiting, inlineThinking } from "../../../src/kilocode/corleth/waiting"
import { choose, WORDS } from "../../../src/kilocode/corleth/waiting-words"

const user = { id: "user", role: "user" }
const assistant = { id: "assistant", role: "assistant" }

test("one inline thinking indicator takes precedence over the footer", () => {
  const messages = [user, { ...assistant, modelID: "corleth-labs/spark" }]
  const parts = { assistant: [{ type: "reasoning", text: "[REDACTED]", time: { start: 1 } }] }
  expect(inlineThinking("busy", messages, parts)).toBe(true)
  expect(inlineThinking("idle", messages, parts)).toBe(false)
  expect(inlineThinking("busy", [...messages, user], parts)).toBe(false)
  expect(inlineThinking("busy", messages, { assistant: [{ ...parts.assistant[0], time: { start: 1, end: 2 } }] })).toBe(false)
  expect(inlineThinking("busy", messages, { assistant: [...parts.assistant, { type: "text", text: "Answer" }] })).toBe(false)
  expect(inlineThinking("busy", [user, assistant], { assistant: [{ type: "reasoning", text: "." }] })).toBe(false)
  expect(inlineThinking("busy", [user, assistant], { assistant: [{ type: "reasoning", text: "Checking" }] })).toBe(true)
})

describe("waiting indicator", () => {
  test("only waits for a busy user turn", () => {
    expect(waiting("busy", [user], {})).toBe(true)
    expect(waiting("busy", [], {})).toBe(false)
    expect(waiting("idle", [user], {})).toBe(false)
    expect(waiting("retry", [user], {})).toBe(false)
    expect(waiting("busy", [user], {}, true)).toBe(false)
  })

  test("ignores activity from earlier turns", () => {
    expect(waiting("busy", [assistant, user], { assistant: [{ type: "reasoning" }] })).toBe(true)
  })

  test("words stay visible during streamed text and reasoning, including the timing placeholder", () => {
    for (const type of ["text", "reasoning"]) {
      expect(waiting("busy", [user, assistant], { assistant: [{ type }] })).toBe(true)
      expect(waiting("busy", [user, assistant], { assistant: [{ type, time: { start: 1, end: 2 } }] })).toBe(true)
    }
  })

  test("stays active from initial wait through reasoning and answer until idle", () => {
    expect(waiting("busy", [user], {})).toBe(true)
    expect(waiting("busy", [user, assistant], { assistant: [{ type: "reasoning" }] })).toBe(true)
    const parts = { assistant: [{ type: "reasoning", time: { start: 1, end: 2 } }, { type: "text" }] }
    expect(waiting("busy", [user, assistant], parts)).toBe(true)
    expect(waiting("idle", [user, assistant], parts)).toBe(false)
    expect(waiting("busy", [user, assistant], parts, true)).toBe(false)
  })

  test("tools take precedence until the next model round", () => {
    for (const status of ["pending", "running"]) {
      expect(waiting("busy", [user, assistant], { assistant: [{ type: "tool", state: { status } }] })).toBe(false)
    }
    expect(waiting("busy", [user, assistant], { assistant: [{ type: "tool", state: { status: "completed" } }] })).toBe(
      true,
    )
    expect(waiting("busy", [user, assistant], { assistant: [{ type: "text" }, { type: "step-finish" }] })).toBe(true)
  })

  test("does not hide errors and waits after a completed assistant round", () => {
    expect(waiting("busy", [user, { ...assistant, error: { name: "Aborted" } }], {})).toBe(false)
    expect(waiting("busy", [user, { ...assistant, time: { created: 1, completed: 2 } }], {})).toBe(true)
  })

  test("animates independently of the chosen word", () => {
    expect(appearance(0, "Pondering")).toEqual({ frame: "·", word: "Pondering..." })
    expect(appearance(1, "Pondering").frame).not.toBe(appearance(0, "Pondering").frame)
    expect(appearance(20, "Musing").word).toBe("Musing...")
  })

  test("includes all 187 distinct snapshot words and can randomly select each", () => {
    expect(WORDS.length).toBe(187)
    expect(new Set(WORDS).size).toBe(187)
    WORDS.forEach((word, index) => expect(choose(undefined, () => (index + 0.5) / WORDS.length)).toBe(word))
  })

  test("every other word is reachable without immediate repeats", () => {
    for (const previous of WORDS) {
      const words = Array.from({ length: WORDS.length - 1 }, (_, index) =>
        choose(previous, () => (index + 0.5) / (WORDS.length - 1)),
      )
      expect(words).not.toContain(previous)
      expect(new Set(words)).toEqual(new Set(WORDS.filter((word) => word !== previous)))
    }
  })
})
