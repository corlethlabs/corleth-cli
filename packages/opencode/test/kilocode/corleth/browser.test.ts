import { describe, expect, test } from "bun:test"
import { browserCommand, openBrowser } from "../../../src/kilocode/corleth/browser"
import { CORLETH_LOGO, CORLETH_LOGO_COMPACT, CORLETH_LOGO_ASCII } from "@opencode-ai/core/kilocode/corleth/logo"

describe("Corleth Labs device browser", () => {
  test("detects local desktop browser support", () => {
    expect(browserCommand("linux", { DISPLAY: ":0" })).toEqual(["xdg-open"])
    expect(browserCommand("linux", { WAYLAND_DISPLAY: "wayland-0" })).toEqual(["xdg-open"])
    expect(browserCommand("darwin", {})).toEqual(["open"])
    expect(browserCommand("win32", {})).toEqual(["rundll32.exe", "url.dll,FileProtocolHandler"])
  })

  test("keeps headless and SSH sign-in on the copyable-link path", () => {
    expect(browserCommand("linux", {})).toBeUndefined()
    expect(browserCommand("freebsd", {})).toBeUndefined()
    for (const key of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) {
      for (const platform of ["linux", "darwin", "win32"] as const) {
        expect(browserCommand(platform, { [key]: "remote", DISPLAY: ":0" })).toBeUndefined()
      }
    }
  })

  test("never opens an untrusted or malformed verification link", async () => {
    for (const value of ["not a url", "file:///etc/passwd", "javascript:alert(1)", "https://untrusted.invalid/"]) {
      expect(await openBrowser(value)).toBe(false)
    }
  })

  test("brand marks have a portable ASCII fallback and no model or upstream name", () => {
    expect(CORLETH_LOGO_ASCII.join("\n")).toMatch(/^[\x20-\x7e\n]+$/)
    for (const mark of [CORLETH_LOGO, CORLETH_LOGO_COMPACT, CORLETH_LOGO_ASCII]) {
      expect(mark.join("\n")).not.toMatch(/orren|open[ -]?code|kilo/i)
      expect(Math.max(...mark.map((line) => line.length))).toBeLessThanOrEqual(24)
    }
  })
})
