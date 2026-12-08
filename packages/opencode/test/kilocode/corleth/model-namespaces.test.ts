import { describe, expect, test } from "bun:test"
import * as Model from "@tui/util/model"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"
import {
  CORE_MODEL_ID,
  APEX_MODEL_ID,
  ORREN_PRO_MODEL_ID,
  MUSE_MODEL_ID,
  MODEL_ORDER,
  parseCorlethModel,
  normalizeModelRef,
  normalizeModelState,
  orderedModels,
  modelPrivacy,
} from "@opencode-ai/core/kilocode/corleth/models"

const providerID = "corleth-labs"
const retired = [
  "corleth-labs/orren-1-core",
  "corleth-labs/orren-1-apex",
  "corleth-labs/orren-1.1-max",
  "corleth-labs/orren-1.1",
  "corleth-labs/outpost-1",
  "orren-1",
  "Orren-1-core",
  "orren-1-core",
  "orren-apex",
  "Orren-1-apex",
  "orren-1-apex",
  "muse-spark-1.3-contributor",
  "muse/muse-spark-1.3-contributor",
  "glm-5.3-flash",
  "z-ai/glm-5.3-flash",
  "corleth-labs/z-ai/glm-5.3-flash",
]
describe("public model namespaces", () => {
  test.each(MODEL_ORDER)("accepts current selectors for %s", (id) => {
    for (const value of [id, providerID + "/" + id])
      expect(parseCorlethModel(value)).toEqual({ providerID, modelID: id })
    const [publisher, ...rest] = id.split("/")
    expect(normalizeModelRef({ providerID: publisher, modelID: rest.join("/") })).toEqual({ providerID, modelID: id })
  })
  test.each(retired)("does not resolve retired ID %s", (id) => {
    expect(parseCorlethModel(id)).toBeUndefined()
    expect(hostedProviderDefinition().models[id]).toBeUndefined()
    expect(modelPrivacy(id)).toBeUndefined()
  })
  test("does not migrate retired selections or lose saved state", () => {
    const old = { providerID, modelID: "Orren-1-core" }
    const value = {
      recent: [old],
      favorite: [old],
      model: { build: old },
      variant: { [providerID + "/Orren-1-core"]: "xhigh", [providerID + "/" + CORE_MODEL_ID]: "medium" },
      other: "preserved",
    }
    expect(normalizeModelState(value)).toEqual(value)
    expect(normalizeModelRef(old)).toBe(old)
    expect(parseCorlethModel(providerID + "/Orren-1-core")).toBeUndefined()
    expect(parseCorlethModel(providerID + "/muse/muse-spark-1.3-contributor")).toBeUndefined()
    expect(parseCorlethModel("__proto__")).toBeUndefined()
  })
  test("keeps Muse consent on its current Meta ID", () => {
    expect(MUSE_MODEL_ID).toBe("meta/muse-spark-1.3-contributor")
    expect(modelPrivacy(MUSE_MODEL_ID)?.retained).toBe(true)
    expect(modelPrivacy("z-ai/glm-5.3-flash")).toBeUndefined()
  })
  test("current models lead without mutating source order", () => {
    const models = [...MODEL_ORDER].reverse().map((id) => ({ id }))
    expect(orderedModels(models).map((model) => model.id)).toEqual(MODEL_ORDER)
    expect(models[0].id).toBe(MODEL_ORDER.at(-1)!)
  })
  test("TUI resolves current metadata and does not silently redirect old sessions", () => {
    const previous = process.env.CORLETH_CODE_INVOKED
    process.env.CORLETH_CODE_INVOKED = "1"
    try {
      const catalog = [hostedProviderDefinition()]
      for (const id of MODEL_ORDER) expect(Model.parse(id)).toEqual({ providerID, modelID: id })
      expect(Model.name(catalog, providerID, APEX_MODEL_ID)).toBe("Orren 2")
      expect(Model.get(catalog, providerID, CORE_MODEL_ID)).toBeUndefined()
      expect(Model.get(catalog, providerID, APEX_MODEL_ID)?.capabilities.input.video).toBe(true)
      for (const id of ["Orren-1-core", "Orren-1-apex", "glm-5.3-flash", "z-ai/glm-5.3-flash", "muse/muse-spark-1.3-contributor"])
        expect(Model.get(catalog, providerID, id)).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env.CORLETH_CODE_INVOKED
      else process.env.CORLETH_CODE_INVOKED = previous
    }
  })
})
