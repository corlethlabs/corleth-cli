import { InstallationVersion } from "@opencode-ai/core/installation/version"

export function clientHeaders() {
  return { "X-Corleth-Client": "corleth", "X-Corleth-Version": InstallationVersion }
}
