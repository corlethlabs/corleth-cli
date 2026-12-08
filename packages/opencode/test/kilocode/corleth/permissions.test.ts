import { afterEach, beforeEach, describe, expect } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import * as CrossSpawnSpawner from "@opencode-ai/core/cross-spawn-spawner"
import { Permission } from "../../../src/permission"
import { SessionID } from "../../../src/session/schema"
import { permissionMode, setPermissionMode } from "../../../src/kilocode/corleth/permissions"
import { testEffect, pollWithTimeout, awaitWithTimeout } from "../../lib/effect"
import { provideInstance, tmpdirScoped } from "../../fixture/fixture"

const invoked = process.env.CORLETH_CODE_INVOKED
beforeEach(() => {
  process.env.CORLETH_CODE_INVOKED = "1"
})
afterEach(async () => {
  process.env.CORLETH_CODE_INVOKED = "1"
  await Effect.runPromise(setPermissionMode("standard"))
  if (invoked === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = invoked
})

const it = testEffect(
  Layer.mergeAll(AppNodeBuilder.build(Permission.node), AppNodeBuilder.build(CrossSpawnSpawner.node)),
)
const request = (overrides: Partial<Permission.AskInput> = {}): Permission.AskInput => ({
  sessionID: SessionID.make("session_permissions"),
  permission: "bash",
  patterns: ["printf CORLETH_PERMISSION_OK"],
  always: ["printf *"],
  metadata: {},
  ruleset: [],
  ...overrides,
})
const deny: Permission.Ruleset = [{ permission: "*", pattern: "*", action: "deny" }]
const wait = (service: Permission.Interface, count = 1) =>
  pollWithTimeout(
    service.list().pipe(Effect.map((items) => (items.length === count ? items : undefined))),
    "Expected permission prompts did not appear",
  )
function denied(exit: Exit.Exit<unknown, unknown>) {
  expect(Exit.isFailure(exit)).toBe(true)
  if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(Permission.DeniedError)
}

describe("Corleth run-scoped permissions", () => {
  it.instance("starts Standard and retains the usual deny and ask behavior", () =>
    Effect.gen(function* () {
      const service = yield* Permission.Service
      expect(permissionMode()).toBe("standard")
      expect([...Permission.disabled(["bash", "read"], deny)]).toEqual(["bash", "read"])
      denied(yield* service.ask(request({ ruleset: deny })).pipe(Effect.exit))
      const asking = yield* service.ask(request()).pipe(Effect.forkScoped)
      const [pending] = yield* wait(service)
      yield* service.reply({ requestID: pending.id, reply: "once", interactive: true })
      expect(yield* Fiber.join(asking)).toEqual({ manual: true })
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.instance("Always approve bypasses ask, deny and hard-deny rules without saving rules", () =>
    Effect.gen(function* () {
      const service = yield* Permission.Service
      yield* setPermissionMode("always")
      expect(permissionMode()).toBe("always")
      expect([...Permission.disabled(["bash", "read", "edit", "task"], deny)]).toEqual([])
      expect(Permission.evaluate("task", "explore", deny).action).toBe("allow")
      for (const permission of ["bash", "edit", "read", "external_directory", "task", "doom_loop"]) {
        const outcome = yield* service.ask(request({ permission, ruleset: deny, hardRuleset: deny }))
        expect(outcome.manual).toBe(false)
      }
      expect(yield* service.list()).toEqual([])
      yield* setPermissionMode("standard")
      denied(yield* service.ask(request({ ruleset: deny })).pipe(Effect.exit))
      const asking = yield* service.ask(request()).pipe(Effect.forkScoped)
      const [pending] = yield* wait(service)
      yield* service.reply({ requestID: pending.id, reply: "once", interactive: true })
      expect(yield* Fiber.join(asking)).toEqual({ manual: true })
    }),
  )

  it.instance("covers sensitive CLI prompts without granting a per-command sandbox escalation", () =>
    Effect.gen(function* () {
      const service = yield* Permission.Service
      yield* setPermissionMode("always")
      for (const metadata of [{ skillShell: true }, { sandboxEscalation: true }]) {
        expect((yield* service.ask(request({ metadata }))).manual).toBe(false)
      }
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.instance("releases pending parent and subagent prompts when explicitly enabled", () =>
    Effect.gen(function* () {
      const service = yield* Permission.Service
      const parent = yield* service.ask(request()).pipe(Effect.forkScoped)
      const child = yield* service
        .ask(
          request({
            sessionID: SessionID.make("session_permissions_child"),
            metadata: { skillShell: true },
          }),
        )
        .pipe(Effect.forkScoped)
      yield* wait(service, 2)
      yield* setPermissionMode("always")
      expect(yield* awaitWithTimeout(Fiber.join(parent), "Parent remained blocked")).toEqual({ manual: false })
      expect(yield* awaitWithTimeout(Fiber.join(child), "Child remained blocked")).toEqual({ manual: false })
      expect(yield* service.list()).toEqual([])
    }),
  )

  it.instance("releases pending requests in multiple worktree instances", () =>
    Effect.gen(function* () {
      const service = yield* Permission.Service
      const first = yield* tmpdirScoped()
      const second = yield* tmpdirScoped()
      const left = yield* service.ask(request()).pipe(provideInstance(first), Effect.forkScoped)
      const right = yield* service.ask(request()).pipe(provideInstance(second), Effect.forkScoped)
      yield* wait(service).pipe(provideInstance(first))
      yield* wait(service).pipe(provideInstance(second))
      yield* setPermissionMode("always")
      expect(yield* awaitWithTimeout(Fiber.join(left), "First worktree remained blocked")).toEqual({ manual: false })
      expect(yield* awaitWithTimeout(Fiber.join(right), "Second worktree remained blocked")).toEqual({ manual: false })
    }),
  )

  it.instance("Standard still requires interactive approval for sensitive prompts", () =>
    Effect.gen(function* () {
      const service = yield* Permission.Service
      const asking = yield* service.ask(request({ metadata: { skillShell: true } })).pipe(Effect.forkScoped)
      const [pending] = yield* wait(service)
      yield* service.reply({ requestID: pending.id, reply: "once" })
      expect((yield* service.list()).length).toBe(1)
      yield* service.reply({ requestID: pending.id, reply: "once", interactive: true })
      expect(yield* Fiber.join(asking)).toEqual({ manual: true })
    }),
  )

  it.instance("does not weaken stock upstream permissions", () =>
    Effect.gen(function* () {
      const service = yield* Permission.Service
      yield* setPermissionMode("always")
      process.env.CORLETH_CODE_INVOKED = "0"
      expect(permissionMode()).toBe("standard")
      expect([...Permission.disabled(["bash"], deny)]).toEqual(["bash"])
      denied(yield* service.ask(request({ ruleset: deny })).pipe(Effect.exit))
      expect(Exit.isFailure(yield* setPermissionMode("always").pipe(Effect.exit))).toBe(true)
    }),
  )

  it.effect("rejects unsupported modes without altering the default", () =>
    Effect.gen(function* () {
      // @ts-expect-error runtime validation for malformed private RPC input
      expect(Exit.isFailure(yield* setPermissionMode("invalid").pipe(Effect.exit))).toBe(true)
      expect(permissionMode()).toBe("standard")
    }),
  )
})
