import { afterEach, expect, test } from "bun:test" // kilocode_change
import path from "path"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { appendText, readJson, readText, writeJsonAtomic, writeText } from "../../src/util/persistence"

const corlethInvoked = process.env.CORLETH_CODE_INVOKED // kilocode_change

// kilocode_change start
afterEach(() => {
  if (corlethInvoked === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = corlethInvoked
})
// kilocode_change end

test("persistence creates parent directories and supports text, append, and JSON", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "opencode-tui-persistence-"))
  try {
    const textPath = path.join(root, "nested", "state.jsonl")
    await writeText(textPath, "one\n")
    await appendText(textPath, "two\n")
    expect(await readText(textPath)).toBe("one\ntwo\n")

    const jsonPath = path.join(root, "other", "state.json")
    await writeJsonAtomic(jsonPath, { value: 1 })
    expect(await readJson<{ value: number }>(jsonPath)).toEqual({ value: 1 })
    await writeJsonAtomic(jsonPath, { value: 2 })
    expect(await readJson<{ value: number }>(jsonPath)).toEqual({ value: 2 })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// kilocode_change start
test("Corleth keeps TUI persistence in memory", async () => {
  process.env.CORLETH_CODE_INVOKED = "1"
  const root = await mkdtemp(path.join(tmpdir(), "corleth-tui-persistence-"))
  try {
    const textPath = path.join(root, "nested", "state.jsonl")
    const jsonPath = path.join(root, "other", "state.json")
    await writeText(textPath, "one\n")
    await appendText(textPath, "two\n")
    await writeJsonAtomic(jsonPath, { value: 1 })

    expect(await readText(textPath)).toBe("")
    expect(await readJson<Record<string, unknown>>(jsonPath)).toEqual({})
    expect(await Bun.file(textPath).exists()).toBe(false)
    expect(await Bun.file(jsonPath).exists()).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
// kilocode_change end
