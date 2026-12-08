import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { AttestationResult } from "@/kilocode/corleth/account"
import { attestationLines } from "@/kilocode/corleth/tee/report"
import { useTheme } from "../../context/theme"
import { useDialog } from "../../ui/dialog"

export function DialogAttestation(props: { load: (signal?: AbortSignal) => Promise<AttestationResult> }) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const controller = new AbortController()
  const [data, setData] = createSignal<AttestationResult>()
  const [error, setError] = createSignal<string>()
  onCleanup(() => controller.abort())
  onMount(
    () =>
      void props
        .load(controller.signal)
        .then((value) => {
          if (!controller.signal.aborted) setData(value)
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Attestation failed.")
        }),
  )
  return (
    <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.text}>
          <b>Attestation</b>
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <Show
        when={data()}
        fallback={
          <Show
            when={error()}
            fallback={
              <text fg={theme.textMuted}>Verifying the CPU and GPU TEEs and sending an encrypted test request…</text>
            }
          >
            {(message) => <text fg={theme.error}>{message()}</text>}
          </Show>
        }
      >
        {(result) => (
          <box flexDirection="column" gap={1}>
            <text fg={theme.success}>
              <b>✓ Verified</b>
              <span style={{ fg: theme.textMuted }}> · hardware-attested and end-to-end encrypted</span>
            </text>
            <box flexDirection="column">
              <For each={attestationLines(result())}>
                {(line) => (
                  <box flexDirection="row">
                    <box width={18} flexShrink={0}>
                      <text fg={theme.textMuted}>{line.label}</text>
                    </box>
                    <box flexGrow={1} flexShrink={1}>
                      <text fg={line.warn ? theme.warning : theme.text}>{line.value}</text>
                    </box>
                  </box>
                )}
              </For>
            </box>
            <text fg={theme.textMuted}>
              Every reply gets the same audit: its signed receipt and the GPU machine that served it are verified before
              the reply completes or the next request is sent.
            </text>
          </box>
        )}
      </Show>
    </box>
  )
}
