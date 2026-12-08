import type { AttestationResult } from "../account"

const when = (ms: number) =>
  new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })

export function attestationLines(r: AttestationResult) {
  const gpus = r.upstream.gpus
  const first = gpus[0]
  const name = [first?.arch, first?.model].filter(Boolean).join(" ") || "GPU"
  const lines: { label: string; value: string; warn?: boolean }[] = [
    { label: "Model", value: r.model },
    { label: "Encryption", value: `${r.encryption} to a TEE-attested key` },
    {
      label: "Gateway TEE",
      value: `Intel TDX CPU verified · TCB ${r.gateway.tcbStatus}`,
      warn: !r.gateway.tcbCurrent,
    },
    {
      label: "GPU machine TEE",
      value: `Intel TDX CPU verified · TCB ${r.upstream.cpu.tcbStatus}`,
      warn: !r.upstream.cpu.tcbCurrent,
    },
    {
      label: "GPUs",
      value: `${gpus.length} × NVIDIA ${name} verified by NVIDIA · confidential computing on`,
    },
    {
      label: "GPU checks",
      value: `measurements ${gpus.every((g) => g.measurementsMatch) ? "match" : "differ"} · secure boot ${
        gpus.every((g) => g.secureBoot) ? "on" : "off"
      } · debug ${gpus.every((g) => g.debugDisabled) ? "off" : "on"}`,
    },
  ]
  if (first?.driverVersion || first?.vbiosVersion)
    lines.push({ label: "Driver / VBIOS", value: `${first.driverVersion ?? "?"} / ${first.vbiosVersion ?? "?"}` })
  lines.push(
    { label: "Signed receipt", value: `${r.receiptId} · request and reply match` },
    { label: "Keys valid until", value: when(r.gateway.keysExpire) },
    { label: "Checked", value: `${when(r.checkedAt)} · ${(r.durationMs / 1000).toFixed(1)} s` },
  )
  return lines
}
