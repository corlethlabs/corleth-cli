export function compactText(message: { summary?: boolean; error?: unknown; time: { completed?: number } }, text: string) {
  if (!message.summary) return text
  if (message.error) return "Compaction interrupted"
  return message.time.completed ? "Compacted" : "Compacting…"
}
