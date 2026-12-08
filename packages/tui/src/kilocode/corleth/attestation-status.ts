import { createSignal } from "solid-js"

export type AttestationStatus = {
  checking?: "hardware" | "gpu"
  refresh?: boolean
  result?: "verified" | "failed"
}

export type AttestationNotice = { label: string; done: boolean }

const VERIFIED_FOR = 2500

const [notice, setNotice] = createSignal<AttestationNotice>()
let timer: ReturnType<typeof setTimeout> | undefined

export function attestationLabel(status: AttestationStatus) {
  if (status.checking === "gpu") return "Verifying the secure GPU"
  return status.refresh ? "Re-verifying secure hardware" : "Encrypting · verifying secure hardware"
}

export function setAttestation(status: AttestationStatus) {
  if (timer) clearTimeout(timer)
  timer = undefined
  if (status.checking) return void setNotice({ label: attestationLabel(status), done: false })
  if (status.result !== "verified") return void setNotice(undefined)
  setNotice({ label: "Verified · end-to-end encrypted", done: true })
  timer = setTimeout(() => setNotice(undefined), VERIFIED_FOR)
  timer.unref?.()
}

export const attestationNotice = notice

const HEX = "0123456789abcdef"

export function cipherFrame(random: () => number = Math.random) {
  const byte = () => HEX[Math.floor(random() * 16)]! + HEX[Math.floor(random() * 16)]!
  return `${byte()}·${byte()}·${byte()}`
}
