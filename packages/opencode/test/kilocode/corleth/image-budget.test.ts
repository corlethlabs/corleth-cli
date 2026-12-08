import { describe, expect, test } from "bun:test"
import type { LanguageModelV3FilePart, LanguageModelV3Prompt } from "@ai-sdk/provider"
import { IMAGE_BYTES, IMAGE_LIMIT, rollingImages } from "../../../src/kilocode/corleth/image-budget"

const image = (index: number, data: LanguageModelV3FilePart["data"] = new Uint8Array([index])) => ({
  type: "file" as const,
  mediaType: "image/png",
  filename: `image-${index}.png`,
  data,
})
const files = (prompt: LanguageModelV3Prompt) =>
  prompt.flatMap((message) =>
    message.role === "user"
      ? message.content.filter((part) => part.type === "file" && part.mediaType.startsWith("image/"))
      : [],
  )

describe("rolling image budget", () => {
  test.each([0, 1, 4, 5, 10])("preserves all %i images below the budget", (count) => {
    const prompt: LanguageModelV3Prompt = [
      { role: "user", content: Array.from({ length: count }, (_, index) => image(index)) },
    ]
    expect(rollingImages(prompt)).toEqual(prompt)
  })

  test("keeps the newest ten images across user and synthetic tool turns without changing history", () => {
    const prompt: LanguageModelV3Prompt = [
      { role: "system", content: "Preserve system instructions." },
      {
        role: "user",
        content: [{ type: "text", text: "First question." }, ...Array.from({ length: 4 }, (_, i) => image(i))],
      },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "Previous reasoning." },
          { type: "tool-call", toolCallId: "call_read", toolName: "read", input: { filePath: "image-4.png" } },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_read",
            toolName: "read",
            output: { type: "text", value: "Tool text retained." },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "Images returned by tool." },
          ...Array.from({ length: 9 }, (_, i) => image(i + 4)),
        ],
      },
      { role: "user", content: [{ type: "text", text: "Continue." }] },
    ]
    const before = structuredClone(prompt)
    const output = rollingImages(prompt)
    expect(files(output)).toEqual(Array.from({ length: 10 }, (_, i) => image(i + 3)))
    expect(output[1]).toMatchObject({
      content: [
        { text: "First question." },
        { type: "text", text: expect.stringContaining("image-0.png") },
        { type: "text", text: expect.stringContaining("image-1.png") },
        { type: "text", text: expect.stringContaining("image-2.png") },
        image(3),
      ],
    })
    expect(output[0]).toBe(prompt[0])
    expect(output[2]).toBe(prompt[2])
    expect(output[3]).toBe(prompt[3])
    expect(output.at(-1)).toEqual(prompt.at(-1))
    expect(prompt).toEqual(before)
    expect(rollingImages(output)).toEqual(output)
  })

  test("remains usable after one hundred images and text-only follow-ups", () => {
    const prompt: LanguageModelV3Prompt = Array.from({ length: 100 }, (_, i) => ({ role: "user", content: [image(i)] }))
    const next = [...prompt, { role: "user" as const, content: [{ type: "text" as const, text: "Continue." }] }]
    expect(files(rollingImages(next))).toEqual(Array.from({ length: IMAGE_LIMIT }, (_, i) => image(i + 90)))
    expect(files(prompt)).toHaveLength(100)
    next.push({ role: "user", content: [image(100)] })
    expect(files(rollingImages(next))).toEqual(Array.from({ length: IMAGE_LIMIT }, (_, i) => image(i + 91)))
  })

  test("counts repeated references individually rather than overflowing with duplicate image objects", () => {
    const part = image(1)
    const output = rollingImages([{ role: "user", content: Array.from({ length: 11 }, () => part) }])
    expect(files(output)).toHaveLength(10)
    expect(output[0]).toMatchObject({ content: [{ type: "text" }, ...Array.from({ length: 10 }, () => part)] })
  })

  test("bounds image bytes in all three SDK encodings and favors recent attachments", () => {
    const data = Buffer.alloc(7 * 1024 * 1024)
    const prompt: LanguageModelV3Prompt = [
      {
        role: "user",
        content: [
          image(0, data),
          image(1, data.toString("base64")),
          image(2, new URL(`data:image/png;base64,${data.toString("base64")}`)),
        ],
      },
    ]
    expect(files(rollingImages(prompt))).toEqual([
      image(1, data.toString("base64")),
      image(2, new URL(`data:image/png;base64,${data.toString("base64")}`)),
    ])
    expect(files(prompt)).toHaveLength(3)
  })

  test("replaces an oversized image with an explicit reference instead of poisoning later turns", () => {
    const prompt: LanguageModelV3Prompt = [
      { role: "user", content: [image(0, new Uint8Array(IMAGE_BYTES + 1)), image(1)] },
    ]
    const output = rollingImages(prompt)
    expect(files(output)).toEqual([image(1)])
    expect(output[0]).toMatchObject({
      content: [{ type: "text", text: expect.stringContaining("Re-read the file") }, image(1)],
    })
  })

  test("keeps non-image files, video and message metadata intact", () => {
    const prompt: LanguageModelV3Prompt = [
      {
        role: "user",
        providerOptions: { synthetic: { keep: true } },
        content: [
          { type: "file", mediaType: "video/mp4", data: new Uint8Array([1]) },
          { type: "file", mediaType: "application/pdf", data: new Uint8Array([2]) },
          image(1),
        ],
      },
    ]
    expect(rollingImages(prompt)).toEqual(prompt)
  })
})
