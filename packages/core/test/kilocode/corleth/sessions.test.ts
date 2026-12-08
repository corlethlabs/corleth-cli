import { afterEach, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { LocalSessions } from "../../../src/kilocode/corleth/sessions"

const roots: string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "corleth-session-test-"))
  roots.push(root)
  return LocalSessions.path(root)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

test("local history has a stable product path, with an explicit memory-only test override", () => {
  expect(LocalSessions.path("data")).toBe(join("data", "sessions.db"))
  expect(LocalSessions.path("data", "old-upstream.db")).toBe(join("data", "sessions.db"))
  expect(LocalSessions.path("data", ":memory:")).toBe(":memory:")
  expect(() => LocalSessions.prepare(":memory:")).not.toThrow()
})

test("private SQLite history, WAL and deletion survive reopening", () => {
  const file = fixture()
  LocalSessions.prepare(file)
  const first = new Database(file)
  try {
    first.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE history (value TEXT)")
    first.query("INSERT INTO history VALUES (?)").run("synthetic transcript")
    if (process.platform !== "win32") {
      for (const suffix of ["", "-wal", "-shm"]) expect(statSync(file + suffix).mode & 0o777).toBe(0o600)
    }
    const second = new Database(file)
    try {
      expect(second.query("SELECT value FROM history").get()).toEqual({ value: "synthetic transcript" })
    } finally {
      second.close()
    }
  } finally {
    first.close()
  }
  LocalSessions.prepare(file)
  const reopened = new Database(file)
  try {
    expect(reopened.query("SELECT value FROM history").get()).toEqual({ value: "synthetic transcript" })
    reopened.exec("DELETE FROM history")
  } finally {
    reopened.close()
  }
  const deleted = new Database(file)
  try {
    expect(deleted.query("SELECT value FROM history").all()).toEqual([])
  } finally {
    deleted.close()
  }
})

test("tightens existing private-file permissions without changing the parent directory", () => {
  const file = fixture()
  for (const suffix of ["", "-wal", "-shm"]) {
    writeFileSync(file + suffix, "synthetic")
    chmodSync(file + suffix, 0o644)
  }
  const directory = join(file, "..")
  const before = statSync(directory).mode
  LocalSessions.prepare(file)
  for (const suffix of ["", "-wal", "-shm"]) {
    expect(readFileSync(file + suffix, "utf8")).toBe("synthetic")
    if (process.platform !== "win32") expect(statSync(file + suffix).mode & 0o777).toBe(0o600)
  }
  expect(statSync(directory).mode).toBe(before)
})

test("refuses linked databases and sidecars without following the target", () => {
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = fixture()
    const target = file + ".target"
    writeFileSync(target, "synthetic", { mode: 0o644 })
    const before = statSync(target).mode
    symlinkSync(target, file + suffix)
    expect(() => LocalSessions.prepare(file)).toThrow("regular, unlinked file")
    expect(readFileSync(target, "utf8")).toBe("synthetic")
    expect(statSync(target).mode).toBe(before)
  }
  const file = fixture()
  writeFileSync(file + ".target", "synthetic")
  linkSync(file + ".target", file)
  expect(() => LocalSessions.prepare(file)).toThrow("regular, unlinked file")
})

test("refuses non-file storage and does not create missing sidecars", () => {
  const file = fixture()
  mkdirSync(file)
  expect(() => LocalSessions.prepare(file)).toThrow("regular, unlinked file")
  const valid = fixture()
  LocalSessions.prepare(valid)
  expect(existsSync(valid + "-wal")).toBe(false)
  expect(existsSync(valid + "-shm")).toBe(false)
})
