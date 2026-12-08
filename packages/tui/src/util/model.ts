import type { Provider } from "@kilocode/sdk/v2"
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product" // kilocode_change
import { normalizeModelRef, parseCorlethModel } from "@opencode-ai/core/kilocode/corleth/models" // kilocode_change

export function parse(value: string) {
  const hosted = isCorleth() ? parseCorlethModel(value) : undefined // kilocode_change
  if (hosted) return hosted // kilocode_change
  const [providerID, ...modelID] = value.split("/")
  return { providerID, modelID: modelID.join("/") }
}

export function index(list: Provider[] | undefined) {
  return new Map((list ?? []).map((item) => [item.id, item] as const))
}

export function get(list: Provider[] | ReadonlyMap<string, Provider> | undefined, providerID: string, modelID: string) {
  // kilocode_change start
  if (isCorleth()) {
    const model = normalizeModelRef({ providerID, modelID })
    providerID = model.providerID
    modelID = model.modelID
  }
  // kilocode_change end
  const provider =
    list instanceof Map
      ? list.get(providerID)
      : Array.isArray(list)
        ? list.find((item) => item.id === providerID)
        : undefined
  return provider?.models[modelID]
}

export function name(
  list: Provider[] | ReadonlyMap<string, Provider> | undefined,
  providerID: string,
  modelID: string,
) {
  return get(list, providerID, modelID)?.name ?? modelID
}
