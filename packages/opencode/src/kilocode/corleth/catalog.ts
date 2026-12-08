import { brandConfig, hostedProviderDefinition } from "./index"
import { clientHeaders } from "./client-headers"
import { isE2eeModelId, registerConfidentialModel } from "./tee/client"
export async function authorizedHostedProvider(
  credential: { type: string; accessToken?: string } | undefined,
  fetcher: typeof fetch = fetch,
) {
  const provider = hostedProviderDefinition()
  provider.models = {}
  if (credential?.type !== "device" || !credential.accessToken) return provider
  const response = await fetcher(`${brandConfig().apiUrl}/models`, {
    headers: { ...clientHeaders(), authorization: `Bearer ${credential.accessToken}` },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new Error("Unable to load your models. Sign in again if your access expired.")
  const raw = await response.text()
  if (raw.length > 131072) throw new Error("Model catalog too large")
  const data = JSON.parse(raw).data
  if (!Array.isArray(data)) throw new Error("Invalid model catalog")
  for (const row of data) {
    if (row.enabled !== true || typeof row.id !== "string" || row.id === "corleth-reserve-small") continue
    const model = {
      id: row.id,
      providerID: "corleth-labs",
      api: { id: row.id, url: brandConfig().apiUrl, npm: "@ai-sdk/openai-compatible" },
      name: row.name || row.id,
      family: row.family || "corleth",
      capabilities: {
        temperature: row.capabilities?.temperature === true,
        reasoning: row.capabilities?.reasoning === true,
        attachment: row.capabilities?.attachments === true,
        toolcall: row.capabilities?.tool_calling === true,
        input: Object.fromEntries(
          ["text", "image", "audio", "video", "pdf"].map((kind) => [
            kind,
            row.capabilities?.input?.includes(kind) === true,
          ]),
        ),
        output: Object.fromEntries(
          ["text", "image", "audio", "video", "pdf"].map((kind) => [
            kind,
            row.capabilities?.output?.includes(kind) === true,
          ]),
        ),
        interleaved: false,
      },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      limit: {
        context: row.context_window || 100000,
        input: row.max_input_tokens || 100000,
        output: row.max_output_tokens || 32768,
      },
      status: "active",
      options: {},
      headers: clientHeaders(),
      release_date: "",
      variants: Object.fromEntries(
        ["default", ...(row.reasoning_levels || [])].map((effort: string) => [
          effort,
          effort === "default" ? {} : { reasoningEffort: effort },
        ]),
      ),
    }
    if (row.confidential === true || isE2eeModelId(row.id)) registerConfidentialModel(row.id)
    provider.models[row.id] = model as any
  }
  return provider
}
