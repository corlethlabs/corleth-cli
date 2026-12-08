import z from "zod"
import { brandConfig } from "./index"
import { clientHeaders } from "./client-headers"
import { isDeviceAccessToken, type FetchLike } from "./device-auth"

const amount = z.number().finite().nonnegative()
const totals = z.object({ used_credits: amount, reserved_credits: amount, unconfirmed_credits: amount })
const monthly = totals.extend({ limit_credits: amount.positive(), remaining_credits: amount, resets_at: z.string().datetime() })
const category = z.object({plan: z.string(), weekly: z.object({used_percent: amount.max(100), resets_at: z.string().datetime()}), purchased_credits: amount})
const row=z.object({id:z.string(),name:z.string(),unlimited:z.boolean(),monthly:monthly.optional(),weekly:totals.optional()});
const schema=z.object({object:z.literal("usage"),monthly,weekly:monthly.optional(),categories:z.object({text:category,media:category.optional()}).optional(),models:z.array(row).max(64)}).transform(value=>({...value,weekly:value.weekly??value.monthly}));

export type Usage = z.infer<typeof schema>

export function formatPercentage(value: number, limit: number, remaining = false) {
  if (!Number.isFinite(value) || !Number.isFinite(limit) || limit <= 0) return "—"
  const percent = Math.min(100, Math.max(0, (value / limit) * 100))
  if (percent > 0 && percent < 0.1) return "<0.1%"
  if (!remaining && percent > 99.9 && percent < 100) return ">99.9%"
  const bounded = remaining ? Math.floor(percent * 10) / 10 : percent
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(bounded) + "%"
}

export async function fetchUsage(token: string, fetcher: FetchLike = fetch, signal?: AbortSignal): Promise<Usage> {
  if (!isDeviceAccessToken(token)) throw new Error("Sign in with /login to check usage.")
  const timeout = AbortSignal.timeout(15_000)
  const response = await fetcher(`${brandConfig().apiUrl}/usage`, {
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { ...clientHeaders(), authorization: `Bearer ${token}`, accept: "application/json" },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(
      response.status === 401 || response.status === 403
        ? "Sign in with /login to check usage."
        : "Usage unavailable. Reopen /usage to retry.",
    )
  }
  if (!response.body) throw new Error("Usage unavailable. Reopen /usage to retry.")
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 65_536) throw new Error("Usage unavailable. Reopen /usage to retry.")
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  const value = (() => {
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"))
    } catch {
      return undefined
    }
  })()
  const result = schema.safeParse(value)
  if (!result.success) throw new Error("Usage unavailable. Reopen /usage to retry.")
  return result.data
}
