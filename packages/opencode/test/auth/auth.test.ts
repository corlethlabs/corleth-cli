import { afterEach, describe, expect } from "bun:test" // kilocode_change
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect" // kilocode_change
import { Auth } from "../../src/auth"
import { testEffect } from "../lib/effect"
// kilocode_change start
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"
import path from "path"
import { rm, stat } from "fs/promises"
import { brandConfig } from "../../src/kilocode/corleth"

const it = testEffect(Layer.mergeAll(LayerNode.compile(Auth.node), LayerNode.compile(FSUtil.node)))
const originalEnv = new Map(
  ["CORLETH_CODE_INVOKED", "CORLETH_SERVICE_API_URL", "CORLETH_SERVICE_DASHBOARD_URL", "KILO_AUTH_CONTENT"].map(
    (key) => [key, process.env[key]],
  ),
)
const device = () => ({
  type: "device" as const,
  accessToken: "qwd_123e4567-e89b-12d3-a456-426614174000." + "d".repeat(43),
  apiBase: brandConfig({}).apiUrl,
  dashboardOrigin: new URL(brandConfig({}).dashboardUrl).origin,
  expiresAt: Date.now() + 60_000,
})
const authFile = path.join(Global.Path.data, "corleth-auth.json")

afterEach(async () => {
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  await rm(authFile, { force: true })
})
// kilocode_change end

describe("Auth", () => {
  it.instance("set normalizes trailing slashes in keys", () =>
    Effect.gen(function* () {
      const auth = yield* Auth.Service
      yield* auth.set("https://example.com/", {
        type: "wellknown",
        key: "TOKEN",
        token: "abc",
      })
      const data = yield* auth.all()
      expect(data["https://example.com"]).toBeDefined()
      expect(data["https://example.com/"]).toBeUndefined()
    }),
  )

  it.instance("set cleans up pre-existing trailing-slash entry", () =>
    Effect.gen(function* () {
      const auth = yield* Auth.Service
      yield* auth.set("https://example.com/", {
        type: "wellknown",
        key: "TOKEN",
        token: "old",
      })
      yield* auth.set("https://example.com", {
        type: "wellknown",
        key: "TOKEN",
        token: "new",
      })
      const data = yield* auth.all()
      const keys = Object.keys(data).filter((key) => key.includes("example.com"))
      expect(keys).toEqual(["https://example.com"])
      const entry = data["https://example.com"]!
      expect(entry.type).toBe("wellknown")
      if (entry.type === "wellknown") expect(entry.token).toBe("new")
    }),
  )

  it.instance("remove deletes both trailing-slash and normalized keys", () =>
    Effect.gen(function* () {
      const auth = yield* Auth.Service
      yield* auth.set("https://example.com", {
        type: "wellknown",
        key: "TOKEN",
        token: "abc",
      })
      yield* auth.remove("https://example.com/")
      const data = yield* auth.all()
      expect(data["https://example.com"]).toBeUndefined()
      expect(data["https://example.com/"]).toBeUndefined()
    }),
  )

  it.instance("set and remove are no-ops on keys without trailing slashes", () =>
    Effect.gen(function* () {
      const auth = yield* Auth.Service
      yield* auth.set("anthropic", {
        type: "api",
        key: "sk-test",
      })
      const data = yield* auth.all()
      expect(data["anthropic"]).toBeDefined()
      yield* auth.remove("anthropic")
      const after = yield* auth.all()
      expect(after["anthropic"]).toBeUndefined()
    }),
  )

  // kilocode_change start
  it.instance("retains only endpoint-bound Corleth device credentials in the auth store", () =>
    Effect.gen(function* () {
      process.env.CORLETH_CODE_INVOKED = "1"
      const auth = yield* Auth.Service
      yield* auth.set("corleth-labs", device())
      const saved = yield* auth.get("corleth-labs")
      expect(saved?.type).toBe("device")
    }),
  )

  it.instance("rejects unrelated credentials in Corleth", () =>
    Effect.gen(function* () {
      process.env.CORLETH_CODE_INVOKED = "1"
      const auth = yield* Auth.Service
      const result = yield* Effect.exit(auth.set("unrelated", { type: "api", key: "test-key" }))
      expect(result._tag).toBe("Failure")
    }),
  )

  it.instance("ignores legacy API keys and injected auth environment content", () =>
    Effect.gen(function* () {
      process.env.CORLETH_CODE_INVOKED = "1"
      process.env.KILO_AUTH_CONTENT = JSON.stringify({ "corleth-labs": device() })
      const auth = yield* Auth.Service
      const fsys = yield* FSUtil.Service
      yield* fsys.writeJson(authFile, { "corleth-labs": { type: "api", key: "legacy-api-key" } }, 0o600)
      expect(yield* auth.get("corleth-labs")).toBeUndefined()
      expect((yield* Effect.exit(auth.set("corleth-labs", { type: "api", key: "legacy-api-key" })))._tag).toBe(
        "Failure",
      )
    }),
  )

  it.instance("rejects expired grants and credentials bound to different service endpoints", () =>
    Effect.gen(function* () {
      process.env.CORLETH_CODE_INVOKED = "1"
      const auth = yield* Auth.Service
      const fsys = yield* FSUtil.Service
      yield* auth.set("corleth-labs", device())
      process.env.CORLETH_SERVICE_API_URL = "https://different.example/v1"
      expect(yield* auth.get("corleth-labs")).toBeUndefined()
      process.env.CORLETH_SERVICE_API_URL = device().apiBase
      process.env.CORLETH_SERVICE_DASHBOARD_URL = "https://different.example/dashboard"
      expect(yield* auth.get("corleth-labs")).toBeUndefined()
      process.env.CORLETH_SERVICE_DASHBOARD_URL = device().dashboardOrigin
      yield* fsys.writeJson(authFile, { "corleth-labs": { ...device(), expiresAt: Date.now() - 1 } }, 0o600)
      expect(yield* auth.get("corleth-labs")).toBeUndefined()
    }),
  )

  it.instance("persists only a private device grant and clears it at logout", () =>
    Effect.gen(function* () {
      process.env.CORLETH_CODE_INVOKED = "1"
      const auth = yield* Auth.Service
      const fsys = yield* FSUtil.Service
      yield* fsys.writeJson(authFile, { unrelated: { type: "api", key: "other-key" } }, 0o600)
      yield* auth.set("corleth-labs", device())
      expect(Object.keys((yield* fsys.readJson(authFile)) as Record<string, unknown>)).toEqual(["corleth-labs"])
      expect((yield* Effect.promise(() => stat(authFile))).mode & 0o777).toBe(0o600)
      yield* auth.remove("corleth-labs")
      expect(yield* fsys.readJson(authFile)).toEqual({})
    }),
  )
  // kilocode_change end
})
