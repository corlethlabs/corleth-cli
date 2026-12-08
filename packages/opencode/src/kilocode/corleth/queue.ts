export interface QueueStatus {
  position?: number
  status?: string
  sessionID?: string
  requestID?: string
}

export type QueueStatusObserver = (status: QueueStatus) => void

let observer: QueueStatusObserver | undefined

export function setQueueStatusObserver(next: QueueStatusObserver | undefined) {
  observer = next
  return () => {
    if (observer === next) observer = undefined
  }
}

export function reportQueueStatus(status: QueueStatus) {
  observer?.(status)
}

export function parseQueueStatus(value: string | null | undefined): QueueStatus | undefined {
  if (!value) return undefined
  try {
    const data = JSON.parse(value) as Record<string, unknown>
    const position =
      typeof data.queue_position === "number"
        ? data.queue_position
        : typeof data.position === "number"
          ? data.position
          : undefined
    const status =
      typeof data.queue_status === "string"
        ? data.queue_status
        : typeof data.status === "string"
          ? data.status
          : undefined
    return position === undefined && status === undefined ? undefined : { position, status }
  } catch {
    return undefined
  }
}

export function queueStatusFromHeaders(headers: Headers): QueueStatus | undefined {
  const metadata = parseQueueStatus(headers.get("x-corleth-queue"))
  if (metadata) return metadata
  const rawPosition = headers.get("x-corleth-queue-position")
  const position = rawPosition === null ? undefined : Number(rawPosition)
  const status = headers.get("x-corleth-queue-status") ?? undefined
  return Number.isFinite(position) || status
    ? { position: Number.isFinite(position) ? position : undefined, status }
    : undefined
}

export function observeQueueComments(
  response: Response,
  onStatus: (status: QueueStatus) => void,
  onFinish?: () => void,
): Response {
  const headerStatus = queueStatusFromHeaders(response.headers)
  if (headerStatus) onStatus(headerStatus)
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    onFinish?.()
    return response
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ""
  const inspect = (flush = false) => {
    if (flush) pending += decoder.decode()
    const lines = pending.split(/\r?\n/)
    const remainder = lines.pop() ?? ""
    pending = flush || remainder.length > 4096 ? "" : remainder
    if (flush && remainder) lines.push(remainder)
    for (const line of lines) {
      if (!line.startsWith(":")) continue
      const status = parseQueueStatus(line.slice(1).trim())
      if (status) onStatus(status)
    }
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const item = await reader.read()
        if (item.done) {
          inspect(true)
          onFinish?.()
          controller.close()
          return
        }
        pending += decoder.decode(item.value, { stream: true })
        inspect()
        controller.enqueue(item.value)
      } catch (error) {
        onFinish?.()
        controller.error(error)
      }
    },
    cancel(reason) {
      onFinish?.()
      return reader.cancel(reason)
    },
  })
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}
