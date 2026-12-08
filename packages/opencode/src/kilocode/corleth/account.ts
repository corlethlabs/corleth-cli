import { Effect } from "effect"
import { Auth } from "@/auth"
import { AppRuntime } from "@/effect/app-runtime"
import { PRODUCT_ID, brandConfig } from "@/kilocode/corleth"
import { deviceCredential } from "./credential"
import { isE2eeModelId } from "./tee/client"
import { fetchUsage } from "./usage"
import {
  pollUntilDone,
  requestDeviceAuthorization,
  revokeDeviceAuthorization,
  validateDeviceAuthorization,
  type DeviceAuthorization,
} from "./device-auth"

export { openBrowser } from "./browser"

export async function login(onAuthorization: (link: DeviceAuthorization) => void, signal?: AbortSignal) {
  const authorization = await requestDeviceAuthorization(undefined, signal)
  signal?.throwIfAborted()
  onAuthorization(authorization)
  const result = await pollUntilDone({ authorization, signal })
  if (result.type !== "success") {
    throw new Error(
      result.type === "expired"
        ? "Device code expired. Run /login again."
        : result.type === "denied"
          ? "Authorization denied."
          : "Device authorization failed. Please try again.",
    )
  }
  if (signal?.aborted) {
    await revokeDeviceAuthorization(result.accessToken).catch(() => false)
    signal.throwIfAborted()
  }
  const previous = await AppRuntime.runPromise(Auth.Service.use((auth) => auth.get(PRODUCT_ID)))
  const brand = brandConfig()
  if (signal?.aborted) {
    await revokeDeviceAuthorization(result.accessToken).catch(() => false)
    signal.throwIfAborted()
  }
  await AppRuntime.runPromise(
    Auth.Service.use((auth) =>
      auth.set(PRODUCT_ID, {
        type: "device",
        accessToken: result.accessToken,
        apiBase: brand.apiUrl,
        dashboardOrigin: new URL(brand.dashboardUrl).origin,
        expiresAt: Date.now() + result.expiresIn * 1000,
      }),
    ),
  ).catch(async () => {
    await revokeDeviceAuthorization(result.accessToken).catch(() => false)
    throw new Error("Could not save the device sign-in.")
  })
  if (signal?.aborted) {
    await AppRuntime.runPromise(
      Auth.Service.use((auth) =>
        previous?.type === "device" ? auth.set(PRODUCT_ID, previous) : auth.remove(PRODUCT_ID),
      ),
    )
    await revokeDeviceAuthorization(result.accessToken).catch(() => false)
    signal.throwIfAborted()
  }
  if (previous?.type === "device") await revokeDeviceAuthorization(previous.accessToken).catch(() => false)
}

export async function logout() {
  const credential = await AppRuntime.runPromise(Auth.Service.use((auth) => auth.get(PRODUCT_ID)))
  await AppRuntime.runPromise(Auth.Service.use((auth) => auth.remove(PRODUCT_ID)))
  const revoked =
    credential?.type !== "device" ||
    (await revokeDeviceAuthorization(credential.accessToken).then(
      () => true,
      () => false,
    ))
  return { revoked }
}

export async function status() {
  return AppRuntime.runPromise(
    Auth.Service.use((auth) => auth.get(PRODUCT_ID)).pipe(Effect.map((auth) => auth?.type === "device")),
  )
}

export async function validate(signal?: AbortSignal) {
  const credential = await AppRuntime.runPromise(Auth.Service.use((auth) => auth.get(PRODUCT_ID)))
  if (credential?.type !== "device") return false
  return validateDeviceAuthorization(credential.accessToken, undefined, signal)
}

export async function usage(signal?: AbortSignal) {
  const stored = await AppRuntime.runPromise(Auth.Service.use((auth) => auth.get(PRODUCT_ID)))
  const credential = deviceCredential(stored)
  if (!credential) throw new Error("Sign in with /login to check usage.")
  return fetchUsage(credential.accessToken, fetch, signal)
}

export class SignedOutError extends Error {
  override name = "SignedOutError"
}

export async function confidentialHeaders(signedOut = "Sign in with /login to check attestation.") {
  const stored = await AppRuntime.runPromise(Auth.Service.use((auth) => auth.get(PRODUCT_ID)))
  const credential = deviceCredential(stored)
  if (!credential) throw new SignedOutError(signedOut)
  const { clientHeaders } = await import("./client-headers")
  return new Headers({ ...clientHeaders(), authorization: `Bearer ${credential.accessToken}` })
}

export async function confidentialModels(headers: Headers, signal?: AbortSignal) {
  const res = await fetch(`${brandConfig().apiUrl}/models`, {
    headers,
    redirect: "error",
    signal: signal ?? AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error("Unable to load your models. Sign in again if your access expired.")
  const rows: any[] = (await res.json())?.data ?? []
  return rows
    .filter((r) => (r?.confidential === true || isE2eeModelId(r?.id)) && r.enabled === true && typeof r.id === "string")
    .map((r) => ({ id: r.id as string, name: typeof r.name === "string" && r.name ? r.name : (r.id as string) }))
}

export async function attestation(signal?: AbortSignal) {
  const headers = await confidentialHeaders()
  const { runAttestation } = await import("./tee/client")
  const base = brandConfig().apiUrl
  const row = (await confidentialModels(headers, signal))[0]
  if (!row) throw new Error("No end-to-end encrypted model is available right now.")
  const report = await runAttestation({ model: row.id, base, headers, fetch, signal })
  return { model: row.name, ...report }
}
export type AttestationResult = Awaited<ReturnType<typeof attestation>>
