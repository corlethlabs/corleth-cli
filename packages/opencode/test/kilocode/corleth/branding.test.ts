import { describe, expect, test } from "bun:test"
import { plain, session, tui } from "../../../src/kilocode/cli/logo"
import { CORLETH_LOGO_ASCII, CORLETH_LOGO_COMPACT } from "@opencode-ai/core/kilocode/corleth/logo"
import { permissionAlwaysLines } from "../../../src/cli/cmd/run/permission.shared"
import { cliErrorMessage } from "../../../../tui/src/util/error"

describe("Corleth terminal identity", () => {
  for (const platform of ["linux", "darwin", "win32"] as const) {
    test(`brands both logo renderers and exit/resume output on ${platform}`, () => {
      const env = { CORLETH_CODE_INVOKED: "1", TERM: "dumb", KILO_UNICODE_LOGO: "1" }
      expect(plain(env, platform)).toEqual(CORLETH_LOGO_ASCII)
      expect(tui(env, platform)).toEqual(CORLETH_LOGO_COMPACT)
      const output = session("Synthetic session", "ses_synthetic", "", "", env, platform)
      expect(output).toContain("Corleth Labs")
      expect(output).toContain("corleth -s ses_synthetic")
      expect(output).toContain(CORLETH_LOGO_ASCII.join("\n").split("\n")[0]!)
      expect(output).not.toMatch(/kilo|open[ -]?code|🬺|🬁/i)
    })
  }
  test("does not print a broken resume command without a session", () => {
    const output = session("Synthetic session", undefined, "", "", { CORLETH_CODE_INVOKED: "1" })
    expect(output).not.toContain("undefined")
    expect(output).not.toContain("corleth -s")
  })
  test("brands permissions and sanitizes unavailable-model guidance", () => {
    const saved = process.env.CORLETH_CODE_INVOKED
    process.env.CORLETH_CODE_INVOKED = "1"
    try {
      for (const always of [["*"], ["git status"]]) {
        const lines = permissionAlwaysLines({
          id: "synthetic",
          sessionID: "ses_synthetic",
          permission: "shell",
          patterns: [],
          always,
          metadata: {},
        })
        expect(lines.join("\n")).toContain("Corleth is restarted")
        expect(lines.join("\n")).not.toContain("Kilo")
      }
      expect(
        cliErrorMessage({
          _tag: "ProviderModelNotFoundError",
          providerID: "private-provider",
          modelID: "private-model",
        }),
      ).toBe("Model unavailable. Run `corleth models` to list available models.")
      expect(cliErrorMessage({ _tag: "ProviderInitError", providerID: "private-provider" })).toBe(
        "Could not connect to Corleth Labs. Run `corleth login` to sign in.",
      )
      expect(cliErrorMessage({ name: "MCPFailed", data: { name: "private-provider" } })).toBe(
        "External tool integration is unavailable.",
      )
    } finally {
      if (saved === undefined) delete process.env.CORLETH_CODE_INVOKED
      else process.env.CORLETH_CODE_INVOKED = saved
    }
  })
})
