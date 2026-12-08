import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createServer } from "node:http"
import { streamText } from "ai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { Effect, Layer } from "effect"
import { hostedProviderDefinition, PRODUCT_ID } from "@/kilocode/corleth"
import { KiloLLM } from "@/kilocode/session/llm"
import { KiloSessionProcessor } from "@/kilocode/session/processor"
import * as LLMAISDK from "@/session/llm/ai-sdk"
import { testEffect } from "../../lib/effect"

const invoked = process.env.CORLETH_CODE_INVOKED
beforeEach(() => {
  process.env.CORLETH_CODE_INVOKED = "1"
})
afterEach(() => {
  if (invoked === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = invoked
})

describe("hosted stream timeout policy", () => {
  test("omits only the duplicate model-event timer, including prepared overrides", () => {
    for (const options of [{}, { chunkTimeout: 15_000 }]) {
      expect(KiloLLM.timeout({ providerID: PRODUCT_ID, options, fallback: { chunkTimeout: 45_000 } })).toEqual({})
    }
    expect(hostedProviderDefinition().options).toMatchObject({
      timeout: false,
      headerTimeout: 45_000,
      chunkTimeout: 45_000,
    })
  })

  test("retains the SDK timer for other providers", () => {
    expect(KiloLLM.timeout({ providerID: "other", options: { chunkTimeout: 15_000 } })).toEqual({
      timeout: { chunkMs: 15_000 },
    })
  })

  test("retains the SDK timer outside the Corleth product", () => {
    process.env.CORLETH_CODE_INVOKED = "0"
    expect(KiloLLM.timeout({ providerID: PRODUCT_ID, options: {}, fallback: { chunkTimeout: 45_000 } })).toEqual({
      timeout: { chunkMs: 45_000 },
    })
  })
})

const it = testEffect(Layer.empty)

for (const legacy of [true, false]) {
  it.live(legacy ? "control reproduces the heartbeat-blind abort" : "heartbeats survive delayed model output", () =>
    Effect.gen(function* () {
      let heartbeats = 0
      let calls = 0
      const server = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const server = createServer((_, res) => {
            calls++
            res.writeHead(200, { "content-type": "text/event-stream" })
            res.flushHeaders()
            const heartbeat = setInterval(() => {
              heartbeats++
              res.write(': {"queue_status":"running","position":0}\n\n')
            }, 20)
            const completion = setTimeout(() => {
              res.end(
                'data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":75000,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
              )
            }, 600)
            res.once("close", () => {
              clearInterval(heartbeat)
              clearTimeout(completion)
            })
          })
          const ready = Promise.withResolvers<void>()
          server.once("error", ready.reject)
          server.listen(0, "127.0.0.1", ready.resolve)
          await ready.promise
          return server
        }),
        (server) =>
          Effect.sync(() => {
            server.closeAllConnections()
            server.close()
          }),
      )
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Fixture did not bind")
      const provider = createOpenAICompatible({
        name: PRODUCT_ID,
        baseURL: `http://127.0.0.1:${address.port}/v1`,
        apiKey: "synthetic",
      })
      const result = streamText({
        model: provider.chatModel("Orren-1-core"),
        messages: [{ role: "user", content: "Synthetic delayed response" }],
        ...KiloLLM.timeout({
          providerID: legacy ? undefined : PRODUCT_ID,
          options: {},
          fallback: { chunkTimeout: 150 },
        }),
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(5_000),
      })
      const events = yield* Effect.promise(async () => Array.fromAsync(result.fullStream))
      const state = LLMAISDK.adapterState()
      const attempt = KiloSessionProcessor.attempt()
      for (const event of events) {
        for (const part of yield* LLMAISDK.toLLMEvents(state, event)) KiloSessionProcessor.observe(attempt, part)
      }
      expect(calls).toBe(1)
      expect(heartbeats).toBeGreaterThan(0)
      expect(events.some((event) => event.type === "abort")).toBe(legacy)
      expect(KiloSessionProcessor.replayable(attempt)).toBe(legacy)
      expect(attempt.finished).toBe(!legacy)
      expect(attempt.text).toBe(!legacy)
      if (!legacy) {
        expect(attempt.finish).toBe("stop")
        expect(
          events
            .filter((event) => event.type === "text-delta")
            .map((event) => event.text)
            .join(""),
        ).toBe("OK")
      }
    }),
  )
}
