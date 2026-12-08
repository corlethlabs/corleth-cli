import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { useDialog } from "../../ui/dialog"
import { useTheme } from "../../context/theme"
import { Toast, useToast } from "../../ui/toast"
import { Logo } from "../../component/logo"
import { useBindings } from "../../keymap"
import { useClipboard } from "../../context/clipboard"
import { useSync } from "../../context/sync"
import type { Usage } from "@/kilocode/corleth/usage"
import type { AttestationResult } from "@/kilocode/corleth/account"

type DeviceLink = { userCode: string; verificationUrl: string }
export type AccountActions = {
  usage?: (signal?: AbortSignal) => Promise<Usage>
  attestation?: (signal?: AbortSignal) => Promise<AttestationResult>
  login: (notify: (link: DeviceLink) => void, signal: AbortSignal) => Promise<void>
  logout: () => Promise<{ revoked: boolean }>
  status: () => Promise<boolean>
  validate: (signal?: AbortSignal) => Promise<boolean>
  openBrowser: (url: string) => Promise<boolean>
}

function DeviceLogin(props: { account: AccountActions; onSuccess: () => void; onCancel: () => void }) {
  const sync = useSync()
  const { theme } = useTheme()
  const clipboard = useClipboard()
  let controller: AbortController | undefined
  const [link, setLink] = createSignal<DeviceLink>()
  const [error, setError] = createSignal<string>()
  const [notice, setNotice] = createSignal<string>()
  onCleanup(() => controller?.abort())
  async function copyLink() {
    const value = link()
    if (!value) return
    if (!clipboard.write) {
      setNotice("Select the link below and copy it with your terminal.")
      return
    }
    await clipboard.write(value.verificationUrl).then(
      () => setNotice("Link sent to clipboard. Or select the link below."),
      () => setNotice("Select the link below and copy it with your terminal."),
    )
  }
  async function openLink() {
    const value = link()
    if (!value) return
    const pending = controller
    const opened = await props.account.openBrowser(value.verificationUrl).catch(() => false)
    if (pending?.signal.aborted) return
    setNotice(
      opened
        ? "Browser requested. You can also copy the link below."
        : "No local browser? Copy the link below to your own device.",
    )
  }
  async function start() {
    controller?.abort()
    const pending = new AbortController()
    controller = pending
    setLink(undefined)
    setError(undefined)
    setNotice(undefined)
    try {
      await props.account.login((value) => {
        if (pending.signal.aborted) return
        setLink(value)
        void openLink()
      }, pending.signal)
      if (!pending.signal.aborted) await sync.bootstrap({ fatal: false })
      if (!pending.signal.aborted) props.onSuccess()
    } catch {
      if (!pending.signal.aborted) setError("Sign-in did not complete. Press Enter to try again.")
    }
  }
  onMount(() => void start())
  useBindings(() => ({
    enabled: Boolean(error()),
    bindings: [{ key: "return", desc: "Retry sign-in", group: "Account", cmd: () => void start() }],
  }))
  useBindings(() => ({
    enabled: Boolean(link()),
    bindings: [
      { key: "c", desc: "Copy sign-in link", group: "Account", cmd: () => void copyLink() },
      { key: "o", desc: "Open sign-in link", group: "Account", cmd: () => void openLink() },
    ],
  }))
  return (
    <box paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.text}>
          <b>Sign in to Corleth Labs</b>
        </text>
        <text fg={theme.textMuted} onMouseUp={props.onCancel}>
          esc cancel
        </text>
      </box>
      <Show when={link()} fallback={<text fg={theme.textMuted}>Requesting a device link...</text>}>
        {(value) => (
          <>
            <text fg={theme.textMuted} wrapMode="word">
              {notice() ?? "Open or copy this link to sign in:"}
            </text>
            <text fg={theme.primary} wrapMode="char">
              {value().verificationUrl}
            </text>
            <text fg={theme.text}>
              Confirm device code: <b>{value().userCode}</b>
            </text>
            <box flexDirection="row" gap={3}>
              <text fg={theme.primary} onMouseUp={() => void copyLink()}>
                c copy link
              </text>
              <text fg={theme.primary} onMouseUp={() => void openLink()}>
                o open browser
              </text>
            </box>
            <text fg={theme.textMuted}>Waiting for approval...</text>
          </>
        )}
      </Show>
      <Show when={error()}>{(message) => <text fg={theme.error}>{message()}</text>}</Show>
    </box>
  )
}

export function DialogLogin(props: { account: AccountActions }) {
  const dialog = useDialog()
  const toast = useToast()
  return (
    <DeviceLogin
      account={props.account}
      onCancel={() => dialog.clear()}
      onSuccess={() => {
        toast.show({ variant: "success", message: "Signed in to Corleth Labs." })
        dialog.clear()
      }}
    />
  )
}

export function SignIn(props: {
  account: AccountActions
  checking: boolean
  error?: string
  onRetry: () => void
  onSuccess: () => void
}) {
  const { theme } = useTheme()
  const [active, setActive] = createSignal(false)
  useBindings(() => ({
    enabled: !props.checking && !active(),
    bindings: [
      {
        key: "return",
        desc: "Sign in to continue",
        group: "Account",
        cmd: () => (props.error ? props.onRetry() : setActive(true)),
      },
    ],
  }))
  useBindings(() => ({
    enabled: active(),
    bindings: [{ key: "escape", desc: "Cancel sign-in", group: "Account", cmd: () => setActive(false) }],
  }))
  return (
    <box flexGrow={1} alignItems="center" justifyContent="center" padding={1} gap={1}>
      <Logo compact={active()} />
      <text fg={theme.text}>
        <b>Sign in to continue</b>
      </text>
      <box width="100%" maxWidth={70} gap={1}>
        <Show when={!props.checking} fallback={<text fg={theme.textMuted}>Checking your sign-in...</text>}>
          <Show
            when={active()}
            fallback={
              <box gap={1} alignItems="center">
                <Show when={props.error}>
                  <text fg={theme.error} wrapMode="word">
                    {props.error}
                  </text>
                </Show>
                <text fg={theme.text}>{props.error ? "Press Enter to retry" : "Press Enter to sign in"}</text>
              </box>
            }
          >
            <DeviceLogin account={props.account} onCancel={() => setActive(false)} onSuccess={props.onSuccess} />
          </Show>
        </Show>
      </box>
      <text fg={theme.textMuted}>ctrl+c quit</text>
      <Toast />
    </box>
  )
}
