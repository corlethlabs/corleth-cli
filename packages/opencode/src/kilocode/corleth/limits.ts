import { APEX_MODEL_ID } from "@opencode-ai/core/kilocode/corleth/models"

export const APEX_DEFAULT_OUTPUT_TOKENS = 32_768
export const APEX_MAX_OUTPUT_TOKENS = 32_768

export function hostedOutputTokens(id: string) {
  return id === APEX_MODEL_ID ? APEX_DEFAULT_OUTPUT_TOKENS : 32_768
}
