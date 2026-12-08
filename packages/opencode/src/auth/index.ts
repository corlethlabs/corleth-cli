import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import path from "path"
import { Effect, Layer, Record, Result, Schema, Context } from "effect" // kilocode_change
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Telemetry } from "@kilocode/kilo-telemetry" // kilocode_change
import { isCorleth, PRODUCT_ID } from "@/kilocode/corleth" // kilocode_change
import { Device, deviceCredential } from "@/kilocode/corleth/credential" // kilocode_change
export { Device } from "@/kilocode/corleth/credential" // kilocode_change

export const OAUTH_DUMMY_KEY = "kilo-oauth-dummy-key" // kilocode_change

const file = () => path.join(Global.Path.data, isCorleth() ? "corleth-auth.json" : "auth.json") // kilocode_change

const fail = (message: string) => (cause: unknown) => new AuthError({ message, cause })

// kilocode_change start
function allowed<T>(data: Record<string, T>) {
  if (!isCorleth()) return data
  const credential = data[PRODUCT_ID]
  return credential === undefined ? {} : { [PRODUCT_ID]: credential }
}
// kilocode_change end

export class Oauth extends Schema.Class<Oauth>("OAuth")({
  type: Schema.Literal("oauth"),
  refresh: Schema.String,
  access: Schema.String,
  expires: NonNegativeInt,
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
}) {}

export class Api extends Schema.Class<Api>("ApiAuth")({
  type: Schema.Literal("api"),
  key: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}) {}

export class WellKnown extends Schema.Class<WellKnown>("WellKnownAuth")({
  type: Schema.Literal("wellknown"),
  key: Schema.String,
  token: Schema.String,
}) {}

// kilocode_change start
export const Info = Schema.Union([Oauth, Api, WellKnown, Device]).annotate({
  discriminator: "type",
  identifier: "Auth",
// kilocode_change end
}) // kilocode_change
export type Info = Schema.Schema.Type<typeof Info>

export class AuthError extends Schema.TaggedErrorClass<AuthError>()("AuthError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface Interface {
  readonly get: (providerID: string) => Effect.Effect<Info | undefined, AuthError>
  readonly all: () => Effect.Effect<Record<string, Info>, AuthError>
  readonly set: (key: string, info: Info) => Effect.Effect<void, AuthError>
  readonly remove: (key: string) => Effect.Effect<void, AuthError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Auth") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fsys = yield* FSUtil.Service
    const decode = Schema.decodeUnknownOption(Info)

    const all = Effect.fn("Auth.all")(function* () {
      if (!isCorleth() && process.env.KILO_AUTH_CONTENT) { // kilocode_change
        // kilocode_change
        try {
          return allowed(JSON.parse(process.env.KILO_AUTH_CONTENT) as Record<string, Info>) // kilocode_change
        } catch (err) {}
      }

      // kilocode_change start
      const data = (yield* fsys.readJson(file()).pipe(Effect.orElseSucceed(() => ({})))) as Record<string, unknown>
      if (isCorleth()) {
        const credential = deviceCredential(data[PRODUCT_ID])
        return credential ? { [PRODUCT_ID]: credential } : {}
      }
      return allowed(Record.filterMap(data, (value) => Result.fromOption(decode(value), () => undefined)))
      // kilocode_change end
    })

    const get = Effect.fn("Auth.get")(function* (providerID: string) {
      return (yield* all())[providerID]
    })

    const set = Effect.fn("Auth.set")(function* (key: string, info: Info) {
      const norm = key.replace(/\/+$/, "")
      // kilocode_change start
      if (isCorleth() && norm !== PRODUCT_ID) {
        return yield* Effect.fail(new AuthError({ message: "Corleth only persists its hosted-service credential" }))
      }
      if (isCorleth() && info.type !== "device") {
        return yield* Effect.fail(new AuthError({ message: "Corleth only persists device-login credentials" }))
      }
      if (isCorleth() && !deviceCredential(info)) {
        return yield* Effect.fail(new AuthError({ message: "invalid Corleth device-login credential" }))
      }
      // kilocode_change end
      const data = yield* all()
      if (norm !== key) delete data[key]
      delete data[norm + "/"]
      yield* fsys
        .writeJson(file(), { ...data, [norm]: info }, 0o600) // kilocode_change
        .pipe(Effect.mapError(fail("Failed to write auth data")))
    })

    const remove = Effect.fn("Auth.remove")(function* (key: string) {
      const norm = key.replace(/\/+$/, "")
      if (isCorleth() && norm !== PRODUCT_ID) return // kilocode_change
      const data = yield* all()
      delete data[key]
      delete data[norm]
      yield* fsys.writeJson(file(), data, 0o600).pipe(Effect.mapError(fail("Failed to write auth data"))) // kilocode_change

      // kilocode_change start - Track logout and reset telemetry identity for Kilo
      if (key === "kilo") {
        yield* Effect.promise(() => Telemetry.updateIdentity(null))
      }
      Telemetry.trackAuthLogout(key)
      // kilocode_change end
    })

    return Service.of({ get, all, set, remove })
  }),
)

export const node = LayerNode.make({ service: Service, layer: layer, deps: [FSUtil.node] })
export const defaultLayer = layer.pipe(Layer.provide(FSUtil.defaultLayer)) // kilocode_change - legacy Kilo runtime compatibility

export * as Auth from "."
