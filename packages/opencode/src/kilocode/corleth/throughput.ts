import type { Message, Part } from "@kilocode/sdk/v2"

export function responseSpeed(input: {
  model?: { modelID: string; providerID: string }
  messages: ReadonlyArray<Message>
  parts: (id: string) => ReadonlyArray<Part>
}) {
  if (!input.model) return {}
  const seen = new Set<string>()
  let tokens = 0
  let elapsed = 0
  for (const message of input.messages) {
    if (message.role !== "assistant") continue
    if (message.modelID !== input.model.modelID || message.providerID !== input.model.providerID) continue
    for (const part of input.parts(message.id)) {
      if (part.type !== "step-finish" || seen.has(part.id)) continue
      seen.add(part.id)
      const duration = part.time?.elapsed
      const generated = part.tokens.output + part.tokens.reasoning
      if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) continue
      if (!Number.isFinite(generated) || generated <= 0) continue
      tokens += generated
      elapsed += duration
    }
  }
  return elapsed > 0 ? { generation: (tokens * 1000) / elapsed } : {}
}
