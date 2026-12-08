/** @jsxImportSource @opentui/solid */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { CliRenderEvents, RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { CORLETH_COLORS, CORLETH_STYLE } from "@opencode-ai/core/kilocode/corleth/colors"
import { CORLETH_LOGO, CORLETH_LOGO_COMPACT, CORLETH_LOGO_ASCII } from "@opencode-ai/core/kilocode/corleth/logo"
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"
import { DEFAULT_THEMES, resolveTheme, selectedForeground } from "../../../src/theme"
import { corleth } from "../../../src/kilocode/corleth/theme"
import { CorlethLogo } from "../../../src/kilocode/corleth/logo"
import { ThemeProvider, useTheme } from "../../../src/context/theme"
import { KVProvider } from "../../../src/context/kv"
import { TuiConfigProvider } from "../../../src/config"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { tmpdir } from "../../fixture/fixture"

function contrast(a: RGBA, b: RGBA) {
  const light = (color: RGBA) => {
    const [r = 0, g = 0, b = 0] = [color.r, color.g, color.b].map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    )
    return r * 0.2126 + g * 0.7152 + b * 0.0722
  }
  const x = light(a)
  const y = light(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

describe("Corleth terminal identity", () => {
  const env = { TERM: process.env.TERM, LC_ALL: process.env.LC_ALL }
  beforeEach(() => {
    process.env.TERM = "xterm-256color"
    process.env.LC_ALL = "C.UTF-8"
  })
  afterEach(() => {
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) {
        delete process.env[key]
        continue
      }
      process.env[key] = value
    }
  })

  test("registers the branded theme only in Corleth builds", () => {
    expect(DEFAULT_THEMES.corleth).toEqual(isCorleth() ? corleth : undefined)
  })

  test("uses the website's exact dark base, text, panel, and accent", () => {
    const theme = resolveTheme(corleth, "dark")
    for (const [key, hex] of [
      ["background", "#111410"],
      ["text", "#f1f0e8"],
      ["backgroundPanel", "#191d17"],
      ["primary", "#c5f277"],
    ] as const) {
      expect(theme[key]).toEqual(RGBA.fromHex(hex))
    }
    expect(CORLETH_STYLE.TEXT_HIGHLIGHT).toBe("\x1b[38;2;197;242;119m")
  })

  for (const mode of ["dark", "light"] as const) {
    test(`${mode} palette is complete, opaque, and legible`, () => {
      const theme = resolveTheme(corleth, mode)
      expect(Object.keys(theme).sort()).toEqual(Object.keys(resolveTheme(DEFAULT_THEMES.kilo, mode)).sort())
      for (const value of Object.values(theme)) {
        if (!(value instanceof RGBA)) continue
        expect(value.a).toBe(1)
        expect([value.r, value.g, value.b].every(Number.isFinite)).toBe(true)
      }
      for (const background of [theme.background, theme.backgroundPanel, theme.backgroundElement]) {
        for (const color of [theme.text, theme.textMuted, theme.primary, theme.error, theme.warning, theme.info]) {
          expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5)
        }
      }
      expect(contrast(selectedForeground(theme), theme.primary)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme.diffAdded, theme.diffAddedBg)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(theme.diffRemoved, theme.diffRemovedBg)).toBeGreaterThanOrEqual(4.5)
      expect(theme.background).toEqual(RGBA.fromHex(CORLETH_COLORS[mode].background))
    })
  }

  test("keeps the mark compact, symmetric, and free of font-dependent symbols", () => {
    for (const [rows, width] of [
      [CORLETH_LOGO, 24],
      [CORLETH_LOGO_COMPACT, 12],
    ] as const) {
      expect(rows.every((line) => line.length <= width && /^[ ▀▄█]+$/.test(line))).toBe(true)
      const flip = (line: string) => line.replace(/[▀▄]/g, (char) => (char === "▀" ? "▄" : "▀"))
      expect(rows.map(flip).reverse()).toEqual(rows)
    }
    expect(CORLETH_LOGO_ASCII.join("\n")).toMatch(/^[\x20-\x7e\n]+$/)
  })

  for (const [height, rows, locale] of [
    [38, CORLETH_LOGO, "C.UTF-8"],
    [24, CORLETH_LOGO_COMPACT, "C.UTF-8"],
    [24, CORLETH_LOGO_ASCII, "C"],
  ] as const) {
    test(`renders the complete ${height}-row ${locale} logo and responds to resize`, async () => {
      process.env.LC_ALL = locale
      await using dir = await tmpdir()
      await Bun.write(
        dir.path + "/kv.json",
        isCorleth() ? JSON.stringify({ theme: "vesper", theme_mode_lock: "light" }) : "{}",
      )
      const ready = Promise.withResolvers<void>()
      let discovered = 0
      let theme: ReturnType<typeof useTheme> | undefined
      function Brand() {
        theme = useTheme()
        ready.resolve()
        return <CorlethLogo />
      }
      const app = await testRender(
        () => (
          <TestTuiContexts paths={{ state: dir.path }}>
            <TuiConfigProvider config={createTuiResolvedConfig(isCorleth() ? { theme: "tokyonight" } : {})}>
              <KVProvider>
                <ThemeProvider
                  mode="dark"
                  source={{
                    discover: async () => {
                      discovered++
                      return { corleth: { theme: {} } }
                    },
                  }}
                >
                  <Brand />
                </ThemeProvider>
              </KVProvider>
            </TuiConfigProvider>
          </TestTuiContexts>
        ),
        { width: 80, height },
      )
      try {
        await app.renderer.getPalette({ size: 16 })
        await ready.promise
        await app.waitForFrame((frame) => frame.includes("CORLETH LABS"))
        expect(theme?.selected).toBe(isCorleth() ? "corleth" : "kilo")
        for (const line of rows) expect(app.captureCharFrame()).toContain(line.trim())
        expect(app.captureCharFrame()).toContain("CORLETH LABS")
        app.resize(60, 24)
        await app.renderOnce()
        for (const line of locale === "C" ? CORLETH_LOGO_ASCII : CORLETH_LOGO_COMPACT)
          expect(app.captureCharFrame()).toContain(line.trim())
        expect(app.captureCharFrame()).toContain("CORLETH LABS")
        expect(theme?.set("missing-theme")).toBe(false)
        expect(theme?.set("vesper")).toBe(!isCorleth())
        expect(theme?.selected).toBe(isCorleth() ? "corleth" : "vesper")
        if (isCorleth()) {
          expect(discovered).toBe(0)
          expect(Object.keys(theme!.all())).toEqual(["corleth"])
          expect(theme?.has("vesper")).toBe(false)
          expect(theme?.set("corleth")).toBe(true)
          theme?.setMode("light")
          theme?.unlock()
          app.renderer.emit(CliRenderEvents.THEME_MODE, "light")
          expect(theme?.mode()).toBe("dark")
          expect(theme?.locked()).toBe(true)
          expect(theme?.theme.background).toEqual(RGBA.fromHex("#111410"))
        }
      } finally {
        app.renderer.destroy()
      }
    })
  }
})
