import type { LanguageModelV3FilePart, LanguageModelV3Prompt } from "@ai-sdk/provider"

export const IMAGE_LIMIT = 10
export const IMAGE_BYTES = 18 * 1024 * 1024

function size(part: LanguageModelV3FilePart) {
  if (part.data instanceof Uint8Array) return part.data.byteLength
  if (typeof part.data === "string") return Buffer.byteLength(part.data, "base64")
  if (part.data.protocol !== "data:") return 0
  return Buffer.byteLength(part.data.href.slice(part.data.href.indexOf(",") + 1), "base64")
}

export function rollingImages(prompt: LanguageModelV3Prompt): LanguageModelV3Prompt {
  const selected = new Set<string>()
  const budget = { count: 0, bytes: 0 }
  for (let message = prompt.length - 1; message >= 0; message--) {
    const entry = prompt[message]
    if (entry.role !== "user") continue
    for (let index = entry.content.length - 1; index >= 0; index--) {
      const part = entry.content[index]
      if (part.type !== "file" || !part.mediaType.startsWith("image/")) continue
      const bytes = size(part)
      if (budget.count >= IMAGE_LIMIT || budget.bytes + bytes > IMAGE_BYTES) continue
      selected.add(`${message}:${index}`)
      budget.count++
      budget.bytes += bytes
    }
  }
  return prompt.map((message, index) => {
    if (message.role !== "user") return message
    return {
      ...message,
      content: message.content.map((part, position) => {
        if (part.type !== "file" || !part.mediaType.startsWith("image/") || selected.has(`${index}:${position}`))
          return part
        return {
          type: "text" as const,
          text: `[Image not included in this request${part.filename ? `: ${part.filename}` : ""}. The rolling image budget keeps up to ${IMAGE_LIMIT} recent images within 18 MiB. The original remains in local session history. Re-read the file or ask the user to reattach it if its visual details are needed.]`,
        }
      }),
    }
  })
}
