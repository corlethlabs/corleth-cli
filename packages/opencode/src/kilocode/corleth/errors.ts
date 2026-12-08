import { APICallError } from "ai"
import type { MetadataExtractor } from "@ai-sdk/openai-compatible"
import { frame } from "@/kilocode/provider/error"

const statuses: Record<string, number> = {
  content_filter: 403,
  apex_credits_exhausted: 402,
  apex_pricing_unavailable: 503,
  model_unavailable: 503,
  model_busy: 429,
  queue_full: 429,
  model_error: 502,
  model_timeout: 504,
  request_timeout: 504,
}

export const corlethErrors: MetadataExtractor = {
  extractMetadata: async () => undefined,
  createStreamExtractor: () => {
    let started = false
    return {
      processChunk(chunk) {
        const value = frame(chunk)
        if (Array.isArray(value.choices)) {
          for (const choice of value.choices) {
            const delta = choice?.delta
            if (!delta) continue
            started ||=
              (typeof delta.content === "string" && delta.content.length > 0) ||
              (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) ||
              Boolean(delta.function_call)
          }
        }
        const error = value.error
        if (typeof error?.message !== "string" || typeof error.code !== "string") return
        const status =
          (Object.hasOwn(statuses, error.code) ? statuses[error.code] : undefined) ??
          (typeof error.status === "number" &&
          Number.isInteger(error.status) &&
          error.status >= 400 &&
          error.status < 600
            ? error.status
            : undefined)
        if (!status) return
        const transient = status === 429 || status >= 500
        const retry = transient && !started && error.retryable !== false
        const wait =
          typeof error.retry_after === "number" && Number.isSafeInteger(error.retry_after) && error.retry_after >= 0
            ? error.retry_after
            : undefined
        throw new APICallError({
          message: error.message,
          url: "",
          requestBodyValues: {},
          statusCode: transient && !retry ? undefined : status,
          responseHeaders: wait === undefined ? undefined : { "retry-after": String(wait) },
          responseBody: JSON.stringify({
            error: { code: error.code, message: error.message, status, retryable: retry },
          }),
          isRetryable: retry,
        })
      },
      buildMetadata: () => undefined,
    }
  },
}
