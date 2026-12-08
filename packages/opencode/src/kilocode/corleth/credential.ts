import { Option, Schema } from "effect"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { brandConfig } from "./index"
import { isDeviceAccessToken } from "./device-auth"

export class Device extends Schema.Class<Device>("CorlethDeviceAuth")({
  type: Schema.Literal("device"),
  accessToken: Schema.String,
  apiBase: Schema.String,
  dashboardOrigin: Schema.String,
  expiresAt: NonNegativeInt,
}) {}

const decode = Schema.decodeUnknownOption(Device)

export function deviceCredential(value: unknown): Device | undefined {
  const credential = Option.getOrUndefined(decode(value))
  if (!credential || !isDeviceAccessToken(credential.accessToken)) return
  const brand = brandConfig()
  if (credential.apiBase !== brand.apiUrl || credential.dashboardOrigin !== new URL(brand.dashboardUrl).origin) return
  if (credential.expiresAt <= Date.now()) return
  return credential
}
