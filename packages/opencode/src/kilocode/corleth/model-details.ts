import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"

export function details(model: object) {
  return JSON.stringify(
    model,
    isCorleth() ? (key, value) => (key === "cost" || key === "avgAttemptCostUsd" ? undefined : value) : undefined,
    2,
  )
}
