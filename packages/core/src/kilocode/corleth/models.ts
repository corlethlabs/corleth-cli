export const MUSE_MODEL_ID = "meta/muse-spark-1.3-contributor"
export const CORE_MODEL_ID = "corleth-labs/orren-1-core"
export const APEX_MODEL_ID = "corleth-labs/orren-2"
export const SPARK_MODEL_ID = "corleth-labs/spark"
export const DEEPSEEK_MODEL_ID = "deepseek/deepseek-v4.1-flash"
export const ORREN_PRO_MODEL_ID = "corleth-labs/orren-2-pro"
export const OUTPOST_MODEL_ID = "corleth-labs/outpost-1"
export const ORREN_PRO_FAST_MODEL_ID = "corleth-labs/orren-2-pro:fast"
export const ORREN_PRIME_PREVIEW_MODEL_ID = "corleth-labs/orren-2-prime"
export const ORREN_SLOW_MODEL_ID = "corleth-labs/orren-2:slow"
export const ORREN_PRO_SLOW_MODEL_ID = "corleth-labs/orren-2-pro:slow"
export const TURBO_MODEL_ID = "corleth-labs/orren-3-turbo"
export const TURBO_FAST_MODEL_ID = "corleth-labs/orren-3-turbo:fast"
export const isTurbo = (id: string | undefined) => id === TURBO_MODEL_ID || id === TURBO_FAST_MODEL_ID
export const ORREN3_MODEL_ID = "corleth-labs/orren-3"
export const ORREN3_FAST_MODEL_ID = "corleth-labs/orren-3:fast"
export const ORREN3_MAX_MODEL_ID = "corleth-labs/orren-3-max"
export const ORREN3_IDS = [
  TURBO_MODEL_ID,
  TURBO_FAST_MODEL_ID,
  ORREN3_MODEL_ID,
  ORREN3_FAST_MODEL_ID,
  ORREN3_MAX_MODEL_ID,
]
declare const CORLETH_SPARK_ONLY_RELEASE: boolean
export const isOrren3 = (id: string | undefined) =>
  !(typeof CORLETH_SPARK_ONLY_RELEASE !== "undefined" && CORLETH_SPARK_ONLY_RELEASE) &&
  typeof id === "string" &&
  ORREN3_IDS.includes(id)
export const hasFast = (_id: string | undefined) => false
export const MODEL_ORDER = [
  SPARK_MODEL_ID,
  DEEPSEEK_MODEL_ID,
  APEX_MODEL_ID,
  ORREN_SLOW_MODEL_ID,
  ORREN_PRO_MODEL_ID,
  ORREN_PRO_SLOW_MODEL_ID,
  ORREN_PRO_FAST_MODEL_ID,
  ORREN_PRIME_PREVIEW_MODEL_ID,
]
export const legacyModel = (id: string) =>
  [
    APEX_MODEL_ID,
    ORREN_SLOW_MODEL_ID,
    ORREN_PRO_MODEL_ID,
    ORREN_PRO_SLOW_MODEL_ID,
    ORREN_PRO_FAST_MODEL_ID,
    ORREN_PRIME_PREVIEW_MODEL_ID,
  ].includes(id)
export function groupedModels<T extends { modelID: string; category?: string; footer?: string }>(items: T[]) {
  return items
    .filter((item) => !item.modelID.endsWith(":fast"))
    .sort((a, b) => modelOrder(a.modelID) - modelOrder(b.modelID))
    .map((item) => ({
      ...item,
      ...("title" in item && typeof item.title === "string" ? { title: item.title.replace(/(?: ·)? Fast$/, "") } : {}),
      category:
        item.modelID === DEEPSEEK_MODEL_ID
          ? "External models"
          : legacyModel(item.modelID)
            ? "Legacy models"
            : item.modelID.startsWith("corleth-")
              ? "Corleth"
              : "Models",
      footer: legacyModel(item.modelID) ? "50% less usage" : item.footer,
    }))
}
const providerID = "corleth-labs"
export function parseCorlethModel(value: string) {
  if (isOrren3(value) || MODEL_ORDER.includes(value)) return { providerID, modelID: value }
  if (!value.startsWith(providerID + "/")) return
  const modelID = value.slice(providerID.length + 1)
  if (isOrren3(modelID) || MODEL_ORDER.includes(modelID)) return { providerID, modelID }
}

export function normalizeModelRef<T extends { providerID: string; modelID: string }>(ref: T): T {
  const next = parseCorlethModel(`${ref.providerID}/${ref.modelID}`)
  return next ? { ...ref, ...next } : ref
}

export function normalizeModelState(value: Record<string, unknown>) {
  const ref = (item: unknown): unknown => {
    if (!item || typeof item !== "object") return item
    if (
      !("providerID" in item) ||
      typeof item.providerID !== "string" ||
      !("modelID" in item) ||
      typeof item.modelID !== "string"
    )
      return item
    return normalizeModelRef(item as { providerID: string; modelID: string })
  }
  const result = { ...value }
  for (const key of ["recent", "favorite"]) if (Array.isArray(value[key])) result[key] = value[key].map(ref)
  if (value.model && typeof value.model === "object")
    result.model = Object.fromEntries(Object.entries(value.model).map(([key, item]) => [key, ref(item)]))
  if (value.variant && typeof value.variant === "object") {
    const variants = Object.entries(value.variant)
    const migrated = variants.map(([key, mode]) => {
      const model = parseCorlethModel(key)
      return [model ? `${model.providerID}/${model.modelID}` : key, mode] as const
    })
    result.variant = Object.fromEntries([
      ...migrated,
      ...variants.filter(([key]) => MODEL_ORDER.some((id) => key === `${providerID}/${id}`)),
    ])
  }
  return result
}

export function modelOrder(id: string) {
  const order = [
    "deepseek-v4.1-flash-1017",
    "corleth-reserve",
    "corleth-reserve-small",
    SPARK_MODEL_ID,
    ...ORREN3_IDS,
    ...MODEL_ORDER.slice(1),
  ]
  const index = order.indexOf(id)
  return index < 0 ? order.length : index
}

export function orderedModels<T extends { id: string }>(models: readonly T[]) {
  return [...models].sort((a, b) => modelOrder(a.id) - modelOrder(b.id))
}
export const modes = ["default", "none", "minimal", "low", "medium", "high", "xhigh", "max"] as const

export function modelPrivacy(model: string | undefined) {
  if (model === MUSE_MODEL_ID) {
    return {
      retained: true,
      summary: "Full data retention",
      title: "Full data retention",
      label: "Full data retention · prompts, code, outputs, and history may be used for training",
      notice:
        "Muse retains all prompts, outputs, code, tool results, and conversation history, including earlier messages in this session. These may be used for training. Do not send confidential data. Enable data-retention models in Dashboard → Account before using Muse. Disabling the setting cannot delete data already sent.",
    }
  }
  return undefined
}

export function reasoningTitle(_model: string | undefined, variant: string) {
  if (variant === "none") return "Off"
  if (variant === "xhigh") return "XHigh"
  return variant.charAt(0).toUpperCase() + variant.slice(1)
}

export function defaultVariant(variants: string[]) {
  if (variants.includes("default")) return "default"
  if (variants.includes("none")) return "none"
  if (variants.length === 2 && variants.includes("low") && variants.includes("high")) return "high"
  return variants.includes("max") ? "max" : variants.includes("xhigh") ? "xhigh" : variants[0]
}
