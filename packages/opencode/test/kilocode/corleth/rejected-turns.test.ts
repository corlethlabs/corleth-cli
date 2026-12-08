import { describe, expect, test } from "bun:test"
import { APICallError, streamText } from "ai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { MessageV2 } from "@/session/message-v2"
import { SessionID, MessageID, PartID } from "@/session/schema"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import type { Provider } from "@/provider/provider"
import { context } from "@/kilocode/corleth/rejected-turns"
import { SessionRetry } from "@/session/retry"
import { corlethErrors } from "@/kilocode/corleth/errors"

const sessionID = SessionID.make("session")
const providerID = ProviderV2.ID.make("corleth-labs")
const modelID = ModelV2.ID.make("orren-1")
const model = {
  id: modelID,
  providerID,
  name: "Orren Core",
  api: { id: modelID, npm: "@ai-sdk/openai-compatible", url: "http://127.0.0.1" },
  capabilities: {
    temperature: true,
    reasoning: true,
    attachment: true,
    toolcall: true,
    input: { text: true, image: true, audio: false, video: false, pdf: false },
    output: { text: true, image: false, audio: false, video: false, pdf: false },
    interleaved: false,
  },
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 131072, output: 4096 },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-09-11",
} satisfies Provider.Model

function user(id: string, text: string): MessageV2.WithParts {
  const messageID = MessageID.make(id)
  return {
    info: {
      id: messageID,
      sessionID,
      role: "user",
      time: { created: 0 },
      agent: "build",
      model: { providerID, modelID },
    },
    parts: [{ id: PartID.make("prt-" + id), messageID, sessionID, type: "text", text }],
  }
}
function assistant(id: string, parent: string, error?: MessageV2.Assistant["error"]): MessageV2.WithParts {
  const messageID = MessageID.make(id)
  return {
    info: {
      id: messageID,
      parentID: MessageID.make(parent),
      sessionID,
      role: "assistant",
      time: { created: 0 },
      providerID,
      modelID,
      agent: "build",
      mode: "build",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      error,
    },
    parts: [{ id: PartID.make("prt-" + id), messageID, sessionID, type: "text", text: "synthetic answer" }],
  }
}
function failure(code: string, streamed = false) {
  const body = { error: { code, message: "Synthetic rejection", type: "invalid_request_error" } }
  return MessageV2.fromError(
    streamed
      ? body
      : new APICallError({
          message: body.error.message,
          url: "http://127.0.0.1/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 403,
          responseBody: JSON.stringify(body),
          isRetryable: false,
        }),
    { providerID },
  )
}

describe("Corleth rejected-turn context", () => {
  test("preserves rejection codes through the actual SDK streaming adapter", async () => {
    const client = createOpenAICompatible({
      name: "corleth-labs",
      baseURL: "http://127.0.0.1/v1",
      apiKey: "synthetic",
      metadataExtractor: corlethErrors,
      fetch: async () =>
        new Response(
          'data: {"error":{"code":"content_filter","message":"Input was rejected","type":"invalid_request_error"}}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
    })
    const result = streamText({
      model: client.chatModel("orren-1"),
      prompt: "synthetic",
      maxRetries: 0,
      onError: () => undefined,
    })
    const errors = []
    try {
      for await (const part of result.fullStream) {
        if (part.type === "error") errors.push(MessageV2.fromError(part.error, { providerID }))
      }
    } catch (error) {
      errors.push(MessageV2.fromError(error, { providerID }))
    }
    expect(errors).toHaveLength(1)
    expect(errors[0]?.name).toBe("APIError")
    expect(errors[0]?.data.message).toBe("Input was rejected")
    const input = [
      user("msg-1", "synthetic rejected input"),
      assistant("msg-2", "msg-1", errors[0]),
      user("msg-3", "hi"),
    ]
    expect(JSON.stringify(await MessageV2.toModelMessages(input, model))).not.toContain("synthetic rejected input")
  })

  test.each([false, true])(
    "excludes HTTP/SSE rejected turns from real model serialization (SSE=%s)",
    async (streamed) => {
      const error = failure("content_filter", streamed)
      expect(error.name).toBe("APIError")
      expect(SessionRetry.retryable(error, providerID)).toBeUndefined()
      const input = [
        user("msg-1", "Keep this earlier context"),
        assistant("msg-2", "msg-1"),
        user("msg-3", "synthetic-rejected-marker"),
        assistant("msg-4", "msg-3", error),
        user("msg-5", "hi again"),
      ]
      const before = JSON.stringify(input)
      const output = JSON.stringify(await MessageV2.toModelMessages(input, model))
      expect(output).toContain("Keep this earlier context")
      expect(output).toContain("hi again")
      expect(output).not.toContain("synthetic-rejected-marker")
      expect(output).not.toContain("Synthetic rejection")
      expect(JSON.stringify(input)).toBe(before)
      expect(input[3]?.info).toHaveProperty("error", error)
    },
  )

  test("omits all rejected-turn tool/attachment parts without orphaning accepted calls", async () => {
    const blocked = user("msg-3", "synthetic-rejected-marker")
    blocked.parts.push({
      id: PartID.make("prt-image"),
      messageID: blocked.info.id,
      sessionID,
      type: "file",
      mime: "image/png",
      url: "data:image/png;base64,c3ludGhldGlj",
      filename: "rejected-image.png",
    })
    const tools = assistant("msg-4", "msg-3")
    tools.parts = [
      {
        id: PartID.make("prt-tool"),
        messageID: tools.info.id,
        sessionID,
        type: "tool",
        tool: "lookup",
        callID: "rejected-call",
        state: {
          status: "completed",
          input: {},
          output: "rejected-tool-result",
          title: "Lookup",
          metadata: {},
          time: { start: 0, end: 1 },
        },
      },
    ]
    const input = [
      user("msg-1", "Keep this"),
      assistant("msg-2", "msg-1"),
      blocked,
      tools,
      assistant("msg-5", "msg-3", failure("content_filter")),
      user("msg-6", "hi"),
    ]
    const output = JSON.stringify(await MessageV2.toModelMessages(input, model, { stripMedia: true }))
    expect(output).toContain("Keep this")
    expect(output).not.toContain("rejected")
    expect(context(input).map((message) => message.info.id)).toEqual(["msg-1", "msg-2", "msg-6"])
  })

  test.each(["guard_unavailable", "external_model_timeout", "data_retention_opt_in_required", "account_disabled"])(
    "preserves retryable/user-action context for %s",
    async (code) => {
      const input = [user("msg-1", "Keep my request"), assistant("msg-2", "msg-1", failure(code)), user("msg-3", "hi")]
      expect(context(input)).toBe(input)
      expect(JSON.stringify(await MessageV2.toModelMessages(input, model))).toContain("Keep my request")
    },
  )

  test("does not confuse prose, malformed errors, or another provider with a safety verdict", () => {
    const input = [
      user("msg-1", "content_filter is a string in my program"),
      assistant("msg-2", "msg-1", { name: "UnknownError", data: { message: "content_filter" } }),
    ]
    expect(context(input)).toBe(input)
    const other = assistant("msg-3", "msg-1", failure("content_filter"))
    if (other.info.role === "assistant") other.info.providerID = ProviderV2.ID.make("unrelated")
    expect(context([...input, other])).toHaveLength(3)
  })

  test("handles provider content-filter completion and nonchronological compaction projection", () => {
    const blocked = assistant("msg-2", "msg-1")
    if (blocked.info.role === "assistant") blocked.info.finish = "content-filter"
    const input = [user("msg-3", "summary"), blocked, user("msg-1", "rejected"), user("msg-4", "hi")]
    expect(context(input).map((message) => message.info.id)).toEqual(["msg-3", "msg-4"])
  })
})
