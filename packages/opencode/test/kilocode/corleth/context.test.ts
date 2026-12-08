import { afterEach, describe, expect, test } from "bun:test"
import { hostedProviderDefinition, PRODUCT_MODEL_ID } from "../../../src/kilocode/corleth"
import {
  automaticCompaction,
  contextMode,
  hostedCompaction,
  setContextMode,
} from "../../../src/kilocode/corleth/context"
import { isOverflow, usable } from "../../../src/session/overflow"
import type { Provider } from "../../../src/provider/provider"
import { APEX_MODEL_ID } from "@opencode-ai/core/kilocode/corleth/models"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import { KiloLLM } from "../../../src/kilocode/session/llm"
import { ProviderTransform } from "../../../src/provider/transform"

afterEach(() => setContextMode("auto"))

const catalog = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
  Response.json({
    data: [
      {
        id: PRODUCT_MODEL_ID,
        enabled: true,
        context_window: 262_144,
        max_input_tokens: 262_144,
        max_output_tokens: 32_768,
      },
      {
        id: "fixture-large-context",
        enabled: true,
        context_window: 524_288,
        max_input_tokens: 524_288,
        max_output_tokens: 32_768,
      },
    ],
  })) as unknown as typeof fetch)

describe("hosted context controls", () => {
  const model = catalog.models[PRODUCT_MODEL_ID] as unknown as Provider.Model
  const cfg = { compaction: hostedCompaction }
  test.each([
    [PRODUCT_MODEL_ID, 262_144, 32_768, 32_768, 225_280],
    ["fixture-large-context", 524_288, 32_768, 32_768, 487_424],
  ] as const)(
    "reserves the default output allowance inside %s's advertised window",
    (id, context, allowance, maximum, threshold) => {
      const model = catalog.models[id] as unknown as Provider.Model
      const output = ProviderTransform.maxOutputTokens(model)
      expect(model.limit).toEqual({ context, input: context, output: maximum })
      expect(output).toBe(allowance)
      expect(usable({ cfg, model })).toBe(threshold)
      expect(threshold + output + 4096).toBe(context)
      const tokens = (total: number) => ({ total, input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
      expect(isOverflow({ cfg, model, tokens: tokens(threshold - 1) })).toBe(false)
      expect(isOverflow({ cfg, model, tokens: tokens(threshold) })).toBe(true)
      expect(usable({ cfg: { compaction: { reserved: 1000 } }, model })).toBe(context - output)
      const cap = (reported: number) =>
        KiloLLM.capOutputTokens({
          model,
          configured: output,
          reported,
          messages: [{ role: "user", content: "Synthetic context-budget check" }],
          tools: {},
        })
      expect(cap(threshold)).toBe(output)
      expect(cap(context - 16_384)).toBe(14_336)
      expect(context - 16_384 + cap(context - 16_384)! + 2048).toBe(context)
    },
  )
  test("clamps an increased Apex output allowance to the current model maximum", () => {
    const model = hostedProviderDefinition().models[APEX_MODEL_ID] as Provider.Model
    expect(ProviderTransform.maxOutputTokens(model, 131_072)).toBe(32_768)
    expect(ProviderTransform.maxOutputTokens(model, 500_000)).toBe(32_768)
    expect(ProviderTransform.maxOutputTokens(model, 4096)).toBe(4096)
    expect(usable({ cfg, model, outputTokenMax: 131_072 })).toBe(225_280)
    expect(225_280 + 32_768 + 4096).toBe(model.limit.context)
  })
  test("keeps the full model window with only a small extra margin for compaction", () => {
    expect(model.limit).toEqual({ context: 262_144, input: 262_144, output: 32_768 })
    expect(usable({ cfg, model })).toBe(225_280)
    expect(hostedCompaction.preserve_recent_tokens).toBe(32_768)
    expect(hostedCompaction.prune).toBe(false)
    const tokens = (total: number) => ({ total, input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
    expect(isOverflow({ cfg, model, tokens: tokens(225_279) })).toBe(false)
    expect(isOverflow({ cfg, model, tokens: tokens(225_280) })).toBe(true)
  })
  test("manual mode disables threshold compaction without changing context or reasoning", () => {
    expect(setContextMode("manual")).toBe("manual")
    expect(contextMode()).toBe("manual")
    expect(automaticCompaction(true)).toBe(false)
    expect(
      isOverflow({
        cfg,
        model,
        tokens: { total: 110000, input: 110000, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      }),
    ).toBe(false)
    expect(model.limit.context).toBe(262144)
    expect(Object.keys(model.variants ?? {})).toEqual(["default"])
    expect(setContextMode("auto")).toBe("auto")
    expect(automaticCompaction()).toBe(true)
  })
  test("custom compaction reserves cannot accidentally remove the output allowance", () => {
    expect(usable({ cfg: { compaction: { reserved: 1000 } }, model })).toBe(229376)
    expect(usable({ cfg: { compaction: { reserved: 40000 } }, model })).toBe(222144)
  })
})
