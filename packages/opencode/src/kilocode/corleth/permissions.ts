import { Deferred, Effect } from "effect"
import type { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"

export type PermissionMode = "standard" | "always"

type Pending = {
  info: PermissionV1.Request
  deferred: Deferred.Deferred<void, PermissionV1.RejectedError | PermissionV1.CorrectedError>
  automated?: boolean
}
type Requests = {
  pending: Map<PermissionV1.ID, Pending>
  publish: (reply: {
    sessionID: PermissionV1.Request["sessionID"]
    requestID: PermissionV1.ID
    reply: "once"
  }) => Effect.Effect<void>
}

let mode: PermissionMode = "standard"
const requests = new Set<Requests>()
export const alwaysRule = { permission: "*", pattern: "*", action: "allow" } as const

export function permissionMode(): PermissionMode {
  return isCorleth() ? mode : "standard"
}

export function alwaysApprove() {
  return permissionMode() === "always"
}

export function trackPermissionRequests(input: Requests) {
  if (isCorleth()) requests.add(input)
  return () => {
    requests.delete(input)
  }
}

export const setPermissionMode = Effect.fn("Corleth.setPermissionMode")(function* (next: PermissionMode) {
  if (!isCorleth() || (next !== "standard" && next !== "always")) {
    return yield* Effect.die(new Error("Invalid Corleth permission mode"))
  }
  mode = next
  if (next === "standard") return next
  for (const { pending, publish } of requests) {
    for (const [id, entry] of pending) {
      pending.delete(id)
      entry.automated = true
      yield* Deferred.succeed(entry.deferred, undefined)
      yield* publish({ sessionID: entry.info.sessionID, requestID: id, reply: "once" })
    }
  }
  return next
}, Effect.uninterruptible)
