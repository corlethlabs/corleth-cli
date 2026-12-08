export const PRODUCT_ID = "corleth-labs"
export const PRODUCT_MODEL_ID = "deepseek-v4.1-flash-1017"
export const PRODUCT_BINARY = "corleth"
export const LEGACY_BINARY = "kilo"

export { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"
import { PROTOTYPE_SERVICE_URL, serviceEndpoints } from "./service"
import {
  APEX_MODEL_ID,
  ORREN_PRO_MODEL_ID,
  ORREN_PRO_FAST_MODEL_ID,
  ORREN_PRIME_PREVIEW_MODEL_ID,
  SPARK_MODEL_ID,
  DEEPSEEK_MODEL_ID,
  ORREN_SLOW_MODEL_ID,
  ORREN_PRO_SLOW_MODEL_ID,
  ORREN3_IDS,
  ORREN3_MAX_MODEL_ID,
  isTurbo,
  orderedModels,
} from "@opencode-ai/core/kilocode/corleth/models"
import { APEX_MAX_OUTPUT_TOKENS } from "./limits"
import { clientHeaders } from "./client-headers"

declare const CORLETH_BUNDLED_SERVICE_URL: string
declare const CORLETH_SPARK_ONLY_RELEASE: boolean

export interface BrandConfig {
  id: typeof PRODUCT_ID
  displayName: string
  providerName: string
  apiUrl: string
  dashboardUrl: string
  releaseUrl: string
  deviceCodeUrl: string
  deviceTokenUrl: string
  revokeUrl: string
  configNamespace: string
}

function url(value: string, fallback: string) {
  const result = new URL(value.trim() || fallback)
  const loopback = ["127.0.0.1", "::1", "[::1]", "localhost"].includes(result.hostname)
  if (result.protocol !== "https:" && !(result.protocol === "http:" && loopback)) {
    throw new Error("Corleth Labs endpoints must use HTTPS (or loopback HTTP for development)")
  }
  result.pathname = result.pathname.replace(/\/+$/, "")
  return result.toString().replace(/\/+$/, "")
}

export function brandConfig(env: Record<string, string | undefined> = process.env): BrandConfig {
  const bundled =
    typeof CORLETH_BUNDLED_SERVICE_URL === "string" ? serviceEndpoints(CORLETH_BUNDLED_SERVICE_URL) : undefined
  const defaults = serviceEndpoints(PROTOTYPE_SERVICE_URL)
  const apiUrl = bundled?.apiUrl ?? url(env.CORLETH_SERVICE_API_URL ?? "", defaults.apiUrl)
  const dashboardUrl = bundled?.dashboardUrl ?? url(env.CORLETH_SERVICE_DASHBOARD_URL ?? "", defaults.dashboardUrl)
  const dashboardOrigin = new URL(dashboardUrl).origin
  return {
    id: PRODUCT_ID,
    displayName: "Corleth",
    providerName: "Corleth Labs",
    apiUrl,
    dashboardUrl,
    releaseUrl: bundled?.releaseUrl ?? url(env.CORLETH_SERVICE_RELEASE_URL ?? "", defaults.releaseUrl),
    deviceCodeUrl: `${dashboardOrigin}/oauth/device/code`,
    deviceTokenUrl: `${dashboardOrigin}/oauth/token`,
    revokeUrl: `${dashboardOrigin}/oauth/revoke`,
    configNamespace: env.CORLETH_SERVICE_CONFIG_NAMESPACE?.trim() || PRODUCT_ID,
  }
}

export function invokedBinary(
  argv = process.argv,
  env: Record<string, string | undefined> = process.env,
): typeof PRODUCT_BINARY | typeof LEGACY_BINARY {
  return isCorleth(env) ||
    argv.some((value) => value.endsWith(`/${PRODUCT_BINARY}`) || value.endsWith(`\\${PRODUCT_BINARY}`))
    ? PRODUCT_BINARY
    : LEGACY_BINARY
}

export function hostedProviderDefinition(
  env: Record<string, string | undefined> = process.env,
  prime = false,
  spark = false,
  turbo = false,
) {
  const brand = brandConfig(env)
  const previews = turbo && !(typeof CORLETH_SPARK_ONLY_RELEASE !== "undefined" && CORLETH_SPARK_ONLY_RELEASE)
  function external(id: string, name: string, responses: boolean) {
    return {
      id,
      providerID: PRODUCT_ID,
      api: { id, url: brand.apiUrl, npm: responses ? "@ai-sdk/openai" : "@ai-sdk/openai-compatible" },
      name,
      family: responses ? "muse" : "corleth",
      capabilities: {
        temperature: !responses,
        reasoning: true,
        attachment: true,
        toolcall: true,
        input: { text: true, audio: false, image: true, video: !responses, pdf: false },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      limit: { context: 1_048_576, output: responses ? 32_000 : 32_768 },
      status: "active" as const,
      options: responses
        ? { reasoningEffort: "xhigh", reasoningSummary: "auto", include: ["reasoning.encrypted_content"], store: false }
        : { reasoningEffort: "max" },
      headers: clientHeaders(),
      release_date: "",
      variants: responses
        ? {
            minimal: { reasoningEffort: "minimal" },
            low: { reasoningEffort: "low" },
            medium: { reasoningEffort: "medium" },
            high: { reasoningEffort: "high" },
            xhigh: { reasoningEffort: "xhigh" },
          }
        : {
            low: { reasoningEffort: "low" },
            high: { reasoningEffort: "high" },
            max: { reasoningEffort: "max" },
          },
    }
  }
  return {
    id: PRODUCT_ID,
    name: brand.providerName,
    source: "custom" as const,
    env: [],
    options: { baseURL: brand.apiUrl, includeUsage: true, timeout: false, headerTimeout: 45_000, chunkTimeout: 45_000 },
    models: Object.fromEntries(
      orderedModels([
        {
          ...external(DEEPSEEK_MODEL_ID, "DeepSeek V4.1 Flash", false),
          family: "deepseek",
          capabilities: {
            ...external(DEEPSEEK_MODEL_ID, "", false).capabilities,
            input: { text: true, image: true, audio: false, video: false, pdf: false },
          },
          limit: { context: 262_144, output: 32_768 },
          options: { reasoningEffort: "high" },
          variants: {
            low: { reasoningEffort: "low" },
            high: { reasoningEffort: "high" },
            max: { reasoningEffort: "max" },
          },
        },
        ...(previews
          ? ORREN3_IDS.map((id) => ({
              ...external(
                id,
                (isTurbo(id) ? "Orren 3 Turbo" : id === ORREN3_MAX_MODEL_ID ? "Orren 3 Max" : "Orren 3") +
                  (id.endsWith(":fast") ? " · Fast" : ""),
                false,
              ),
              family: "orren",
              capabilities: {
                ...external(id, "", false).capabilities,
                input: { text: true, image: true, audio: false, video: false, pdf: false },
                interleaved: { field: "reasoning_content" as const },
              },
              limit: { context: 262_144, output: 32_768 },
              options: { reasoningEffort: "high" },
              variants: { low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" } },
            }))
          : []),
        ...[
          { id: APEX_MODEL_ID, name: "Orren 2" },
          { id: ORREN_SLOW_MODEL_ID, name: "Orren 2 Slow" },
          { id: ORREN_PRO_MODEL_ID, name: "Orren 2 Pro" },
          { id: ORREN_PRO_SLOW_MODEL_ID, name: "Orren 2 Pro Slow" },
          { id: ORREN_PRO_FAST_MODEL_ID, name: "Orren 2 Pro · Fast" },
          ...(prime ? [{ id: ORREN_PRIME_PREVIEW_MODEL_ID, name: "Orren 2 Prime" }] : []),
          ...(spark ? [{ id: SPARK_MODEL_ID, name: "Orren 3 Spark" }] : []),
        ].map((model) => ({
          id: model.id,
          providerID: PRODUCT_ID,
          api: { id: model.id, url: brand.apiUrl, npm: "@ai-sdk/openai-compatible" },
          name: model.name,
          family: "orren",
          capabilities: {
            temperature: false,
            reasoning: true,
            attachment: true,
            toolcall: true,
            input: {
              text: true,
              audio: false,
              image: true,
              video: ![ORREN_PRO_FAST_MODEL_ID, ORREN_PRIME_PREVIEW_MODEL_ID, SPARK_MODEL_ID].includes(model.id),
              pdf: false,
            },
            output: { text: true, audio: false, image: false, video: false, pdf: false },
            interleaved: { field: "reasoning_content" as const },
          },
          cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
          limit: {
            context:
              model.id === SPARK_MODEL_ID
                ? 131_072
                : model.id === ORREN_PRIME_PREVIEW_MODEL_ID
                  ? 1_048_576
                  : [APEX_MODEL_ID, ORREN_SLOW_MODEL_ID].includes(model.id)
                    ? 262_144
                    : 524_288,
            output: model.id === SPARK_MODEL_ID ? 8192 : APEX_MAX_OUTPUT_TOKENS,
          },
          status: "active" as const,
          options: { reasoningEffort: model.id === SPARK_MODEL_ID ? "high" : "default" },
          headers: clientHeaders(),
          release_date: "",
          variants:
            model.id === SPARK_MODEL_ID
              ? { low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" } }
              : { default: { reasoningEffort: "default" } },
        })),
      ])
        .filter((model) => !model.id.endsWith(":fast"))
        .map((model) => [model.id, model]),
    ),
  }
}
