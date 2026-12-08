import type { Model } from "../../../src/provider/provider"
import { test, expect } from "bun:test"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import { groupedModels, reasoningTitle, defaultVariant } from "@opencode-ai/core/kilocode/corleth/models"
test("current catalog preserves modes, capabilities, limits and exact reasoning variants", async () => {
  const provider = await authorizedHostedProvider(
    { type: "device", accessToken: "fixture" },
    Object.assign(
      async () =>
        Response.json({
          data: [
            {
              id: "glm-5.3",
              name: "GLM 5.3 · Normal",
              enabled: true,
              context_window: 1048576,
              max_input_tokens: 1048576,
              max_output_tokens: 131072,
              reasoning_levels: ["low", "high", "max"],
              capabilities: { reasoning: true, tool_calling: true, temperature: true },
            },
            { id: "corleth-reserve-small", enabled: true },
          ],
        }),
      { preconnect: fetch.preconnect },
    ),
  )
  const model = provider.models["glm-5.3"] as unknown as Model
  expect(model.name).toBe("GLM 5.3 · Normal")
  expect(model.limit).toEqual({ context: 1048576, input: 1048576, output: 131072 })
  expect(Object.keys(model.variants!)).toEqual(["default", "low", "high", "max"])
  expect(model.options).toEqual({})
  expect(model.capabilities.input.image).toBe(false)
  expect(model.capabilities.toolcall).toBe(true)
  expect(provider.models["corleth-reserve-small"]).toBeUndefined()
  expect(groupedModels([{ modelID: "glm-5.3" }, { modelID: "corleth-reserve" }]).map((m) => m.category)).toEqual([
    "Corleth",
    "Models",
  ])
})
test("selected reasoning effort reaches the completion wire unchanged", async () => {
  const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible")
  const { generateText } = await import("ai")
  const { providerOptions } = await import("../../../src/provider/transform")
  const catalog = await authorizedHostedProvider(
    { type: "device", accessToken: "fixture" },
    Object.assign(
      async () =>
        Response.json({
          data: [
            {
              id: "deepseek-v4.1-flash-1017",
              name: "DeepSeek · Normal",
              enabled: true,
              reasoning_levels: ["none", "low", "high", "max"],
              capabilities: { reasoning: true, tool_calling: true },
            },
          ],
        }),
      { preconnect: fetch.preconnect },
    ),
  )
  const model = catalog.models["deepseek-v4.1-flash-1017"] as unknown as Model
  const bodies: Record<string, unknown>[] = []
  const sdk = createOpenAICompatible({
    name: "corleth-labs",
    baseURL: "https://fixture.invalid/v1",
    fetch: Object.assign(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body)))
        return Response.json({
          id: "fixture",
          object: "chat.completion",
          created: 1,
          model: model.id,
          choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      },
      { preconnect: fetch.preconnect },
    ),
  })
  for (const effort of ["none", "low", "high", "max"])
    await generateText({
      model: sdk.chatModel(model.id),
      prompt: "Fixture",
      providerOptions: providerOptions(model, model.variants![effort]),
      maxRetries: 0,
    })
  expect(bodies.map((body) => body.reasoning_effort)).toEqual(["none", "low", "high", "max"])
  const opusCatalog = await authorizedHostedProvider(
    { type: "device", accessToken: "fixture" },
    Object.assign(
      async () =>
        Response.json({
          data: [
            {
              id: "opus-5.5",
              name: "Opus 5.5 · ZDR",
              enabled: true,
              reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
              capabilities: { reasoning: true, tool_calling: true },
            },
          ],
        }),
      { preconnect: fetch.preconnect },
    ),
  )
  const opus = opusCatalog.models["opus-5.5"] as unknown as Model
  const opusBodies: Record<string, unknown>[] = []
  const opusSdk = createOpenAICompatible({
    name: "corleth-labs",
    baseURL: "https://fixture.invalid/v1",
    fetch: Object.assign(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        opusBodies.push(JSON.parse(String(init?.body)))
        return Response.json({
          id: "fixture",
          object: "chat.completion",
          created: 1,
          model: opus.id,
          choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      },
      { preconnect: fetch.preconnect },
    ),
  })
  expect(Object.keys(opus.variants!)).toEqual(["default", "low", "medium", "high", "xhigh", "max"])
  expect(defaultVariant(Object.keys(opus.variants!))).toBe("default")
  expect(reasoningTitle("opus-5.5", "medium")).toBe("Medium")
  expect(reasoningTitle("opus-5.5", "xhigh")).toBe("XHigh")
  expect(reasoningTitle("deepseek-v4.1-flash-1017", "none")).toBe("Off")
  for (const effort of ["low", "medium", "high", "xhigh", "max"])
    await generateText({
      model: opusSdk.chatModel(opus.id),
      prompt: "Fixture",
      providerOptions: providerOptions(opus, opus.variants![effort]),
      maxRetries: 0,
    })
  expect(opusBodies.map((body) => body.reasoning_effort)).toEqual(["low", "medium", "high", "xhigh", "max"])
})

test("catalog passes through supported media instead of hardcoding text only", async () => {
  const provider = await authorizedHostedProvider(
    { type: "device", accessToken: "fixture" },
    Object.assign(
      async () =>
        Response.json({
          data: [
            {
              id: "glm-5.3-flash",
              name: "GLM Flash",
              enabled: true,
              context_window: 1048576,
              max_input_tokens: 1048576,
              max_output_tokens: 131072,
              capabilities: { input: ["text", "image"], output: ["text"], attachments: true, tool_calling: true },
            },
          ],
        }),
      { preconnect: fetch.preconnect },
    ),
  )
  const model = provider.models["glm-5.3-flash"] as unknown as Model
  expect(model.capabilities.input).toEqual({ text: true, image: true, video: false, audio: false, pdf: false })
  expect(model.capabilities.output).toEqual({ text: true, image: false, video: false, audio: false, pdf: false })
  expect(model.capabilities.attachment).toBe(true)
  expect(model.limit.context).toBe(1048576)
})
test("catalog image and video capabilities enable native SDK media requests (fixture model; no current model accepts video)", async () => {
  const old = process.env.CORLETH_CODE_INVOKED
  process.env.CORLETH_CODE_INVOKED = "1"
  try {
    const { createOpenAICompatible } = await import("@ai-sdk/openai-compatible")
    const { hostedLanguage } = await import("../../../src/kilocode/corleth/media")
    const provider = await authorizedHostedProvider(
      { type: "device", accessToken: "fixture" },
      Object.assign(
        async () =>
          Response.json({
            data: [
              {
                id: "fixture-video-model",
                enabled: true,
                capabilities: { input: ["text", "image", "video"], output: ["text"], attachments: true },
              },
            ],
          }),
        { preconnect: fetch.preconnect },
      ),
    )
    const model = provider.models["fixture-video-model"] as unknown as Model
    const bodies: Record<string, unknown>[] = []
    const sdk = createOpenAICompatible({
      name: "corleth-labs",
      baseURL: "https://fixture.invalid/v1",
      fetch: Object.assign(
        async (_url: RequestInfo | URL, init?: RequestInit) => {
          bodies.push(JSON.parse(String(init?.body)))
          return Response.json({
            id: "fixture",
            created: 1,
            model: model.id,
            choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          })
        },
        { preconnect: fetch.preconnect },
      ),
    })
    const language = hostedLanguage(sdk.chatModel(model.id), model)
    await language.doGenerate({
      prompt: [
        {
          role: "user",
          content: [
            { type: "text", text: "Inspect" },
            { type: "file", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) },
            { type: "file", mediaType: "video/mp4", data: new Uint8Array([1, 2, 3]) },
          ],
        },
      ],
    })
    expect(JSON.stringify(bodies)).toContain("image_url")
    expect(JSON.stringify(bodies)).toContain("video_url")
    expect(JSON.stringify(bodies)).toContain("data:video/mp4;base64,AQID")
  } finally {
    if (old === undefined) delete process.env.CORLETH_CODE_INVOKED
    else process.env.CORLETH_CODE_INVOKED = old
  }
})
