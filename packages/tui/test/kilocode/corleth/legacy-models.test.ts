import { expect, test } from "bun:test"
import {
  groupedModels,
  SPARK_MODEL_ID,
  ORREN3_MODEL_ID,
  ORREN3_FAST_MODEL_ID,
  APEX_MODEL_ID,
  ORREN_PRO_FAST_MODEL_ID,
} from "@opencode-ai/core/kilocode/corleth/models"
test("groups older models after current Corleth models and hides paused Fast options", () => {
  const rows = [APEX_MODEL_ID, ORREN3_FAST_MODEL_ID, ORREN_PRO_FAST_MODEL_ID, ORREN3_MODEL_ID, SPARK_MODEL_ID].map(
    (modelID) => ({ modelID }),
  )
  const result = groupedModels(rows)
  expect(result.map((r) => r.modelID)).toEqual([SPARK_MODEL_ID, ORREN3_MODEL_ID, APEX_MODEL_ID])
  expect(result.map((r) => r.category)).toEqual(["Corleth", "Corleth", "Legacy models"])
  expect(result[2].footer).toBe("50% less usage")
})
test("Fast remains hidden even when only Fast is enabled", () => {
  const base = "corleth-labs/orren-2-pro"
  expect(
    groupedModels([
      { modelID: base, title: "Orren 2 Pro" },
      { modelID: base + ":fast", title: "Orren 2 Pro · Fast" },
    ]),
  ).toHaveLength(1)
  expect(groupedModels([{ modelID: base + ":fast", title: "Orren 2 Pro · Fast" }])).toEqual([])
})
