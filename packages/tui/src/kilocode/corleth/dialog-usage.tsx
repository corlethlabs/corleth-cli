import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { formatPercentage, type Usage } from "@/kilocode/corleth/usage"
import { useTheme } from "../../context/theme"
import { useDialog } from "../../ui/dialog"

function Meter(props: { value: number }) {
  const { theme } = useTheme()
  const filled = () => Math.round(Math.max(0, Math.min(100, props.value)) / 100 * 24)
  return <text><span fg={props.value >= 90 ? theme.warning : theme.primary}>{"━".repeat(filled())}</span><span fg={theme.border}>{"━".repeat(24 - filled())}</span></text>
}

export function UsageView(props: { usage: Usage }) {
  const { theme } = useTheme()
  return (
    <box flexDirection="column" gap={1}>
      <text fg={theme.text}><b>Daily Reserve</b></text>
      <Meter value={props.usage.weekly.used_credits / props.usage.weekly.limit_credits * 100} />
      <text fg={theme.text}>
        {formatPercentage(props.usage.weekly.used_credits, props.usage.weekly.limit_credits)} used today
      </text>
      <text fg={theme.textMuted}>
        {formatPercentage(props.usage.weekly.remaining_credits, props.usage.weekly.limit_credits, true)} available today
      </text>
      <text fg={theme.textMuted}>
        Resets {new Date(props.usage.weekly.resets_at).toLocaleDateString("en-US", {
          month: "short", day: "numeric", timeZone: "UTC",
        })} · UTC
      </text>
    </box>
  )
}

export function DialogUsage(props: { load: (signal?: AbortSignal) => Promise<Usage> }) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const controller = new AbortController()
  const [data, setData] = createSignal<Usage>()
  const [error, setError] = createSignal<string>()
  onCleanup(() => controller.abort())
  onMount(
    () =>
      void props
        .load(controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) setData(value)
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("Usage unavailable. Check /login, then reopen /usage.")
        }),
  )
  return (
    <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.text}>
          <b>Usage</b>
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <Show when={data()} fallback={<text fg={theme.textMuted}>{error() ?? "Loading usage…"}</text>}>
        {(usage) => <UsageView usage={usage()} />}
      </Show>
    </box>
  )
}
