import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { useTheme } from "../../context/theme"
import { cipherFrame, type AttestationNotice } from "./attestation-status"

export function AttestationIndicator(props: { notice: AttestationNotice; animated: boolean }) {
  const { theme } = useTheme()
  const [frame, setFrame] = createSignal(cipherFrame())
  createEffect(() => {
    if (!props.animated || props.notice.done) return
    const timer = setInterval(() => setFrame(cipherFrame()), 90)
    onCleanup(() => clearInterval(timer))
  })
  return (
    <box flexDirection="row" gap={1}>
      <Show when={!props.notice.done} fallback={<text fg={theme.success}>✓</text>}>
        <text fg={theme.primary}>{frame()}</text>
      </Show>
      <text fg={props.notice.done ? theme.success : theme.textMuted}>
        {props.notice.label + (props.notice.done ? "" : "…")}
      </text>
    </box>
  )
}
