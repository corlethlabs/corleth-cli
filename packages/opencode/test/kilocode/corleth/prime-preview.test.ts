import { describe, expect, test } from "bun:test"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"
import type { Provider } from "../../../src/provider/provider"
import { ORREN_PRIME_PREVIEW_MODEL_ID as PRIME } from "@opencode-ai/core/kilocode/corleth/models"

describe("Plan-authorized model catalog", () => {
  test("ignores stale Fast metadata without enabling a disabled normal route", async () => {
    const id = "corleth-labs/orren-2-pro"
    const provider = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
      Response.json({
        data: [{ id, enabled: false, fast_mode: { id: id + ":fast", enabled: true } }],
      })) as typeof fetch)
    expect(provider.models[id]).toBeUndefined()
    expect(provider.models[id + ":fast"]).toBeUndefined()
  })
  test("does not include a restricted preview by default", () => {
    expect(hostedProviderDefinition().models[PRIME]).toBeUndefined()
  })
  test("requires a device credential and enabled server catalog entry", async () => {
    const calls: RequestInit[] = []
    const fetcher = (async (_input, init) => {
      calls.push(init!)
      return Response.json({
        data: [
          {
            id: PRIME,
            name: "Orren 2 Prime",
            enabled: true,
            context_window: 1048576,
            max_input_tokens: 1048576,
            max_output_tokens: 32768,
            capabilities: { input: ["text", "image"] },
          },
        ],
      })
    }) as typeof fetch
    expect((await authorizedHostedProvider(undefined, fetcher)).models[PRIME]).toBeUndefined()
    expect(
      (await authorizedHostedProvider({ type: "api", accessToken: "secret" }, fetcher)).models[PRIME],
    ).toBeUndefined()
    expect(calls).toHaveLength(0)
    const model = (await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, fetcher)).models[
      PRIME
    ] as unknown as Provider.Model
    expect(model.name).toBe("Orren 2 Prime")
    expect(model.limit).toEqual({ context: 1048576, input: 1048576, output: 32768 })
    expect(model.capabilities.input).toMatchObject({ image: true, video: false, audio: false })
    expect(Object.keys(model.variants ?? {})).toEqual(["default"])
    expect(calls[0].redirect).toBe("error")
    expect(new Headers(calls[0].headers).get("authorization")).toBe("Bearer synthetic")
  })
  test("fails closed for disabled models, errors and oversized catalogs", async () => {
    for (const fetcher of [
      async () => Response.json({ data: [{ id: PRIME, enabled: false }] }),
      async () => Response.json({ data: [] }),
    ]) {
      const result = await authorizedHostedProvider(
        { type: "device", accessToken: "synthetic" },
        fetcher as typeof fetch,
      )
      expect(result.models[PRIME]).toBeUndefined()
      expect(Object.keys(result.models)).toHaveLength(0)
    }
    for (const fetcher of [
      async () => new Response("x".repeat(128 * 1024 + 1)),
      async () => new Response("error", { status: 503 }),
      async () => Response.json({ data: { id: PRIME, enabled: true } }),
      async () => {
        throw new Error("offline")
      },
    ]) {
      await expect(
        authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, fetcher as typeof fetch),
      ).rejects.toThrow()
    }
  })
})
