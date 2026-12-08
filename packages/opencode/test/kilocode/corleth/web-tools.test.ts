import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Agent } from "../../../src/agent/agent"
import { Auth } from "../../../src/auth"
import { Config } from "../../../src/config/config"
import { Env } from "../../../src/env"
import { RuntimeFlags } from "../../../src/effect/runtime-flags"
import { ToolRegistry, webSearchEnabled } from "../../../src/tool/registry"
import { WebSearchTool, selectWebSearchProvider, webSearchProviderLabel } from "../../../src/tool/websearch"
import { WebFetchTool } from "../../../src/tool/webfetch"
import { Truncate } from "../../../src/tool/truncate"
import { MessageID, SessionID } from "../../../src/session/schema"
import type { Tool } from "../../../src/tool/tool"
import { TestConfig } from "../../fixture/config"
import { PRODUCT_ID, brandConfig } from "../../../src/kilocode/corleth"
import { testEffect } from "../../lib/effect"

const previous = process.env.CORLETH_CODE_INVOKED
beforeEach(() => {
  process.env.CORLETH_CODE_INVOKED = "1"
})
afterEach(() => {
  if (previous === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = previous
})

const layer = (enabled?: boolean) =>
  LayerNode.compile(
    LayerNode.group([ToolRegistry.node, Agent.node, Env.node, Auth.node, RuntimeFlags.node, Truncate.node]),
    [
      [Config.node, TestConfig.layer({ get: () => Effect.succeed({ web_search: enabled }) })],
      [RuntimeFlags.node, RuntimeFlags.layer({ enableExa: false, enableParallel: false })],
    ],
  )
const it = testEffect(layer())
const disabled = testEffect(layer(false))
const ctx: Tool.Context = {
  sessionID: SessionID.make("ses_synthetic_private_id"),
  messageID: MessageID.make("msg_synthetic"),
  callID: "call_synthetic",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  extra: { model: { id: "synthetic-private-model" } },
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const names = Effect.gen(function* () {
  const registry = yield* ToolRegistry.Service
  const agent = yield* (yield* Agent.Service).get("build")
  if (!agent) throw new Error("Missing fixture agent")
  return (yield* registry.tools({
    providerID: ProviderV2.ID.make("corleth-labs"),
    modelID: ModelV2.ID.make("corleth-labs/orren-1-core"),
    agent,
  })).map((tool) => tool.id)
})

describe("Corleth built-in web tools", () => {
  test("always selects hosted Corleth search without legacy provider flags, accounts or session experiments", () => {
    expect(webSearchEnabled(ProviderV2.ID.make("corleth-labs"), { exa: false, parallel: false })).toBe(true)
    for (const provider of [undefined, "exa", "parallel", "kilo-exa"]) {
      expect(selectWebSearchProvider("ses_private", { exa: true, parallel: true }, provider)).toBe("corleth")
    }
    expect(webSearchProviderLabel("corleth")).toBe("Web Search")
  })

  it.instance("actually advertises both web tools to Corleth models", () =>
    Effect.gen(function* () {
      const tools = yield* names
      expect(tools).toContain("webfetch")
      expect(tools).toContain("websearch")
      expect(tools).not.toContain("skill")
    }),
  )

  it.instance("does not offer the Corleth Dream image tool yet", () =>
    Effect.gen(function* () {
      expect(yield* names).not.toContain("generate_image")
    }),
  )

  disabled.instance("respects an explicit web-search disable setting", () =>
    Effect.gen(function* () {
      const tools = yield* names
      expect(tools).toContain("webfetch")
      expect(tools).not.toContain("websearch")
    }),
  )

  const credential = () => ({
    type: "device",
    accessToken: `qwd_00000000-0000-4000-8000-000000000000.${"a".repeat(43)}`,
    apiBase: brandConfig().apiUrl,
    dashboardOrigin: new URL(brandConfig().dashboardUrl).origin,
    expiresAt: Date.now() + 60_000,
  })
  const signedIn = Layer.mock(Auth.Service, {
    get: (id: string) =>
      id === PRODUCT_ID
        ? Effect.succeed(credential() as any)
        : Effect.die(new Error("Search must not read legacy credentials")),
  })

  for (const key of [undefined, "synthetic-exa-key"]) {
    it.instance(`searches through the Corleth service with only the query (vendor key set=${Boolean(key)})`, () =>
      Effect.gen(function* () {
        const env = yield* Env.Service
        yield* env.set("KILO_WEBSEARCH_PROVIDER", "kilo-exa")
        yield* env.set("PARALLEL_API_KEY", "must-not-be-sent")
        if (key) yield* env.set("EXA_API_KEY", key)
        else yield* env.remove("EXA_API_KEY")
        const calls: string[] = []
        const http = HttpClient.make((request) =>
          Effect.gen(function* () {
            calls.push("http")
            expect(request.url).toBe(`${brandConfig().apiUrl}/search`)
            expect(request.method).toBe("POST")
            expect(request.headers["authorization"]).toBe(`Bearer ${credential().accessToken}`)
            expect(request.headers["x-api-key"]).toBeUndefined()
            expect(request.headers["x-corleth-client"]).toBe("corleth")
            if (request.body._tag !== "Uint8Array") throw new Error("Expected JSON fixture body")
            const body = JSON.parse(new TextDecoder().decode(request.body.body))
            expect(body).toEqual({ query: "synthetic public query" })
            expect(JSON.stringify(request.headers)).not.toMatch(/must-not-be-sent|synthetic-exa-key/)
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ object: "search", text: "Synthetic search results." }),
            )
          }),
        )
        const output = yield* Effect.gen(function* () {
          const tool = yield* (yield* WebSearchTool).init()
          return yield* tool.execute(
            { query: "synthetic public query", numResults: 100 },
            {
              ...ctx,
              ask: (request) =>
                Effect.sync(() => {
                  expect(request.permission).toBe("websearch")
                  calls.push("permission")
                }),
            },
          )
        }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.provide(signedIn))
        expect(calls).toEqual(["permission", "http"])
        expect(output.title).toBe("Web Search: synthetic public query")
        expect(output.output).toBe("Synthetic search results.")
        expect(output.metadata).toMatchObject({ provider: "corleth", transport: "corleth" })
      }),
    )
  }

  it.instance("does not search without a Corleth sign-in", () =>
    Effect.gen(function* () {
      const calls: string[] = []
      const http = HttpClient.make(() =>
        Effect.sync(() => {
          calls.push("http")
          throw new Error("Unexpected network")
        }),
      )
      const result = yield* Effect.gen(function* () {
        const tool = yield* (yield* WebSearchTool).init()
        return yield* tool.execute(
          { query: "synthetic public query" },
          { ...ctx, ask: () => Effect.sync(() => void calls.push("permission")) },
        )
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.provide(Layer.mock(Auth.Service, { get: () => Effect.succeed(undefined) })),
        Effect.exit,
      )
      expect(result._tag).toBe("Failure")
      expect(calls).toEqual(["permission"])
    }),
  )

  it.instance("does not send a denied search query", () =>
    Effect.gen(function* () {
      const env = yield* Env.Service
      yield* env.remove("EXA_API_KEY")
      const calls: string[] = []
      const http = HttpClient.make(() =>
        Effect.sync(() => {
          calls.push("http")
          throw new Error("Unexpected network")
        }),
      )
      const result = yield* Effect.gen(function* () {
        const tool = yield* (yield* WebSearchTool).init()
        return yield* tool.execute(
          { query: "private search denied by user" },
          {
            ...ctx,
            ask: () =>
              Effect.sync(() => {
                calls.push("permission")
                throw new Error("Permission denied")
              }),
          },
        )
      }).pipe(Effect.provideService(HttpClient.HttpClient, http), Effect.exit)
      expect(result._tag).toBe("Failure")
      expect(calls).toEqual(["permission"])
    }),
  )

  it.instance("fetches pages with permissions and branded challenge retry, without account headers", () =>
    Effect.gen(function* () {
      const calls: string[] = []
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          calls.push("http")
          expect(request.url).toBe("https://synthetic.invalid/page")
          expect(request.headers["authorization"]).toBeUndefined()
          expect(request.headers["cookie"]).toBeUndefined()
          if (calls.length === 2)
            return HttpClientResponse.fromWeb(
              request,
              new Response("", { status: 403, headers: { "cf-mitigated": "challenge" } }),
            )
          expect(request.headers["user-agent"]).toBe("Corleth")
          return HttpClientResponse.fromWeb(
            request,
            new Response("<h1>Test page</h1><p>Content</p>", { headers: { "content-type": "text/html" } }),
          )
        }),
      )
      const output = yield* Effect.gen(function* () {
        const tool = yield* (yield* WebFetchTool).init()
        return yield* tool.execute(
          { url: "https://synthetic.invalid/page", format: "markdown" },
          {
            ...ctx,
            ask: (request) =>
              Effect.sync(() => {
                expect(request.permission).toBe("webfetch")
                calls.push("permission")
              }),
          },
        )
      }).pipe(Effect.provideService(HttpClient.HttpClient, http))
      expect(calls).toEqual(["permission", "http", "http"])
      expect(output.output).toContain("# Test page")
      expect(output.output).toContain("Content")
    }),
  )
})
