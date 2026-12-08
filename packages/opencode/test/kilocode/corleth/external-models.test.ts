import { describe, expect, test } from "bun:test"
import {
  defaultVariant,
  modelPrivacy,
  modes,
  MUSE_MODEL_ID,
  reasoningTitle,
} from "@opencode-ai/core/kilocode/corleth/models"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import type { Provider } from "../../../src/provider/provider"

const catalog = () =>
  authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
    Response.json({
      data: [
        { id: "deepseek-v4.1-flash-1017", enabled: true, reasoning_levels: ["none", "low", "high", "max"] },
        { id: "fixture-levels", enabled: true, reasoning_levels: ["minimal", "low", "medium", "high", "xhigh", "max"] },
        { id: "fixture-fixed", enabled: true },
      ],
    })) as unknown as typeof fetch)

describe("Corleth external models", () => {
  test("CLI flags accept every catalog mode and models default to the gateway's reasoning", async () => {
    for (const model of Object.values((await catalog()).models) as unknown as Provider.Model[]) {
      const variants = Object.keys(model.variants ?? {})
      for (const variant of variants) expect(modes as readonly string[]).toContain(variant)
      expect(defaultVariant(variants)).toBe("default")
      expect(model.variants?.default).toEqual({})
      expect(model.options).toEqual({})
    }
  })
  test("clearly discloses full retention and existing session history", () => {
    expect(modelPrivacy(MUSE_MODEL_ID)?.summary).toBe("Full data retention")
    expect(modelPrivacy(MUSE_MODEL_ID)?.retained).toBe(true)
    expect(modelPrivacy(MUSE_MODEL_ID)?.notice).toContain("including earlier messages")
    expect(modelPrivacy(MUSE_MODEL_ID)?.notice).toContain("training")
    expect(modelPrivacy("z-ai/glm-5.3-flash")).toBeUndefined()
    expect(modelPrivacy("orren-1")).toBeUndefined()
  })
  test("keeps Muse reasoning levels and removes the retired GLM model", () => {
    expect(reasoningTitle(MUSE_MODEL_ID, "low")).not.toContain("no thinking")
    expect(reasoningTitle("Orren-1-core", "low")).toBe("Low")
    expect(defaultVariant(["low", "medium", "high", "xhigh"])).toBe("xhigh")
    expect(defaultVariant(["default"])).toBe("default")
    expect(defaultVariant(["default", "max"])).toBe("default")
    expect(defaultVariant([])).toBeUndefined()
    const models = hostedProviderDefinition().models
    expect(models[MUSE_MODEL_ID]).toBeUndefined()
    expect(models["z-ai/glm-5.3-flash"]).toBeUndefined()
    expect(defaultVariant(["low", "high", "max"])).toBe("max")
  })
  test("all model variants show only the reasoning name", async () => {
    for (const model of Object.values((await catalog()).models) as unknown as Provider.Model[]) {
      for (const variant of Object.keys(model.variants ?? {})) {
        expect(reasoningTitle(model.id, variant)).toMatch(/^(Default|Off|Minimal|Low|Medium|High|XHigh|Max)$/)
      }
    }
  })
})
