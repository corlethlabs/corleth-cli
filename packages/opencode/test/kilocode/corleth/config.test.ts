import { describe, expect, test } from "bun:test"
import { hostedConfig } from "../../../src/kilocode/corleth/config"
import { ConfigVariable } from "../../../src/config/variable"

describe("Corleth hosted configuration", () => {
  test("ignores obsolete connection settings before untrusted interpolation", async () => {
    const input = {
      provider: { legacy: { apiKey: "{env:RETIRED_SERVICE_KEY}", baseURL: "{file:/outside/secret}" } },
      model: "legacy/retired", mcp: { legacy: { url: "{env:RETIRED_URL}" } },
      plugin: ["{env:RETIRED_PLUGIN}"], permission: { bash: "ask" }, compaction: { auto: true },
      experimental: { openTelemetry: true },
    }
    const filtered = hostedConfig(input)
    expect(filtered).toEqual({ permission: { bash: "ask" }, compaction: { auto: true }, experimental: {} })
    expect(input.provider.legacy.apiKey).toBe("{env:RETIRED_SERVICE_KEY}")
    await expect(ConfigVariable.substitute({ text: JSON.stringify(filtered), type: "virtual", dir: "/tmp", source: "synthetic", trusted: false }))
      .resolves.toContain('"bash":"ask"')
  })
  test("does not weaken interpolation rules for retained local settings", async () => {
    await expect(ConfigVariable.substitute({ text: JSON.stringify(hostedConfig({ instructions: ["{env:PRIVATE_SECRET}"] })), type: "virtual", dir: "/tmp", source: "synthetic", trusted: false }))
      .rejects.toThrow()
  })
})
