import { describe, expect, test } from "bun:test"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { generateText, type ModelMessage } from "ai"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { APEX_MODEL_ID } from "@opencode-ai/core/kilocode/corleth/models"
import { hostedProviderDefinition, PRODUCT_ID } from "@/kilocode/corleth"
import type { Provider } from "@/provider/provider"
import * as transform from "@/provider/transform"

const model = {
  ...hostedProviderDefinition().models[APEX_MODEL_ID],
  id: ModelV2.ID.make(APEX_MODEL_ID),
  providerID: ProviderV2.ID.make(PRODUCT_ID),
} satisfies Provider.Model

describe("Orren Apex tool transport", () => {
  test.each([
    ["Synthetic reasoning before a tool", undefined, 32_768],
    ["", undefined, 32_768],
    ["Synthetic reasoning with the maximum allowance", 32_768, 32_768],
    ["Synthetic reasoning with a stale oversized allowance", 131_072, 32_768],
  ] as const)("replays reasoning through the actual CLI transform and SDK (%s)", async (reasoning, cap, allowance) => {
    const input: ModelMessage[] = [
      { role: "user", content: "Read the synthetic file" },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: reasoning },
          { type: "tool-call", toolCallId: "call_synthetic", toolName: "read", input: {} },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_synthetic",
            toolName: "read",
            output: { type: "text", value: "Synthetic file content" },
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Synthetic second thought" },
          { type: "text", text: "File received" },
        ],
      },
      { role: "user", content: "Summarize it" },
    ]
    const before = JSON.stringify(input)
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
          model: APEX_MODEL_ID,
          choices: [{ index: 0, message: { role: "assistant", content: "Synthetic summary" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 20, completion_tokens: 3 },
        })
      },
    })
    const output = await generateText({
      model: client.chatModel(APEX_MODEL_ID),
      messages: transform.message(input, model, model.options),
      providerOptions: transform.providerOptions(model, model.options),
      maxOutputTokens: transform.maxOutputTokensForRequest({
        model,
        options: model.options,
        maxOutputTokens: transform.maxOutputTokens(model, cap),
      }),
      maxRetries: 0,
    })
    expect(output.text).toBe("Synthetic summary")
    expect(sent).toHaveLength(1)
    expect(sent.at(0)).toMatchObject({
      model: APEX_MODEL_ID,
      reasoning_effort: "default",
      max_tokens: allowance,
      messages: [
        { role: "user", content: "Read the synthetic file" },
        {
          role: "assistant",
          reasoning_content: reasoning,
          tool_calls: [{ id: "call_synthetic", type: "function", function: { name: "read", arguments: "{}" } }],
        },
        { role: "tool", tool_call_id: "call_synthetic", content: "Synthetic file content" },
        { role: "assistant", reasoning_content: "Synthetic second thought", content: "File received" },
        { role: "user", content: "Summarize it" },
      ],
    })
    expect(JSON.stringify(input)).toBe(before)
    expect(transform.variants(model)).toEqual({ default: { reasoningEffort: "default" } })
  })
})
