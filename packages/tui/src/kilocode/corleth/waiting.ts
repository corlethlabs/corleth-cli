import { privateReasoning, visibleReasoning } from "./reasoning"

type Message = { id: string; role: string; modelID?: string; error?: unknown; time?: { created: number; completed?: number } }
type Part = { type: string; text?: string; time?: { start: number; end?: number }; state?: { status: string } }

export function inlineThinking(status: string, messages: readonly Message[], parts: Record<string, readonly Part[] | undefined>) {
  if (status !== "busy") return false
  const turn = messages.findLastIndex((message) => message.role === "user")
  const message = messages.slice(turn + 1).findLast((message) => message.role === "assistant")
  if (!message || message.error || message.time?.completed !== undefined) return false
  const part = parts[message.id]?.at(-1)
  return part?.type === "reasoning" && part.time?.end === undefined &&
    (privateReasoning(message.modelID) || !!visibleReasoning(part.text ?? "", message.modelID))
}

export function waiting(
  status: string,
  messages: readonly Message[],
  parts: Record<string, readonly Part[] | undefined>,
  blocked = false,
) {
  if (status !== "busy" || blocked) return false
  const turn = messages.findLastIndex((message) => message.role === "user")
  if (turn < 0) return false
  const message = messages.slice(turn + 1).findLast((message) => message.role === "assistant")
  if (!message) return true
  if (message.error) return false
  if (message.time?.completed !== undefined) return true
  const current = parts[message.id] ?? []
  const step = current.findLastIndex((part) => part.type === "step-finish")
  return !current.slice(step + 1).some((part) => {
    if (part.type === "tool") return part.state?.status === "pending" || part.state?.status === "running"
    return false
  })
}

export const FRAMES = ["·", "✧", "✳", "✺", "✳", "✧"] as const
export function appearance(tick: number, word: string) {
  return { frame: FRAMES[tick % FRAMES.length]!, word: word + "..." }
}
