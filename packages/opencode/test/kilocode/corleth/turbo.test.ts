import { expect, test } from "bun:test"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import {
  TURBO_MODEL_ID,
  TURBO_FAST_MODEL_ID,
  ORREN3_IDS,
  ORREN3_MAX_MODEL_ID,
  defaultVariant,
} from "@opencode-ai/core/kilocode/corleth/models"
test("Turbo is opt-in and exposes only public reasoning levels", () => {
  expect(hostedProviderDefinition().models[TURBO_MODEL_ID]).toBeUndefined()
  for (const id of ORREN3_IDS) {
    if (id.endsWith(":fast")) {
      expect(hostedProviderDefinition({}, false, false, true).models[id]).toBeUndefined()
      continue
    }
    const model = hostedProviderDefinition({}, false, false, true).models[id]
    expect(model.limit.context).toBe(262144)
    expect(Object.keys(model.variants)).toEqual(["low", "high"])
    expect(defaultVariant(Object.keys(model.variants))).toBe("high")
    expect(model.capabilities.input.image).toBe(true)
  }
  expect(hostedProviderDefinition({}, false, false, true).models[ORREN3_MAX_MODEL_ID + ":fast"]).toBeUndefined()
})
test("authenticated catalog applies account context and never invents access", async () => {
  for (const context of [262144, 1048576]) {
    const provider = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, async () =>
      Response.json({
        data: [TURBO_MODEL_ID, TURBO_FAST_MODEL_ID].map((id) => ({ id, enabled: true, context_window: context })),
      }),
    )
    expect(provider.models[TURBO_MODEL_ID].limit.context).toBe(context)
  }
  const provider = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, async () =>
    Response.json({ data: [] }),
  )
  expect(provider.models[TURBO_MODEL_ID]).toBeUndefined()
  const max = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, async () =>
    Response.json({ data: [{ id: ORREN3_MAX_MODEL_ID, enabled: true, context_window: 1000000 }] }),
  )
  expect(max.models[ORREN3_MAX_MODEL_ID].limit.context).toBe(1000000)
  expect(Object.keys(max.models)).toEqual([ORREN3_MAX_MODEL_ID])
})
