import { expect, test } from "bun:test"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import type { Provider } from "../../../src/provider/provider"
import {
  DEEPSEEK_MODEL_ID,
  defaultVariant,
  groupedModels,
  parseCorlethModel,
  reasoningTitle,
} from "@opencode-ai/core/kilocode/corleth/models"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"
import { confidentialModelOf, isConfidentialModel, isE2eeModelId } from "../../../src/kilocode/corleth/tee/client"
test("preview is offered only when authorized and preserves its public identity", async () => {
  const row = {
    id: DEEPSEEK_MODEL_ID,
    name: "DeepSeek V4.1 Flash",
    enabled: true,
    context_window: 262144,
    reasoning_levels: ["low", "high", "max"],
    capabilities: { reasoning: true, tool_calling: true, attachments: true, input: ["text", "image"] },
  }
  const provider = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
    Response.json({ data: [row] })) as unknown as typeof fetch)
  expect(Object.keys(provider.models)).toEqual([DEEPSEEK_MODEL_ID])
  const model = provider.models[DEEPSEEK_MODEL_ID] as unknown as Provider.Model
  expect(model.name).toBe("DeepSeek V4.1 Flash")
  expect(model.limit.context).toBe(262144)
  expect(model.capabilities.input.image).toBe(true)
  expect(model.capabilities.input.video).toBe(false)
  expect(Object.keys(model.variants ?? {})).toEqual(["default", "low", "high", "max"])
  expect(model.variants?.default).toEqual({})
  for (const level of ["low", "high", "max"]) expect(model.variants?.[level]).toEqual({ reasoningEffort: level })
  expect(parseCorlethModel(DEEPSEEK_MODEL_ID)?.modelID).toBe(DEEPSEEK_MODEL_ID)
  expect(groupedModels([{ modelID: DEEPSEEK_MODEL_ID }])[0].category).toBe("External models")
  const denied = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
    Response.json({ data: [{ ...row, enabled: false }] })) as unknown as typeof fetch)
  expect(denied.models[DEEPSEEK_MODEL_ID]).toBeUndefined()
  expect((await authorizedHostedProvider(undefined)).models[DEEPSEEK_MODEL_ID]).toBeUndefined()
})
test("DeepSeek follows the account-selected context from the server catalog", async () => {
  for (const [context, expected] of [
    [262144, 262144],
    [1048576, 1048576],
    [undefined, 100000],
  ] as const) {
    const provider = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
      Response.json({
        data: [{ id: DEEPSEEK_MODEL_ID, enabled: true, context_window: context }],
      })) as unknown as typeof fetch)
    expect(provider.models[DEEPSEEK_MODEL_ID].limit.context).toBe(expected)
    expect(provider.models[DEEPSEEK_MODEL_ID].limit.output).toBe(32768)
  }
})
test("/e2ee and /ultrafast are gone: DeepSeek offers only plain reasoning levels", () => {
  expect(reasoningTitle(DEEPSEEK_MODEL_ID, "high-e2ee")).toBe("High-e2ee")
  expect(defaultVariant(["low", "high", "max"])).toBe("max")
  const builtIn = hostedProviderDefinition({}).models[DEEPSEEK_MODEL_ID]
  expect(Object.keys(builtIn.variants)).toEqual(["low", "high", "max"])
  expect(JSON.stringify(builtIn.variants)).not.toMatch(/e2ee|ultrafast/)
})
test("an -e2ee model is always treated as end-to-end encrypted, even without the catalog flag", async () => {
  const id = "fixture-model-e2ee"
  const rows = [
    { id, enabled: true },
    { id: "fixture-model", enabled: true },
  ]
  const provider = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
    Response.json({ data: rows })) as unknown as typeof fetch)
  expect(Object.keys(provider.models)).toEqual([id, "fixture-model"])
  expect(isE2eeModelId(id)).toBe(true)
  expect(isConfidentialModel(id)).toBe(true)
  expect(isConfidentialModel("fixture-model")).toBe(false)
  expect(confidentialModelOf(JSON.stringify({ model: id, messages: [] }))).toBe(id)
  expect(confidentialModelOf(JSON.stringify({ model: "fixture-model", messages: [] }))).toBeUndefined()
})
