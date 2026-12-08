import { PRODUCT_ID, brandConfig } from "@/kilocode/corleth"
import { clientHeaders } from "./client-headers"

export const DEVICE_TOKEN_TTL_SECONDS = 2_592_000

export interface DeviceAuthorization {
  deviceCode: string
  userCode: string
  verificationUrl: string
  expiresIn: number
  interval: number
}

export type DevicePoll =
  | { type: "success"; accessToken: string; expiresIn: number }
  | { type: "pending" | "slow_down" | "expired" | "denied" }
  | { type: "error"; message: string }

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid device authorization response")
  return value as Record<string, unknown>
}

function string(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`invalid device authorization response: ${field}`)
  return value
}

export function isDeviceAccessToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^qwd_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/i.test(value)
  )
}

function verificationUrl(value: unknown) {
  const raw = string(value, "verification_uri")
  const url = new URL(raw)
  const dashboard = new URL(brandConfig().dashboardUrl)
  if (url.origin !== dashboard.origin) {
    throw new Error("invalid device authorization response: verification_uri")
  }
  return url.toString()
}

export function parseDeviceAuthorization(value: unknown): DeviceAuthorization {
  const body = object(value)
  const expiresIn = Number(body.expires_in)
  const interval = Number(body.interval ?? 5)
  if (!Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isFinite(interval) || interval <= 0) {
    throw new Error("invalid device authorization response: expiry")
  }
  return {
    deviceCode: string(body.device_code, "device_code"),
    userCode: string(body.user_code, "user_code"),
    verificationUrl: verificationUrl(body.verification_uri_complete ?? body.verification_uri),
    expiresIn,
    interval,
  }
}

export function parseDevicePoll(value: unknown): DevicePoll {
  const body = object(value)
  if (body.access_token !== undefined) {
    const expiresIn = Number(body.expires_in)
    if (
      !isDeviceAccessToken(body.access_token) ||
      typeof body.token_type !== "string" ||
      body.token_type.toLowerCase() !== "bearer" ||
      expiresIn !== DEVICE_TOKEN_TTL_SECONDS
    ) {
      throw new Error("invalid device authorization response: token")
    }
    return {
      type: "success",
      accessToken: body.access_token,
      expiresIn,
    }
  }
  switch (body.error) {
    case "authorization_pending":
      return { type: "pending" }
    case "slow_down":
      return { type: "slow_down" }
    case "expired_token":
      return { type: "expired" }
    case "access_denied":
      return { type: "denied" }
    default:
      return {
        type: "error",
        message: typeof body.error_description === "string" ? body.error_description : "device authorization failed",
      }
  }
}

export async function revokeDeviceAuthorization(accessToken: string, fetcher: FetchLike = fetch): Promise<void> {
  if (!isDeviceAccessToken(accessToken)) throw new Error("invalid stored device credential")
  const response = await fetcher(brandConfig().revokeUrl, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: { ...clientHeaders(), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: PRODUCT_ID, token: accessToken }).toString(),
  })
  if (!response.ok) throw new Error(`device credential revocation returned HTTP ${response.status}`)
}

export async function validateDeviceAuthorization(
  accessToken: string,
  fetcher: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!isDeviceAccessToken(accessToken)) return false
  const response = await fetcher(`${brandConfig().apiUrl}/models`, {
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    headers: { ...clientHeaders(), authorization: `Bearer ${accessToken}`, accept: "application/json" },
  })
  await response.body?.cancel()
  if (response.status === 401 || response.status === 403) return false
  if (response.status !== 200) throw new Error("Could not verify your Corleth sign-in. Please try again.")
  return true
}

async function json(response: Response) {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error(`device authorization endpoint returned HTTP ${response.status}`)
  }
  if (!response.ok && !(body && typeof body === "object" && "error" in body)) {
    throw new Error(`device authorization endpoint returned HTTP ${response.status}`)
  }
  return body
}

export async function requestDeviceAuthorization(
  fetcher: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<DeviceAuthorization> {
  const brand = brandConfig()
  const response = await fetcher(brand.deviceCodeUrl, {
    method: "POST",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    headers: { ...clientHeaders(), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: PRODUCT_ID }).toString(),
  })
  return parseDeviceAuthorization(await json(response))
}

export async function pollDeviceAuthorization(
  code: string,
  fetcher: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<DevicePoll> {
  const brand = brandConfig()
  const response = await fetcher(brand.deviceTokenUrl, {
    method: "POST",
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    headers: { ...clientHeaders(), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code,
      client_id: PRODUCT_ID,
    }).toString(),
  })
  return parseDevicePoll(await json(response))
}

export async function pollUntilDone(input: {
  authorization: DeviceAuthorization
  fetcher?: FetchLike
  sleep?: (milliseconds: number) => Promise<void>
  signal?: AbortSignal
}): Promise<DevicePoll> {
  const sleep = input.sleep ?? ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)))
  const deadline = Date.now() + input.authorization.expiresIn * 1000
  let interval = input.authorization.interval
  while (Date.now() < deadline) {
    input.signal?.throwIfAborted()
    const result = await pollDeviceAuthorization(input.authorization.deviceCode, input.fetcher, input.signal)
    if (result.type === "success" || result.type === "expired" || result.type === "denied" || result.type === "error")
      return result
    if (result.type === "slow_down") interval += 5
    const signal = input.signal
    if (!signal) await sleep(interval * 1000)
    else
      await new Promise<void>((resolve, reject) => {
        const aborted = () => {
          clearTimeout(timer)
          reject(signal.reason)
        }
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", aborted)
          resolve()
        }, interval * 1000)
        signal.addEventListener("abort", aborted, { once: true })
        if (signal.aborted) aborted()
      })
  }
  return { type: "expired" }
}
