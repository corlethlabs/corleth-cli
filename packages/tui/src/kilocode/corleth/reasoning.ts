declare const CORLETH_SPARK_ONLY_RELEASE: boolean
export const privateReasoning = (model?: string) => model === "corleth-labs/spark" || /^corleth-labs\/orren-3(?:$|[-:])/.test(model ?? "")
export function visibleReasoning(text: string, model?: string) {
  if (privateReasoning(model)) return ""
  const content = text.replace("[REDACTED]", "").trim()
  if (typeof CORLETH_SPARK_ONLY_RELEASE !== "undefined" && CORLETH_SPARK_ONLY_RELEASE) return content
  return /^[.\s…]+$/.test(content) ? "" : content
}
