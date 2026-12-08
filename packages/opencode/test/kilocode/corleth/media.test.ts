import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { generateText } from "ai"
import type { LanguageModelV3Prompt } from "@ai-sdk/provider"
import { hostedLanguage } from "../../../src/kilocode/corleth/media"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"
import {
  APEX_MODEL_ID,
  ORREN_PRO_MODEL_ID,
  ORREN_PRIME_PREVIEW_MODEL_ID,
} from "@opencode-ai/core/kilocode/corleth/models"
import { MessageV2 } from "../../../src/session/message-v2"
import { SessionID, MessageID, PartID } from "../../../src/session/schema"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { Schema } from "effect"
import { Provider } from "../../../src/provider/provider"

const previous = process.env.CORLETH_CODE_INVOKED
beforeEach(() => {
  process.env.CORLETH_CODE_INVOKED = "1"
})
afterEach(() => {
  if (previous === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = previous
})

function fixture(id = APEX_MODEL_ID) {
  const requests: Record<string, unknown>[] = []
  const client = createOpenAICompatible({
    name: "corleth-labs",
    baseURL: "https://synthetic.invalid/v1",
    apiKey: "synthetic",
    fetch: Object.assign(
      async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const body = JSON.parse(String(init?.body))
        requests.push(body)
        if (body.stream)
          return new Response(
            'data: {"choices":[{"index":0,"delta":{"content":"synthetic"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { headers: { "content-type": "text/event-stream" } },
          )
        return Response.json({
          id: "synthetic",
          created: 0,
          model: id,
          choices: [{ index: 0, message: { role: "assistant", content: "synthetic" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      },
      { preconnect: () => undefined },
    ),
  })
  const language = client.chatModel(id)
  const model = hostedProviderDefinition(process.env, true).models[id]
  return { requests, language, model, hosted: hostedLanguage(language, model) }
}

describe("native inline media transport", () => {
  for (const id of [APEX_MODEL_ID, ORREN_PRO_MODEL_ID, ORREN_PRIME_PREVIEW_MODEL_ID]) {
    test(`${id} budgets images produced by real session tool-result serialization`, async () => {
      const { hosted, requests, model } = fixture(id)
      const sessionID = SessionID.make("ses_synthetic_images")
      const user = MessageID.make("msg_synthetic_user")
      const assistant = MessageID.make("msg_synthetic_assistant")
      const providerID = ProviderV2.ID.make("corleth-labs")
      const modelID = ModelV2.ID.make(id)
      const history: MessageV2.WithParts[] = [
        {
          info: {
            id: user,
            sessionID,
            role: "user",
            time: { created: 0 },
            agent: "build",
            model: { providerID, modelID },
          },
          parts: [
            {
              id: PartID.make("prt_synthetic_question"),
              messageID: user,
              sessionID,
              type: "text",
              text: "Inspect the files.",
            },
          ],
        },
        {
          info: {
            id: assistant,
            parentID: user,
            sessionID,
            role: "assistant",
            time: { created: 1 },
            agent: "build",
            mode: "build",
            providerID,
            modelID,
            path: { cwd: "/synthetic", root: "/synthetic" },
            cost: 0,
            tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
          },
          parts: [
            {
              id: PartID.make("prt_synthetic_tool"),
              messageID: assistant,
              sessionID,
              type: "tool",
              tool: "read",
              callID: "call_images",
              state: {
                status: "completed",
                input: { filePath: "/synthetic/images" },
                output: "Images read; preserve this tool text.",
                title: "read",
                metadata: {},
                time: { start: 1, end: 2 },
                attachments: Array.from({ length: 12 }, (_, i) => ({
                  id: PartID.make(`prt_synthetic_image_${i}`),
                  messageID: assistant,
                  sessionID,
                  type: "file",
                  mime: "image/png",
                  filename: `${i}.png`,
                  url: `data:image/png;base64,${Buffer.from([i]).toString("base64")}`,
                })),
              },
            },
          ],
        },
      ]
      const before = structuredClone(history)
      const resolved = Schema.decodeUnknownSync(Provider.Model)({ ...model, id: modelID, providerID }) as Provider.Model
      const messages = await MessageV2.toModelMessages(history, resolved)
      await generateText({ model: hosted, maxRetries: 0, messages })
      const output = requests[0].messages as Array<{ role: string; content: null | string | Array<{ type: string }> }>
      expect(
        output.flatMap((message) =>
          Array.isArray(message.content) ? message.content.filter((part) => part.type === "image_url") : [],
        ),
      ).toHaveLength(10)
      expect(
        output.some(
          (message) => message.role === "tool" && message.content === "Images read; preserve this tool text.",
        ),
      ).toBe(true)
      expect(JSON.stringify(output)).toContain("Image not included in this request: 0.png")
      expect(history).toEqual(before)
    })
  }

  for (const id of [APEX_MODEL_ID, ORREN_PRO_MODEL_ID, ORREN_PRIME_PREVIEW_MODEL_ID])
    for (const stream of [false, true]) {
      test(`${id} sends only ten recent images through the real SDK (stream=${stream})`, async () => {
        const { hosted, requests } = fixture(id)
        const prompt: LanguageModelV3Prompt = Array.from({ length: 24 }, (_, i) => ({
          role: "user",
          content: [{ type: "file", mediaType: "image/png", filename: `${i}.png`, data: new Uint8Array([i]) }],
        }))
        prompt.push({ role: "user", content: [{ type: "text", text: "Continue after reading the images." }] })
        const before = structuredClone(prompt)
        if (stream) {
          const result = await hosted.doStream({ prompt })
          await Array.fromAsync(result.stream)
        } else await hosted.doGenerate({ prompt })
        const messages = requests[0].messages as Array<{
          content: string | Array<{ type: string; image_url?: { url: string } }>
        }>
        const images = messages.flatMap((message) =>
          typeof message.content === "string" ? [] : message.content.filter((part) => part.type === "image_url"),
        )
        expect(images).toHaveLength(10)
        expect(images.map((part) => part.image_url?.url)).toEqual(
          Array.from({ length: 10 }, (_, i) => `data:image/png;base64,${Buffer.from([i + 14]).toString("base64")}`),
        )
        expect(JSON.stringify(messages[0])).toContain("original remains in local session history")
        expect(prompt).toEqual(before)
      })
    }

  test("rejects remote video before the high-level SDK downloads it", async () => {
    const { hosted, requests } = fixture()
    await expect(
      generateText({
        model: hosted,
        maxRetries: 0,
        experimental_download: async (downloads) => {
          expect(downloads.every((item) => item.isUrlSupportedByModel)).toBe(true)
          return downloads.map(() => null)
        },
        messages: [
          {
            role: "user",
            content: [{ type: "file", mediaType: "video/mp4", data: new URL("https://synthetic.invalid/clip.mp4") }],
          },
        ],
      }),
    ).rejects.toThrow("Attach a local video file")
    expect(requests).toHaveLength(0)
  })
  test("preserves video through the high-level agent SDK", async () => {
    const { hosted, requests } = fixture()
    const result = await generateText({
      model: hosted,
      maxRetries: 0,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect." },
            { type: "file", mediaType: "video/mp4", data: new URL("data:video/mp4;base64,AQID") },
          ],
        },
      ],
    })
    expect(result.text).toBe("synthetic")
    expect(requests[0].messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Inspect." },
          { type: "video_url", video_url: { url: "data:video/mp4;base64,AQID" } },
        ],
      },
    ])
  })
  for (const id of [APEX_MODEL_ID, ORREN_PRO_MODEL_ID]) {
    for (const stream of [false, true]) {
      for (const text of [false, true]) {
        test(`${id} serializes video natively (stream=${stream}, text=${text})`, async () => {
          const { hosted, requests } = fixture(id)
          const prompt: LanguageModelV3Prompt = [
            {
              role: "user",
              content: [
                ...(text ? [{ type: "text" as const, text: "Describe the clip." }] : []),
                { type: "file", mediaType: "video/mp4", data: new Uint8Array([1, 2, 3]) },
              ],
            },
          ]
          const before = structuredClone(prompt)
          if (stream) {
            const result = await hosted.doStream({ prompt })
            await Array.fromAsync(result.stream)
          } else await hosted.doGenerate({ prompt })
          expect(requests).toHaveLength(1)
          expect(requests[0].messages).toEqual([
            {
              role: "user",
              content: [
                ...(text ? [{ type: "text", text: "Describe the clip." }] : []),
                { type: "video_url", video_url: { url: "data:video/mp4;base64,AQID" } },
              ],
            },
          ])
          expect(prompt).toEqual(before)
        })
      }
    }
  }
  test.each(["AQID", new URL("data:video/webm;base64,AQID")])("supports inline video encodings (%s)", async (data) => {
    const { hosted, requests } = fixture()
    await hosted.doGenerate({ prompt: [{ role: "user", content: [{ type: "file", mediaType: "video/webm", data }] }] })
    expect(requests[0].messages).toEqual([
      { role: "user", content: [{ type: "video_url", video_url: { url: "data:video/webm;base64,AQID" } }] },
    ])
  })
  test("preserves images, text, reasoning and tool history", async () => {
    const { hosted, requests } = fixture()
    await hosted.doGenerate({
      prompt: [
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect." },
            { type: "file", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) },
          ],
        },
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "Inspect the test image." },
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
              output: { type: "text", value: "Synthetic tool output" },
            },
          ],
        },
      ],
    })
    expect(requests[0].messages).toMatchObject([
      {
        role: "user",
        content: [
          { type: "text", text: "Inspect." },
          { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
        ],
      },
      { role: "assistant", reasoning_content: "Inspect the test image.", tool_calls: [{ id: "call_synthetic" }] },
      { role: "tool", tool_call_id: "call_synthetic", content: "Synthetic tool output" },
    ])
  })
  test.each([
    { data: new URL("https://synthetic.invalid/clip.mp4"), mediaType: "video/mp4" },
    { data: new Uint8Array(4 * 1024 * 1024 + 1), mediaType: "video/mp4" },
    { data: new Uint8Array(), mediaType: "video/mp4" },
    { data: "AQID", mediaType: "video/avi" },
  ])("rejects unsupported media before sending (%#)", async (part) => {
    const { hosted, requests } = fixture()
    await expect(
      hosted.doGenerate({ prompt: [{ role: "user", content: [{ type: "file", ...part }] }] }),
    ).rejects.toThrow()
    expect(requests).toHaveLength(0)
  })
  test("does not wrap other SDKs, providers, text-only models or upstream builds", () => {
    const { language, model } = fixture()
    expect(hostedLanguage(language, { ...model, providerID: "unrelated" })).toBe(language)
    expect(hostedLanguage(language, { ...model, api: { npm: "@ai-sdk/openai" } })).toBe(language)
    expect(hostedLanguage(language, { ...model, capabilities: { input: { video: false } } })).toBe(language)
    delete process.env.CORLETH_CODE_INVOKED
    expect(hostedLanguage(language, model)).toBe(language)
  })
})
