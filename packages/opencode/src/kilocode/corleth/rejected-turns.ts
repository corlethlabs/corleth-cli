import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { frame } from "@/kilocode/provider/error"
import { PRODUCT_ID } from "./index"

export function rejected(info: SessionV1.Assistant) {
  if (info.providerID !== PRODUCT_ID) return false
  if (info.finish === "content-filter") return true
  if (info.error?.name !== "APIError") return false
  const body = info.error.data.responseBody
  if (!body) return false
  try {
    return frame(JSON.parse(body)).error?.code === "content_filter"
  } catch {
    return false
  }
}

export function context(input: SessionV1.WithParts[]) {
  const denied = new Set(
    input.flatMap(({ info }) => (info.role === "assistant" && rejected(info) ? [info.parentID] : [])),
  )
  if (!denied.size) return input
  return input.filter(({ info }) => !denied.has(info.role === "assistant" ? info.parentID : info.id))
}
