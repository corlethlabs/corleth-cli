import { expect, test } from "bun:test"
import { createServer } from "node:http"
import { once } from "node:events"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { createOpenAI } from "@ai-sdk/openai"
import { jsonSchema, stepCountIs, streamText, tool } from "ai"

const sse = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n"
const usage = {
  prompt_tokens: 30,
  completion_tokens: 20,
  total_tokens: 50,
  prompt_tokens_details: { cached_tokens: 0 },
  completion_tokens_details: { reasoning_tokens: 5 },
}
const responsesUsage = {
  input_tokens: 30,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 20,
  output_tokens_details: { reasoning_tokens: 5 },
}

type Body = {
  model: string
  reasoning_effort?: string
  messages?: { role: string; reasoning_content?: string; tool_call_id?: string }[]
  input?: { type?: string; call_id?: string }[]
}

function chat(body: Body, round: number) {
  const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    sse({
      id: "chatcmpl-fixture" + round,
      object: "chat.completion.chunk",
      created: 1,
      model: body.model,
      choices: [{ index: 0, delta, finish_reason: null }],
      ...extra,
    })
  const finish = (reason: string) =>
    sse({
      id: "chatcmpl-fixture" + round,
      object: "chat.completion.chunk",
      created: 1,
      model: body.model,
      choices: [{ index: 0, delta: {}, finish_reason: reason }],
      usage,
    })
  if (round === 1)
    return [
      chunk({ role: "assistant", reasoning_content: "Check the file." }),
      chunk({
        tool_calls: [
          { index: 0, id: "call_1", type: "function", function: { name: "save_file", arguments: '{"content":' } },
        ],
      }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '"hello"}' } }] }),
      finish("tool_calls") + "data: [DONE]\n\n",
    ]
  return [chunk({ role: "assistant", content: "Saved." }), finish("stop") + "data: [DONE]\n\n"]
}

function responses(body: Body, round: number) {
  const created = sse({
    type: "response.created",
    response: { id: "resp_fixture" + round, created_at: 1, model: body.model },
  })
  const completed = sse({ type: "response.completed", response: { usage: responsesUsage } })
  if (round === 1) {
    const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "save_file" }
    return [
      created +
        sse({ type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1" } }) +
        sse({ type: "response.reasoning_summary_part.added", item_id: "rs_1", summary_index: 0 }) +
        sse({
          type: "response.reasoning_summary_text.delta",
          item_id: "rs_1",
          summary_index: 0,
          delta: "Check the file.",
        }) +
        sse({ type: "response.reasoning_summary_part.done", item_id: "rs_1", summary_index: 0 }) +
        sse({ type: "response.output_item.done", output_index: 0, item: { type: "reasoning", id: "rs_1" } }) +
        sse({ type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } }),
      sse({ type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '{"content":' }),
      sse({ type: "response.function_call_arguments.delta", item_id: "fc_1", output_index: 1, delta: '"hello"}' }),
      sse({
        type: "response.output_item.done",
        output_index: 1,
        item: { ...call, arguments: '{"content":"hello"}', status: "completed" },
      }) + completed,
    ]
  }
  return [
    created +
      sse({ type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } }) +
      sse({ type: "response.output_text.delta", item_id: "msg_1", delta: "Saved." }) +
      sse({ type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1" } }) +
      completed,
  ]
}

for (const protocol of ["chat", "responses"] as const) {
  test(`${protocol}: real SDK receives reasoning, executes a tool and continues`, async () => {
    let rounds = 0
    let executions = 0
    const server = createServer(async (req, res) => {
      try {
        let raw = ""
        for await (const chunk of req) raw += chunk
        const body: Body = JSON.parse(raw)
        rounds++
        if (protocol === "chat") expect(body.reasoning_effort).toBe("low")
        if (rounds === 2) {
          if (protocol === "chat") {
            expect(body.messages?.find((m) => m.role === "assistant")?.reasoning_content).toBe("Check the file.")
            expect(body.messages?.at(-1)?.tool_call_id).toBe("call_1")
          } else expect(body.input?.at(-1)).toMatchObject({ type: "function_call_output", call_id: "call_1" })
        }
        const events = protocol === "chat" ? chat(body, rounds) : responses(body, rounds)
        res.writeHead(200, { "content-type": "text/event-stream" })
        res.write(": heartbeat\n\n")
        for (const [index, event] of events.entries()) {
          if (index === 2 && rounds === 1) await Bun.sleep(20)
          res.write(event)
        }
        res.end()
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: { message: String(err) } }))
      }
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("Missing loopback address")
    const url = `http://127.0.0.1:${address.port}/v1`
    try {
      const model =
        protocol === "chat"
          ? createOpenAICompatible({ name: "corleth", baseURL: url, apiKey: "synthetic" }).chatModel(
              "deepseek-v4.1-flash-1017",
            )
          : createOpenAI({ baseURL: url, apiKey: "synthetic" }).responses("deepseek-v4.1-flash-1017")
      const result = streamText({
        model,
        prompt: "Make a file",
        providerOptions: protocol === "chat" ? { corleth: { reasoningEffort: "low" } } : { openai: { store: false } },
        tools: {
          save_file: tool({
            inputSchema: jsonSchema<{ content: string }>({
              type: "object",
              properties: { content: { type: "string" } },
              required: ["content"],
              additionalProperties: false,
            }),
            execute: async (input) => {
              executions++
              expect(input.content).toBe("hello")
              return "Saved"
            },
          }),
        },
        stopWhen: stepCountIs(2),
        maxRetries: 0,
      })
      const parts = []
      for await (const part of result.fullStream) parts.push(part)
      expect(parts.filter((p) => p.type === "error")).toEqual([])
      expect(parts.some((p) => p.type === "reasoning-delta")).toBe(true)
      expect(parts.some((p) => p.type === "tool-input-delta")).toBe(true)
      expect(await result.text).toBe("Saved.")
      expect(executions).toBe(1)
      expect(rounds).toBe(2)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
}
