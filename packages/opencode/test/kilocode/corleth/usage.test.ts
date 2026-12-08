import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { fetchUsage, formatPercentage } from "../../../src/kilocode/corleth/usage"
import { brandConfig } from "../../../src/kilocode/corleth"
import { clientHeaders } from "../../../src/kilocode/corleth/client-headers"
import { corlethErrors } from "../../../src/kilocode/corleth/errors"
import { APICallError } from "ai"

const token = "qwd_00000000-0000-4000-8000-000000000000." + "a".repeat(43)
const totals = { used_credits: 15, reserved_credits: 0.25, unconfirmed_credits: 0 }
const monthly = { ...totals, limit_credits: 300, remaining_credits: 285, resets_at: "2026-10-01T00:00:00.000Z" }
const payload = () => ({
  object: "usage",
  monthly: { ...monthly },
  models: [
    { id: "fixture-a", name: "Fixture A", unlimited: false, monthly: { ...monthly }, weekly: totals },
    { id: "fixture-b", name: "Fixture B", unlimited: false, monthly: { ...monthly }, weekly: totals },
    { id: "fixture-c", name: "Fixture C", unlimited: true },
  ],
})

test("usage goes only to the bundled service with the device and CLI version, never a provider", async () => {
  let calls = 0
  const usage = await fetchUsage(token, async (url, init) => {
    calls++
    expect(url).toBe(brandConfig().apiUrl + "/usage")
    expect(init?.redirect).toBe("error")
    expect(init?.body).toBeUndefined()
    const headers = new Headers(init?.headers)
    expect(headers.get("authorization")).toBe("Bearer " + token)
    for (const [name, value] of Object.entries(clientHeaders())) expect(headers.get(name)).toBe(value)
    return Response.json(payload())
  })
  expect(calls).toBe(1)
  expect(usage.models.map((model) => model.name)).toEqual(["Fixture A", "Fixture B", "Fixture C"])
  expect(usage.monthly).toEqual(monthly)
  expect(usage.models.at(0)!.monthly).toEqual(usage.monthly)
  expect(usage.models.at(1)!.monthly).toEqual(usage.monthly)
  expect(usage.models.filter((model) => model.unlimited)).toHaveLength(1)
})

test("a legacy monthly-only reply is shown as the weekly allowance", async () => {
  const usage = await fetchUsage(token, async () => Response.json(payload()))
  expect(usage.weekly).toEqual(monthly)
})

test("separate text and media percentages preserve purchased balances", async () => {
  const data = {
    ...payload(),
    models: [],
    categories: {
      text: {
        plan: "pro",
        weekly: { used_percent: 25, resets_at: "2026-10-13T12:00:00.000Z" },
        purchased_credits: 250,
      },
      media: {
        plan: "free",
        weekly: { used_percent: 80, resets_at: "2026-10-13T12:00:00.000Z" },
        purchased_credits: 3500,
      },
    },
  }
  const usage = await fetchUsage(token, async () => Response.json(data))
  expect(usage.categories).toEqual(data.categories)
  expect(usage.models).toEqual([])
})

test("API keys cannot be substituted for device sign-in", async () => {
  let calls = 0
  await rejects(
    fetchUsage(token.replace("qwd_", "key_"), async () => {
      calls++
      return Response.json(payload())
    }),
    /Sign in with \/login/,
  )
  expect(calls).toBe(0)
})

test.each([401, 403, 429, 500, 503])("HTTP %s never exposes backend error text", async (status) => {
  await rejects(
    fetchUsage(token, async () => new Response("private-backend-error", { status })),
    status === 401 || status === 403 ? /Sign in with \/login/ : /Usage unavailable/,
  )
})

test("rejects malformed, oversized and negative replies", async () => {
  const negative = payload()
  negative.models.at(1)!.monthly!.remaining_credits = -1
  const overused = {
    ...payload(),
    categories: {
      text: { plan: "pro", weekly: { used_percent: 101, resets_at: monthly.resets_at }, purchased_credits: 0 },
    },
  }
  const many = {
    ...payload(),
    models: Array.from({ length: 65 }, (_, i) => ({ ...payload().models.at(0)!, id: `fixture-${i}` })),
  }
  for (const data of [{}, { object: "usage", models: [] }, negative, overused, many]) {
    await rejects(
      fetchUsage(token, async () => Response.json(data)),
      /Usage unavailable/,
    )
  }
  await rejects(
    fetchUsage(token, async () => new Response(" ".repeat(65_537))),
    /Usage unavailable/,
  )
  await rejects(
    fetchUsage(token, async () => new Response("not json")),
    /Usage unavailable/,
  )
})

test("closing the usage dialog cancels its network request", async () => {
  const controller = new AbortController()
  const ready = Promise.withResolvers<void>()
  const result = fetchUsage(
    token,
    async (_url, init) => {
      const pending = Promise.withResolvers<Response>()
      init?.signal?.addEventListener("abort", () => pending.reject(new Error("cancelled")), { once: true })
      ready.resolve()
      return pending.promise
    },
    controller.signal,
  )
  await ready.promise
  controller.abort()
  await rejects(result, /cancelled/)
})

test("monthly percentages hide credit amounts without overstating availability", () => {
  expect(formatPercentage(7.5, 150)).toBe("5%")
  expect(formatPercentage(142.5, 150, true)).toBe("95%")
  expect(formatPercentage(12.5, 150)).toBe("8.3%")
  expect(formatPercentage(137.5, 150, true)).toBe("91.6%")
  expect(formatPercentage(0, 150)).toBe("0%")
  expect(formatPercentage(150, 150)).toBe("100%")
  expect(formatPercentage(165, 150)).toBe("100%")
  expect(formatPercentage(-1, 150)).toBe("0%")
  expect(formatPercentage(149.9999, 150, true)).toBe("99.9%")
  expect(formatPercentage(149.9999, 150)).toBe(">99.9%")
  expect(formatPercentage(0.0001, 150)).toBe("<0.1%")
  expect(formatPercentage(0.0001, 150, true)).toBe("<0.1%")
  expect(formatPercentage(1, 0)).toBe("—")
  expect(formatPercentage(NaN, 150)).toBe("—")
  expect(formatPercentage(1, Infinity)).toBe("—")
})

test("a credit limit reached after an SSE heartbeat is a non-retryable 402, not a provider loop", () => {
  const extractor = corlethErrors.createStreamExtractor()
  try {
    extractor.processChunk({
      error: { code: "apex_credits_exhausted", message: "This request exceeds your remaining Orren Apex allowance." },
    })
    throw new Error("Expected the typed limit error")
  } catch (error) {
    expect(APICallError.isInstance(error)).toBe(true)
    if (!APICallError.isInstance(error)) throw error
    expect(error.statusCode).toBe(402)
    expect(error.isRetryable).toBe(false)
    expect(error.responseBody).toContain("apex_credits_exhausted")
  }
})
