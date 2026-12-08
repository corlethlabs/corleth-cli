import { describe, expect, test } from "bun:test"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { streamText } from "ai"
import { Effect } from "effect"
import { adapterState, toLLMEvents } from "@/session/llm/ai-sdk"
import { KiloSessionProcessor } from "@/kilocode/session/processor"
import { PRODUCT_ID, PRODUCT_MODEL_ID } from "@/kilocode/corleth"

describe("Core incomplete-response diagnosis through the actual SDK and event adapter", () => {
  test.each([
    [undefined, false],
    ["length", false],
    ["stop", false],
  ] as const)("distinguishes finish=%s from an interrupted reasoning-only response", async (finish, replayable) => {
    const chunk = (delta: Record<string, string>, reason: string | undefined) =>
      `data: ${JSON.stringify({
        id: "chatcmpl_synthetic",
        object: "chat.completion.chunk",
        created: 0,
        model: PRODUCT_MODEL_ID,
        choices: [{ index: 0, delta, finish_reason: reason ?? null }],
      })}\n\n`
    const client = createOpenAICompatible({
      name: PRODUCT_ID,
      baseURL: "http://127.0.0.1/v1",
      apiKey: "synthetic",
      fetch: async () =>
        new Response(
          chunk({ reasoning_content: "Synthetic reasoning" }, undefined) + chunk({}, finish) + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        ),
    })
    const result = streamText({
      model: client.chatModel(PRODUCT_MODEL_ID),
      messages: [{ role: "user", content: "Synthetic diagnostic" }],
      maxRetries: 0,
    })
    const state = adapterState()
    const attempt = KiloSessionProcessor.attempt()
    for await (const event of result.fullStream) {
      for (const value of await Effect.runPromise(toLLMEvents(state, event)))
        KiloSessionProcessor.observe(attempt, value)
    }
    expect(attempt.reasoning).toBe(true)
    expect(attempt.text).toBe(false)
    expect(attempt.finish).toBe(finish ?? "other")
    expect(KiloSessionProcessor.replayable(attempt)).toBe(replayable)
  })
})
