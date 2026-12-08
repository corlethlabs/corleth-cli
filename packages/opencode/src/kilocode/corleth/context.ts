export const hostedCompaction = {
  auto: true,
  prune: false,
  reserved: 36_864,
  preserve_recent_tokens: 32_768,
}

export function outputReserve(output: number, reserved = hostedCompaction.reserved) {
  return Math.max(reserved, output + (reserved === hostedCompaction.reserved ? 4096 : 0))
}

let automatic: boolean | undefined

export function contextMode() {
  return automatic === false ? "manual" : "auto"
}

export function setContextMode(mode: "auto" | "manual") {
  if (mode !== "auto" && mode !== "manual") throw new Error("Invalid context mode")
  automatic = mode === "auto"
  return contextMode()
}

export function automaticCompaction(configured?: boolean) {
  return automatic ?? configured ?? true
}
