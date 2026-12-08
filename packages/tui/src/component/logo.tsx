import { KiloLogo } from "./kilo-logo" // kilocode_change
// kilocode_change start
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"
import { CorlethLogo } from "../kilocode/corleth/logo"
// kilocode_change end

// kilocode_change start
export function Logo(props: { compact?: boolean } = {}) {
  if (isCorleth()) return <CorlethLogo {...props} />
  // kilocode_change end
  return <KiloLogo /> // kilocode_change
}
