import { wrapLanguageModel } from "ai"
import type { LanguageModelV3, LanguageModelV3FilePart } from "@ai-sdk/provider"
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product"
import { rollingImages } from "./image-budget"

const limit = 4 * 1024 * 1024

function video(part: LanguageModelV3FilePart) {
  if (!["video/mp4", "video/webm"].includes(part.mediaType))
    throw new Error("Video attachments must be MP4 or WebM, up to 4 MiB.")
  const url = part.data instanceof URL ? part.data.href : undefined
  if (url && !url.startsWith(`data:${part.mediaType};base64,`))
    throw new Error("Attach a local video file. Remote video URLs are not supported.")
  const data =
    part.data instanceof URL
      ? part.data.href.slice(part.data.href.indexOf(",") + 1)
      : typeof part.data === "string"
        ? part.data
        : Buffer.from(part.data).toString("base64")
  if (!data || data.length > Math.ceil(limit / 3) * 4 || Buffer.byteLength(data, "base64") > limit)
    throw new Error("Video attachments must be non-empty and no larger than 4 MiB.")
  return {
    ...part,
    mediaType: "image/png",
    data: new Uint8Array(),
    providerOptions: {
      ...part.providerOptions,
      openaiCompatible: {
        ...part.providerOptions?.openaiCompatible,
        type: "video_url",
        image_url: undefined,
        video_url: { url: `data:${part.mediaType};base64,${data}` },
      },
    },
  }
}

export function hostedLanguage(
  language: LanguageModelV3,
  model: {
    id?: string
    providerID: string
    api: { npm: string }
    capabilities: { input: { image?: boolean; video: boolean } }
  },
) {
  if (
    !isCorleth() ||
    model.providerID !== "corleth-labs" ||
    model.api.npm !== "@ai-sdk/openai-compatible" ||
    (!model.capabilities.input.image && !model.capabilities.input.video)
  )
    return language
  return wrapLanguageModel({
    model: language,
    middleware: {
      specificationVersion: "v3",
      overrideSupportedUrls: async ({ model: language }) => ({
        ...(await language.supportedUrls),
        ...(model.capabilities.input.video ? { "video/*": [/.*/] } : {}),
      }),
      transformParams: async ({ params }) => ({
        ...params,
        prompt: rollingImages(params.prompt).map((message) =>
          message.role !== "user"
            ? message
            : {
                ...message,
                content: message.content.map((part) =>
                  model.capabilities.input.video && part.type === "file" && part.mediaType.startsWith("video/")
                    ? video(part)
                    : part,
                ),
              },
        ),
      }),
    },
  })
}
