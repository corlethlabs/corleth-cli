import { describe, expect, test } from "bun:test"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { generateText } from "ai"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { PRODUCT_ID, PRODUCT_MODEL_ID } from "@/kilocode/corleth"
import { authorizedHostedProvider } from "@/kilocode/corleth/catalog"
import type { Provider } from "@/provider/provider"
import * as transform from "@/provider/transform"

const catalog = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
  Response.json({
    data: [
      {
        id: PRODUCT_MODEL_ID,
        enabled: true,
        context_window: 262_144,
        max_output_tokens: 32_768,
        reasoning_levels: ["none", "low", "high", "max"],
        capabilities: { reasoning: true, tool_calling: true },
      },
      {
        id: "fixture-fixed",
        enabled: true,
        context_window: 524_288,
        max_output_tokens: 32_768,
        capabilities: { reasoning: true, tool_calling: true },
      },
    ],
  })) as unknown as typeof fetch)

describe("hosted reasoning-mode transport", () => {
  test.each([PRODUCT_MODEL_ID, "fixture-fixed"])(
    "sends the 32k reply ceiling and leaves sampling defaults and default reasoning to the gateway (%s)",
    async (id) => {
      const model = {
        ...(catalog.models[id] as unknown as Provider.Model),
        id: ModelV2.ID.make(id),
        providerID: ProviderV2.ID.make(PRODUCT_ID),
      }
      const sent: Record<string, unknown>[] = []
      const client = createOpenAICompatible({
        name: PRODUCT_ID,
        baseURL: "http://127.0.0.1/v1",
        apiKey: "synthetic",
        fetch: async (_url, init) => {
          sent.push(JSON.parse(String(init?.body)))
          return Response.json({
            id: "chatcmpl_synthetic",
            object: "chat.completion",
            created: 0,
            model: id,
            choices: [{ index: 0, message: { role: "assistant", content: "Synthetic answer" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 20, completion_tokens: 3 },
          })
        },
      })
      const options = { ...model.options, ...model.variants?.default }
      const output = await generateText({
        model: client.chatModel(id),
        messages: [{ role: "user", content: "Synthetic profile check" }],
        temperature: transform.temperature(model),
        topP: transform.topP(model),
        topK: transform.topK(model),
        providerOptions: transform.providerOptions(model, options),
        maxOutputTokens: transform.maxOutputTokensForRequest({
          model,
          options,
          maxOutputTokens: transform.maxOutputTokens(model),
        }),
        maxRetries: 0,
      })
      expect(output.text).toBe("Synthetic answer")
      expect(sent).toHaveLength(1)
      expect(sent.at(0)).toMatchObject({ model: id, max_tokens: 32_768 })
      expect(sent.at(0)).not.toHaveProperty("reasoning_effort")
      for (const field of ["temperature", "top_p", "top_k", "presence_penalty", "repetition_penalty"])
        expect(sent.at(0)).not.toHaveProperty(field)
    },
  )
})
