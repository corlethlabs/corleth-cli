import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import path from "path"
import { seedProject, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { ProjectV2 } from "@opencode-ai/core/project"
import { Session } from "../../src/session/session"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { Database } from "@opencode-ai/core/database/database"
import { eq } from "drizzle-orm"
import { InstanceRef } from "../../src/effect/instance-ref"
import { InstanceState } from "../../src/effect/instance-state"
import { AbsolutePath } from "@opencode-ai/core/schema"
import * as Log from "@opencode-ai/core/util/log"
import { WorktreeFamily } from "../../src/kilocode/worktree-family"
import { Git } from "../../src/git"
import { Project } from "../../src/project/project"

Log.init({ print: false })
const layer = LayerNode.compile(
  LayerNode.group([Session.node, SessionProjector.node, Database.node, Git.node, Project.node]),
)
const it = testEffect(layer)

describe("Kilo Session.list", () => {
  it.instance(
    "retains saved sessions in both picker modes for filesystem-root checkout metadata",
    () =>
      Effect.gen(function* () {
        yield* seedProject
        const ctx = yield* InstanceState.context
        const sessions = yield* Session.Service
        const { db } = yield* Database.Service
        const saved = yield* sessions.create({ title: "saved-in-open-folder" })
        const other = yield* sessions.create({ title: "saved-in-unrelated-folder" })
        const outside = yield* tmpdirScoped()
        // A session in another folder with the same project identity must not
        // leak into this fallback's current/all-worktrees listing.
        yield* db.update(SessionTable).set({ directory: outside }).where(eq(SessionTable.id, other.id))
        const root = path.parse(ctx.directory).root
        const directories = yield* WorktreeFamily.list().pipe(
          Effect.provideService(InstanceRef, {
            ...ctx,
            worktree: root,
            project: { ...ctx.project, worktree: root, vcs: "git" },
          }),
        )
        for (const currentDirectory of [ctx.directory, undefined]) {
          for (const search of [undefined, "saved-in-open"]) {
            const list = yield* sessions.listGlobal({
              projectID: ctx.project.id,
              directories,
              currentDirectory,
              roots: true,
              search,
            })
            expect(list.map((item) => item.id)).toContain(saved.id)
            expect(list.map((item) => item.id)).not.toContain(other.id)
          }
        }
      }),
    { git: true },
  )

  it.instance("includes directory matches from legacy project ids", () =>
    Effect.gen(function* () {
      yield* seedProject
      const ctx = yield* InstanceRef
      if (!ctx) return yield* Effect.die(new Error("missing test instance"))
      const sessions = yield* Session.Service
      const { db } = yield* Database.Service
      const session = yield* sessions.create({ title: "legacy-session" })
      const project = ProjectV2.ID.make("legacy-project")
      yield* db.insert(ProjectTable).values({
        id: project,
        worktree: AbsolutePath.make(ctx.directory),
        vcs: "git",
        time_created: Date.now(),
        time_updated: Date.now(),
        sandboxes: [],
      })
      yield* db.update(SessionTable).set({ project_id: project }).where(eq(SessionTable.id, session.id))
      const list = yield* sessions.list({ directory: ctx.directory })
      expect(list.map((item) => item.id)).toContain(session.id)
    }),
  )

  it.instance("matches legacy project ids through active sandboxes", () =>
    Effect.gen(function* () {
      yield* seedProject
      const ctx = yield* InstanceRef
      if (!ctx) return yield* Effect.die(new Error("missing test instance"))
      const sessions = yield* Session.Service
      const { db } = yield* Database.Service
      const session = yield* sessions.create({ title: "sandbox-session" })
      const project = ProjectV2.ID.make(`sandbox-project-${Date.now()}`)
      yield* db.insert(ProjectTable).values({
        id: project,
        worktree: AbsolutePath.make(path.join(ctx.directory, "removed-worktree")),
        vcs: "git",
        time_created: Date.now(),
        time_updated: Date.now(),
        sandboxes: [AbsolutePath.make(ctx.directory)],
      })
      yield* db.update(SessionTable).set({ project_id: project }).where(eq(SessionTable.id, session.id))
      const list = yield* Session.listGlobal({
        projectID: ctx.project.id,
        directories: [ctx.directory],
        roots: true,
      })
      expect(list.map((item) => item.id)).toContain(session.id)
    }),
  )
})
