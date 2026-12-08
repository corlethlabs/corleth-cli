import { expect, test } from "bun:test"
import type { Message, Part } from "@kilocode/sdk/v2"
import { responseSpeed } from "../../../src/kilocode/corleth/throughput"

const model = { modelID: "Orren-1-core", providerID: "corleth-labs" }
const message = (id: string, modelID = model.modelID) => ({ role: "assistant", id, ...model, modelID }) as Message
const part = (id: string, output: number, reasoning: number, elapsed: number) =>
  ({
    id,
    type: "step-finish",
    tokens: { output, reasoning, input: 100_000, cache: { read: 90_000, write: 0 } },
    time: { elapsed },
    metrics: { generation: 1100 },
  }) as Part

test("uses request elapsed and generated tokens, not burst rate or cached input", () => {
  expect(responseSpeed({ model, messages: [message("m")], parts: () => [part("p", 60, 40, 2000)] })).toEqual({
    generation: 50,
  })
})

test("deduplicates parts and weights only the selected model", () => {
  const rows = [part("a", 80, 20, 1000), part("b", 200, 0, 5000)]
  expect(
    responseSpeed({
      model,
      messages: [message("m"), message("m"), message("apex", "Orren-1-apex")],
      parts: (id) => (id === "apex" ? [part("fast", 1100, 0, 1000)] : [...rows, rows[0]]),
    }),
  ).toEqual({ generation: 50 })
})

test("does not carry rates into another model/session or guess missing timing", () => {
  expect(
    responseSpeed({ model, messages: [message("m", "glm-5.3-flash")], parts: () => [part("p", 1100, 0, 1000)] }),
  ).toEqual({})
  expect(responseSpeed({ model, messages: [], parts: () => [] })).toEqual({})
  for (const elapsed of [0, -1, NaN, Infinity]) {
    expect(responseSpeed({ model, messages: [message("m")], parts: () => [part("p", 100, 0, elapsed)] })).toEqual({})
  }
})
