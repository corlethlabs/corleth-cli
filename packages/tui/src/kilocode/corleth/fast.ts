import { hasFast } from "@opencode-ai/core/kilocode/corleth/models"

export function fastTarget(id: string | undefined) {
  if (!id || !hasFast(id)) return
  return id.endsWith(":fast") ? id.slice(0, -5) : id + ":fast"
}

export function fastCommand(current: () => string | undefined, change: (id: string) => void) {
  return {
    name: "corleth.fast",
    title: current()?.endsWith(":fast") ? "Disable Fast mode" : "Enable Fast mode",
    category: "Model",
    slashName: "fast",
    hidden: !hasFast(current()),
    run: () => {
      const target = fastTarget(current())
      if (target) change(target)
    },
  }
}
