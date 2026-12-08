/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { Show } from "solid-js"
import { AttestationIndicator } from "../../../src/kilocode/corleth/attestation-indicator"
import {
  attestationLabel,
  attestationNotice,
  cipherFrame,
  setAttestation,
} from "../../../src/kilocode/corleth/attestation-status"
import { ThemeProvider } from "../../../src/context/theme"
import { KVProvider } from "../../../src/context/kv"
import { TuiConfigProvider } from "../../../src/config"
import { TestTuiContexts } from "../../fixture/tui-environment"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { tmpdir } from "../../fixture/fixture"

test("labels name the check without naming any backend", () => {
  expect(attestationLabel({ checking: "hardware", refresh: false })).toBe("Encrypting · verifying secure hardware")
  expect(attestationLabel({ checking: "hardware", refresh: true })).toBe("Re-verifying secure hardware")
  expect(attestationLabel({ checking: "gpu" })).toBe("Verifying the secure GPU")
  expect(cipherFrame(() => 0.99)).toBe("ff·ff·ff")
  expect(cipherFrame()).toMatch(/^[0-9a-f]{2}·[0-9a-f]{2}·[0-9a-f]{2}$/)
})

test("a check shows while it runs, confirms briefly, and clears on failure", async () => {
  setAttestation({ checking: "hardware", refresh: false })
  expect(attestationNotice()).toEqual({ label: "Encrypting · verifying secure hardware", done: false })
  setAttestation({ result: "verified" })
  expect(attestationNotice()).toEqual({ label: "Verified · end-to-end encrypted", done: true })
  await Bun.sleep(2600)
  expect(attestationNotice()).toBeUndefined()
  setAttestation({ checking: "gpu" })
  setAttestation({ result: "failed" })
  expect(attestationNotice()).toBeUndefined()
})

test("renders the shimmer while checking and a check mark once verified", async () => {
  await using dir = await tmpdir()
  await Bun.write(dir.path + "/kv.json", "{}")
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state: dir.path }}>
        <TuiConfigProvider config={createTuiResolvedConfig({})}>
          <KVProvider>
            <ThemeProvider mode="dark" source={{ discover: async () => ({}) }}>
              <Show when={attestationNotice()}>{(notice) => <AttestationIndicator notice={notice()} animated />}</Show>
            </ThemeProvider>
          </KVProvider>
        </TuiConfigProvider>
      </TestTuiContexts>
    ),
    { width: 70, height: 6 },
  )
  try {
    await app.renderer.getPalette({ size: 16 })
    setAttestation({ checking: "hardware", refresh: false })
    await Bun.sleep(300)
    await app.waitForFrame((frame) => /[0-9a-f]{2}·[0-9a-f]{2}·[0-9a-f]{2} Encrypting · verifying secure hardware…/.test(frame))
    const first = app.captureCharFrame()
    await Bun.sleep(200)
    await app.waitForFrame((frame) => frame.includes("verifying secure hardware…") && frame !== first)
    setAttestation({ result: "verified" })
    await app.waitForFrame((frame) => frame.includes("✓ Verified · end-to-end encrypted"))
    expect(app.captureCharFrame()).not.toContain("…")
  } finally {
    setAttestation({ result: "failed" })
    app.renderer.destroy()
  }
})
