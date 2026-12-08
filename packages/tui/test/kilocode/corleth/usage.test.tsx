/** @jsxImportSource @opentui/solid */
import { afterEach, beforeEach, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { UsageView } from "../../../src/kilocode/corleth/dialog-usage"
import { ThemeProvider } from "../../../src/context/theme"
import type { Usage } from "../../../../opencode/src/kilocode/corleth/usage"

const previous = process.env.CORLETH_CODE_INVOKED
beforeEach(() => {
  process.env.CORLETH_CODE_INVOKED = "1"
})
afterEach(() => {
  if (previous === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = previous
})

const totals = { used_credits: 15, reserved_credits: 0.25, unconfirmed_credits: 0.1 }
const monthly = { ...totals, limit_credits: 300, remaining_credits: 285, resets_at: "2026-10-01T00:00:00.000Z" }
const usage: Usage = {
  monthly,
  weekly: monthly,
  models: [
    {
      id: "corleth-labs/orren-2",
      name: "Orren 2",
      unlimited: false,
      monthly,
      weekly: { ...totals, used_credits: 1.5 },
    },
    { id: "meta/muse-spark-1.3-contributor", name: "Muse Spark 1.3 Contributor", unlimited: true },
  ],
}

test("shows one Daily Reserve meter without category plans or purchased balances in a narrow terminal", async () => {
  const data: Usage = {
    ...usage,
    categories: {
      text: { plan: "pro", weekly: { used_percent: 25, resets_at: monthly.resets_at }, purchased_credits: 12 },
      media: { plan: "free", weekly: { used_percent: 95, resets_at: monthly.resets_at }, purchased_credits: 0 },
    },
  }
  const app = await testRender(
    () => (
      <ThemeProvider mode="dark">
        <UsageView usage={data} />
      </ThemeProvider>
    ),
    { width: 40, height: 22 },
  )
  try {
    await app.waitForFrame((frame) => frame.includes("95% available today"))
    const frame = app.captureCharFrame()
    expect(frame).toContain("Daily Reserve")
    expect(frame).toContain("5% used today")
    expect(frame).toContain("━".repeat(24))
    expect(frame).not.toMatch(/Dream|pro|free|reserved|12/i)
  } finally {
    app.renderer.destroy()
  }
})

for (const width of [80, 48])
  test(`renders simple per-account /usage at ${width} columns`, async () => {
    const app = await testRender(
      () => (
        <ThemeProvider mode="dark">
          <UsageView usage={usage} />
        </ThemeProvider>
      ),
      { width, height: 22 },
    )
    try {
      await app.waitForFrame((frame) => frame.includes("95% available today"))
      const frame = app.captureCharFrame()
      expect(frame).toContain("5% used today")
      expect(frame).not.toContain("7.5")
      expect(frame).not.toContain("1.5")
      expect(frame).not.toContain("0.25")
      expect(frame).toContain("Resets Oct 1")
      expect(frame).toContain("Daily Reserve")
      expect(frame).not.toMatch(/Unlimited|Orren|Muse/)
      expect(frame).not.toMatch(/kilo|opencode|\$|credits|reserved|unconfirmed|150|160|165/i)
    } finally {
      app.renderer.destroy()
    }
  })

test.each([
  { used: 0, remaining: 300, spent: "0%", available: "100%" },
  { used: 330, remaining: 0, spent: "100%", available: "0%" },
])("/usage bounds percentages without showing credits or headroom (%j)", async (input) => {
  const fresh: Usage = {
    weekly: { ...monthly, used_credits: input.used, remaining_credits: input.remaining },
    monthly: { ...monthly, used_credits: input.used, remaining_credits: input.remaining },
    models: usage.models.map((model) =>
      model.monthly
        ? {
            ...model,
            monthly: {
              ...model.monthly,
              used_credits: input.used,
              reserved_credits: 0,
              unconfirmed_credits: 0,
              remaining_credits: input.remaining,
            },
            weekly: { ...totals, used_credits: 0, reserved_credits: 0, unconfirmed_credits: 0 },
          }
        : model,
    ),
  }
  const app = await testRender(
    () => (
      <ThemeProvider mode="dark">
        <UsageView usage={fresh} />
      </ThemeProvider>
    ),
    { width: 70, height: 20 },
  )
  try {
    await app.waitForFrame((frame) => frame.includes(input.available + " available today"))
    const frame = app.captureCharFrame()
    expect(frame).toContain(input.spent + " used today")
    expect(frame).not.toMatch(/credits|reserved|150|165|110%/i)
  } finally {
    app.renderer.destroy()
  }
})
