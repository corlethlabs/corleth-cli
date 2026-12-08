import { createSignal, onMount } from "solid-js"
import { usePermission } from "../../context/permission"
import { useDialog } from "../../ui/dialog"
import { DialogConfirm } from "../../ui/dialog-confirm"
import { DialogSelect } from "../../ui/dialog-select"
import { useToast } from "../../ui/toast"

type PermissionMode = "standard" | "always"
export type PermissionActions = {
  get: () => Promise<PermissionMode>
  set: (mode: PermissionMode) => Promise<PermissionMode>
}

export function DialogPermissions(props: { actions: PermissionActions }) {
  const dialog = useDialog()
  const permission = usePermission()
  const toast = useToast()
  const [current, setCurrent] = createSignal<PermissionMode>()
  const [busy, setBusy] = createSignal(false)
  onMount(
    () =>
      void props.actions
        .get()
        .then((mode) => {
          setCurrent(mode)
          permission.set(mode === "always" ? "auto" : "normal")
        })
        .catch(() =>
          toast.show({ variant: "error", message: "Could not read permissions. Reopen /permissions to retry." }),
        ),
  )

  async function choose(mode: PermissionMode) {
    if (!current() || busy()) return
    if (mode === current()) return dialog.clear()
    setBusy(true)
    if (mode === "always") {
      const confirmed = await DialogConfirm.show(
        dialog,
        "Always approve?",
        "Run tool actions without asking, including commands and file changes normally denied by CLI rules. " +
          "Only use this in a workspace you trust. OS and sandbox restrictions still apply. Resets on CLI exit.",
      )
      if (!confirmed) return
    }
    try {
      const selected = await props.actions.set(mode)
      permission.set(selected === "always" ? "auto" : "normal")
      dialog.clear()
      toast.show({
        variant: "success",
        message:
          selected === "always"
            ? "Always approve enabled for this CLI run."
            : "Standard permissions restored. Running commands are not cancelled.",
      })
    } catch {
      setBusy(false)
      toast.show({ variant: "error", message: "Could not change permissions. Reopen /permissions to retry." })
    }
  }

  return (
    <DialogSelect<PermissionMode>
      title="Permissions"
      current={current()}
      flat={true}
      renderFilter={false}
      options={[
        {
          value: "standard",
          title: "Standard",
          description: "Normal approval rules",
          onSelect: () => void choose("standard"),
        },
        {
          value: "always",
          title: "Always approve",
          description: "Run tool actions without asking",
          onSelect: () => void choose("always"),
        },
      ]}
      footer={
        <text>
          Current: {current() === "always" ? "Always approve" : current() === "standard" ? "Standard" : "Loading…"}.
          Standard is the default on restart.
        </text>
      }
    />
  )
}
