import { describe, expect, test } from "bun:test"
import { APICallError, streamText } from "ai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { MessageV2 } from "@/session/message-v2"
import { SessionRetry } from "@/session/retry"
import { corlethErrors } from "@/kilocode/corleth/errors"

const providerID = ProviderV2.ID.make("corleth-labs")
const chunk = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n"
const message = "Orren Apex is temporarily unavailable. Please retry later."

async function failure(code: string, status: number, streamed: boolean, prefix = "", extra = {}) {
  const envelope = { error: { code, message, type: "server_error", ...extra } }
  const client = createOpenAICompatible({
    name: "corleth-labs",
    baseURL: "http://127.0.0.1/synthetic",
    apiKey: "synthetic",
    metadataExtractor: corlethErrors,
    fetch: async () =>
      streamed
        ? new Response(": keep-alive\n\n" + prefix + chunk(envelope) + "data: [DONE]\n\n", {
            headers: { "content-type": "text/event-stream" },
          })
        : Response.json(envelope, { status, headers: { "retry-after": "60" } }),
  })
  const output = streamText({
    model: client.chatModel("corleth-labs/orren-1-apex"),
    prompt: "Synthetic diagnostic",
    maxRetries: 0,
    onError: () => undefined,
  })
  const errors: unknown[] = []
  try {
    for await (const part of output.fullStream) if (part.type === "error") errors.push(part.error)
  } catch (error) {
    errors.push(error)
  }
  expect(errors).toHaveLength(1)
  expect(APICallError.isInstance(errors[0])).toBe(true)
  return MessageV2.fromError(errors[0], { providerID })
}

describe("Corleth transient stream errors through the real SDK and retry policy", () => {
  test.each([
    ["model_unavailable", 503],
    ["model_busy", 429],
    ["model_error", 502],
    ["model_timeout", 504],
    ["queue_full", 429],
    ["apex_pricing_unavailable", 503],
  ] as const)("keeps HTTP/SSE retry behavior equal for %s", async (code, status) => {
    for (const streamed of [false, true]) {
      const error = await failure(code, status, streamed, "", { status, retry_after: 60, retryable: true })
      expect(error.name).toBe("APIError")
      expect(error.data).toMatchObject({ message, statusCode: status, isRetryable: true })
      expect(SessionRetry.retryable(error, providerID)).toBeDefined()
      if (error.name !== "APIError") throw new Error("Expected API error")
      expect(SessionRetry.delay(1, error)).toBe(60_000)
    }
  })

  test("recovers from the previously published gateway's code-only error", async () => {
    const error = await failure("model_unavailable", 503, true)
    expect(SessionRetry.retryable(error, providerID)).toBeDefined()
  })

  test.each([
    { content: "Partial answer" },
    {
      tool_calls: [
        { index: 0, id: "call_synthetic", type: "function", function: { name: "read_file", arguments: "{}" } },
      ],
    },
    { function_call: { name: "read_file", arguments: "{}" } },
  ])("never replays after delivered text or tool output (%j)", async (delta) => {
    const prefix = chunk({ choices: [{ index: 0, delta }] })
    const error = await failure("model_unavailable", 503, true, prefix, { status: 503, retryable: true })
    expect(error.name).toBe("APIError")
    expect(error.data).toMatchObject({ isRetryable: false })
    expect(SessionRetry.retryable(error, providerID)).toBeUndefined()
  })

  test("honors the gateway's explicit no-replay verdict even without visible output", async () => {
    const error = await failure("model_error", 502, true, "", { status: 502, retryable: false })
    expect(SessionRetry.retryable(error, providerID)).toBeUndefined()
  })

  test.each([
    ["content_filter", 403],
    ["apex_credits_exhausted", 402],
  ] as const)("does not turn %s into a retry even with misleading transient metadata", async (code, status) => {
    const error = await failure(code, status, true, "", { status: 503, retryable: true, retry_after: 60 })
    expect(error.data).toMatchObject({ statusCode: status, isRetryable: false })
    expect(SessionRetry.retryable(error, providerID)).toBeUndefined()
  })

  test("does not carry the output flag between streams", async () => {
    const first = corlethErrors.createStreamExtractor()
    first.processChunk({ choices: [{ delta: { content: "Synthetic answer" } }] })
    const second = corlethErrors.createStreamExtractor()
    try {
      second.processChunk({ error: { code: "model_unavailable", message } })
      throw new Error("Expected typed error")
    } catch (error) {
      expect(APICallError.isInstance(error)).toBe(true)
      if (!APICallError.isInstance(error)) throw error
      expect(error.isRetryable).toBe(true)
    }
  })
})
