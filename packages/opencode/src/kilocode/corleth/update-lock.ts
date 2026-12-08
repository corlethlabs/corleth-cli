import { createHash } from "node:crypto"
import { createServer } from "node:net"

export async function updateLock(root: string) {
  const port = 49152 + createHash("sha256").update(root).digest().readUInt16BE(0) % 16384
  const server = createServer((socket) => socket.destroy())
  const ready = Promise.withResolvers<boolean>()
  server.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") ready.resolve(false)
    else ready.reject(error)
  })
  server.listen({ host: "127.0.0.1", port, exclusive: true }, () => ready.resolve(true))
  server.unref()
  if (!await ready.promise) return undefined
  return {
    alive: () => server.listening,
    release: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  }
}
