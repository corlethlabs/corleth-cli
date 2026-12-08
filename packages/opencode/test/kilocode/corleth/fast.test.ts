import { expect, test } from "bun:test"
import {
  ORREN_PRO_FAST_MODEL_ID,
  ORREN_PRO_MODEL_ID,
  APEX_MODEL_ID,
  groupedModels,
  hasFast,
  parseCorlethModel,
} from "@opencode-ai/core/kilocode/corleth/models"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"

test("the retired Fast route is no longer offered", () => {
  const models = hostedProviderDefinition(process.env, true, true, true).models
  expect(models[ORREN_PRO_FAST_MODEL_ID]).toBeUndefined()
  expect(Object.keys(models).filter((id) => id.endsWith(":fast"))).toEqual([])
  expect(hasFast(ORREN_PRO_MODEL_ID)).toBe(false)
  expect(groupedModels([{ modelID: ORREN_PRO_FAST_MODEL_ID }])).toEqual([])
  expect(parseCorlethModel(APEX_MODEL_ID + ":fast")).toBeUndefined()
})
