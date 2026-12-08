import { createEffect, createSignal, onCleanup } from "solid-js"
import { useTheme } from "../../context/theme"
import { appearance } from "./waiting"
import { choose } from "./waiting-words"

export function WaitingIndicator(props: { animated: boolean }) {
  const { theme } = useTheme()
  const [tick, set] = createSignal(0)
  const [word, select] = createSignal(choose())
  createEffect(() => {
    set(0)
    if (!props.animated) return
    const timer = setInterval(() => {
      const next = set((value) => value + 1)
      if (next % 20 === 0) select((previous) => choose(previous))
    }, 160)
    onCleanup(() => clearInterval(timer))
  })
  return (
    <box flexDirection="row" gap={1}>
      <text fg={theme.primary}>{props.animated ? appearance(tick(), word()).frame : "*"}</text>
      <text fg={theme.textMuted}>{appearance(tick(), word()).word}</text>
    </box>
  )
}
