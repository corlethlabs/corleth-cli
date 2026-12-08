import { sql } from "drizzle-orm"
import type { SQLiteBunDatabase } from "drizzle-orm/bun-sqlite"

export function pendingSessionMigrations<T extends { name: string }>(db: SQLiteBunDatabase, entries: T[]): T[] {
  if (!db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'migration'`)) return entries
  const completed = new Set(db.all<{ id: string }>(sql`SELECT id FROM migration`).map((row) => row.id))
  return entries.filter((entry) => !completed.has(entry.name))
}
