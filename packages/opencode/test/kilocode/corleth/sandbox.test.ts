import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import { SandboxStore } from "@/kilocode/sandbox/store"
import { SandboxPreference } from "@/kilocode/sandbox/preference"
import { SessionID } from "@/session/schema"

const files = (root: string) =>
  fs.readdir(root, { recursive: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return []
    throw err
  })

test("Corleth keeps sandbox authority and preferences in memory without relaxing confinement", async () => {
  const invoked = process.env.CORLETH_CODE_INVOKED
  process.env.CORLETH_CODE_INVOKED = "1"
  const id = SessionID.make("ses_corleth_ephemeral_policy")
  const other = SessionID.make("ses_corleth_other_policy")
  const directory = "/synthetic/corleth-sandbox-test"
  const snapshot: SandboxStore.Snapshot = {
    enabled: true,
    mode: "deny",
    allowedHosts: [],
    writablePaths: [],
    version: 2,
  }
  const before = await Promise.all([files(SandboxStore.root), files(SandboxPreference.root)])
  try {
    await SandboxStore.write(directory, id, snapshot)
    snapshot.enabled = false
    expect(await SandboxStore.read(directory, id)).toEqual({ ...snapshot, enabled: true })
    const value = await SandboxStore.read(directory, id)
    value!.writablePaths.push("/must-not-leak-into-authority")
    expect((await SandboxStore.read(directory, id))!.writablePaths).toEqual([])
    await SandboxStore.write(directory, other, { ...snapshot, enabled: true })
    await SandboxStore.remove(directory, id)
    expect(await SandboxStore.read(directory, id)).toBeUndefined()
    expect((await SandboxStore.read(directory, other))!.enabled).toBe(true)
    await SandboxStore.dispose(other)
    expect(await SandboxStore.read(directory, other)).toBeUndefined()
    await SandboxPreference.write(directory, true)
    expect(await SandboxPreference.read(directory)).toBe(true)
    await SandboxPreference.write(directory, false)
    expect(await SandboxPreference.read(directory)).toBe(false)
    expect(await Promise.all([files(SandboxStore.root), files(SandboxPreference.root)])).toEqual(before)
  } finally {
    await SandboxStore.dispose(id)
    await SandboxStore.dispose(other)
    if (invoked === undefined) delete process.env.CORLETH_CODE_INVOKED
    else process.env.CORLETH_CODE_INVOKED = invoked
  }
})
