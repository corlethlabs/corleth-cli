import path from "path"
import { appendFile, mkdir, rename, rm } from "fs/promises"
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product" // kilocode_change

export function readText(filePath: string) {
  if (isCorleth()) return Promise.resolve("") // kilocode_change
  return Bun.file(filePath).text()
}

export function readJson<T>(filePath: string) {
  if (isCorleth()) return Promise.resolve({} as T) // kilocode_change
  return Bun.file(filePath).json() as Promise<T>
}

export async function writeText(filePath: string, content: string) {
  if (isCorleth()) return // kilocode_change
  await mkdir(path.dirname(filePath), { recursive: true })
  await Bun.write(filePath, content)
}

export async function appendText(filePath: string, content: string) {
  if (isCorleth()) return // kilocode_change
  await mkdir(path.dirname(filePath), { recursive: true })
  await appendFile(filePath, content)
}

export async function writeJsonAtomic(filePath: string, value: unknown) {
  if (isCorleth()) return // kilocode_change
  await mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  await Bun.write(temporary, JSON.stringify(value)).catch(async (error) => {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  })
  await rename(temporary, filePath).catch(async (error) => {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  })
}
