import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { Database } from "@opencode-ai/core/database/database"
import { init } from "../../../src/storage/db.bun"
import { pendingSessionMigrations } from "../../../src/kilocode/corleth/session-migrations"

test("legacy readers reopen the real core session schema without replaying migrations", async () => {
  const root = await mkdtemp(join(tmpdir(), "corleth-session-migrations-"))
  const file = join(root, "sessions.db")
  try {
    await Effect.runPromise(
      Effect.scoped(
        Database.Service.use(({ db }) => db.run("SELECT 1")).pipe(Effect.provide(Database.layerFromPath(file))),
      ),
    )
    const db = init(file)
    try {
      const entries = [
        {
          name: "20260511173437_session-metadata",
          timestamp: 1778520877000,
          sql: "ALTER TABLE session ADD metadata text",
        },
      ]
      expect(pendingSessionMigrations(db, entries)).toEqual([])
      migrate(db, pendingSessionMigrations(db, entries))
      expect(
        db.all<{ name: string }>(sql`PRAGMA table_info('session')`).filter((column) => column.name === "metadata"),
      ).toHaveLength(1)
      const pending = [{ name: "20990101000000_future", timestamp: 1, sql: "SELECT 1" }]
      expect(pendingSessionMigrations(db, pending)).toEqual(pending)
    } finally {
      db.$client.close()
    }
    await Effect.runPromise(
      Effect.scoped(
        Database.Service.use(({ db }) => db.run("SELECT metadata FROM session")).pipe(
          Effect.provide(Database.layerFromPath(file)),
        ),
      ),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("does not skip legacy-only migrations without a core journal", () => {
  const db = init(":memory:")
  try {
    const entries = [{ name: "synthetic", sql: "SELECT 1" }]
    expect(pendingSessionMigrations(db, entries)).toEqual(entries)
  } finally {
    db.$client.close()
  }
})
