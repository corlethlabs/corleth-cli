export * as LocalSessions from "./sessions"

import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync } from "node:fs"
import { join } from "node:path"

export function path(data: string, override?: string) {
  return override === ":memory:" ? override : join(data, "sessions.db")
}

function privateFile(filename: string, create: boolean) {
  const entry = lstatSync(filename, { throwIfNoEntry: false })
  if (!entry && !create) return
  if (entry && (!entry.isFile() || entry.nlink !== 1)) {
    throw new Error(`Local session storage must be a regular, unlinked file: ${filename}`)
  }

  const fd = (() => {
    try {
      return openSync(
        filename,
        constants.O_RDONLY | (create ? constants.O_CREAT : 0) | (constants.O_NOFOLLOW ?? 0),
        0o600,
      )
    } catch (error) {
      if (!create && error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    }
  })()
  if (fd === undefined) return
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink > 1 || (create && stat.nlink !== 1)) {
      throw new Error(`Unsafe local session storage: ${filename}`)
    }
    if (process.platform !== "win32") fchmodSync(fd, 0o600)
  } finally {
    closeSync(fd)
  }
}

export function prepare(filename: string) {
  if (filename === ":memory:") return
  privateFile(filename + "-wal", false)
  privateFile(filename + "-shm", false)
  privateFile(filename, true)
}
