import { expect, test } from "bun:test"
import { compactText } from "../../../src/kilocode/corleth/compaction"

test("compact summaries are presentation-only and ordinary responses are untouched", () => {
  const text = "Detailed private continuation summary"
  const message = { summary: true, time: { completed: 123 } }
  expect(compactText(message, text)).toBe("Compacted")
  expect(text).toBe("Detailed private continuation summary")
  expect(compactText({ summary: true, time: {} }, text)).toBe("Compacting…")
  expect(compactText({ ...message, error: {} }, text)).toBe("Compaction interrupted")
  expect(compactText({ time: {} }, text)).toBe(text)
})
