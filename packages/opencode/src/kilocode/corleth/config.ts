export function hostedConfig(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value
  const result = { ...value } as Record<string, unknown>
  for (const key of [
    "provider", "model", "small_model", "enabled_providers", "disabled_providers",
    "plugin", "plugin_origins", "mcp", "share", "autoshare", "snapshot", "lsp",
    "formatter", "skills", "references", "reference", "autoupdate",
  ]) delete result[key]
  if (result.experimental && typeof result.experimental === "object" && !Array.isArray(result.experimental)) {
    const experimental = { ...result.experimental } as Record<string, unknown>
    delete experimental.openTelemetry
    result.experimental = experimental
  }
  return result
}
