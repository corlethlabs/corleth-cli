import { createSignal, onMount } from "solid-js"
import { DialogSelect } from "../../ui/dialog-select"
import { useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { useLocal } from "../../context/local"
import { useSync } from "../../context/sync"

export type ContextActions = {
  get: () => Promise<"auto" | "manual">
  set: (mode: "auto" | "manual") => Promise<"auto" | "manual">
}

export function DialogContext(props: { actions: ContextActions }) {
  const dialog = useDialog()
  const toast = useToast()
  const local = useLocal()
  const sync = useSync()
  const window = () => {
    const current = local.model.current()
    return (
      sync.data.provider.find((provider) => provider.id === current?.providerID)?.models[current?.modelID ?? ""]?.limit
        .context ?? 131_072
    )
  }
  const description = () =>
    `Compact near ${Math.floor((window() - 36_864) / 1000)}k; keep a summary plus roughly 32k recent tokens.`
  const [current, setCurrent] = createSignal<"auto" | "manual">()
  onMount(
    () =>
      void props.actions
        .get()
        .then(setCurrent)
        .catch(() => toast.show({ variant: "error", message: "Could not read context mode. Choose a mode to retry." })),
  )
  async function choose(mode: "auto" | "manual") {
    try {
      await props.actions.set(mode)
      dialog.clear()
      toast.show({
        variant: "success",
        message: mode === "auto" ? description() : "Manual context mode. Use /compact before the context window fills.",
      })
    } catch {
      toast.show({ variant: "error", message: "Could not change context mode." })
    }
  }
  return (
    <DialogSelect<"auto" | "manual">
      title={`Context · ${window().toLocaleString("en-US")} tokens`}
      current={current()}
      flat={true}
      options={[
        {
          value: "auto",
          title: "Automatic · preserve recent context",
          description: description(),
          onSelect: () => void choose("auto"),
        },
        {
          value: "manual",
          title: "Manual · use /compact yourself",
          description: "No automatic threshold compaction. Requests can fail if the window fills.",
          onSelect: () => void choose("manual"),
        },
      ]}
      footer={
        <text>
          Current: {current() ?? "unknown"}. Full window includes input, reasoning and answer. Preference lasts until
          CLI exit.
        </text>
      }
    />
  )
}
