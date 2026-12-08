import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { For } from "solid-js"
import { CORLETH_LOGO, CORLETH_LOGO_COMPACT, CORLETH_LOGO_ASCII } from "@opencode-ai/core/kilocode/corleth/logo"
import { useTheme } from "../../context/theme"

export function CorlethLogo(props: { compact?: boolean }) {
  const { theme } = useTheme()
  const dimensions = useTerminalDimensions()
  const ascii =
    process.env.TERM === "dumb" ||
    /^(?:C|POSIX)$/.test(process.env.LC_ALL || process.env.LC_CTYPE || process.env.LANG || "")
  const lines = () =>
    ascii ? CORLETH_LOGO_ASCII : props.compact || dimensions().height < 34 ? CORLETH_LOGO_COMPACT : CORLETH_LOGO
  return (
    <box alignItems="center" gap={1} flexShrink={0}>
      <box>
        <For each={lines()}>
          {(line) => (
            <text fg={theme.primary} selectable={false}>
              {line}
            </text>
          )}
        </For>
      </box>
      <text fg={theme.text} attributes={TextAttributes.BOLD}>
        CORLETH LABS
      </text>
    </box>
  )
}
