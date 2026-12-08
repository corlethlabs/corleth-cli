import { Effect, Schema } from "effect"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises"
import * as Tool from "../../tool/tool"
import * as Auth from "../../auth"
import { InstanceState } from "@/effect/instance-state"
import { assertExternalDirectoryEffect } from "../../tool/external-directory"
import { assertMutablePath } from "../agent-manager/protection"
import { PRODUCT_ID } from "./index"
import { deviceCredential } from "./credential"
import { dream } from "./dream"
import { assertNetwork } from "@kilocode/sandbox"
import { brandConfig } from "./index"

async function destination(target: string): Promise<string> {
  const parent = path.dirname(target)
  try { return path.join(await realpath(parent), path.basename(target)) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" || parent === target) throw new Error("Cannot resolve the output directory.")
    return path.join(await destination(parent), path.basename(target))
  }
}

const parameters = Schema.Struct({
  prompt: Schema.String.annotate({ description: "Describe the image or edits (up to 2000 characters). Include desired composition, colors and any text." }),
  path: Schema.String.annotate({ description: "New PNG file to save, relative to the project, e.g. public/images/logo.png. Existing files are never overwritten; choose a new path for edits." }),
  references: Schema.optional(Schema.Array(Schema.String)).annotate({ description: "Up to three local PNG reference paths for editing or combining images. Each at most 6 MB, total 12 MB, max 4 megapixels each." }),
  aspect_ratio: Schema.optional(Schema.Literals(["auto", "1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16"])),
  resolution: Schema.optional(Schema.Literals(["low", "medium", "high"])),
  style: Schema.optional(Schema.Literals(["natural", "photo", "cinematic", "illustration", "watercolor", "render"])),
})

export const DreamTool = Tool.define("generate_image", Effect.gen(function* () {
  const auth = yield* Auth.Service
  return {
    description: "Create or edit one image with Corleth Dream and save a PNG in the project. Use for user-requested logos, website assets, illustrations, or edits. Inspect source images with the read tool first when needed. Pass up to three local PNG references in order; use $ref1, $ref2, $ref3 in the prompt for those positions. Explicitly assign each reference its role, describe requested changes and preserve unrelated identity, composition and details. Include exact desired lettering and subject counts; never invent unseen reference details. The backend always enhances your prompt with vision of the attached references using Text allowance, then renders using Media allowance. Supports style, low/medium/high resolution and aspect ratio; auto follows the first reference or defaults to square. One standard image only; no Ultra or batches. Request permission before generation; never retry failed paid requests automatically. Output is local, not in Studio history. Read the resulting image to review it when appropriate, then use normal editing tools to integrate its path into the user's project. No transparent-background guarantee.",
    parameters,
    execute: (params: Schema.Schema.Type<typeof parameters>, ctx: Tool.Context) => Effect.gen(function* () {
      const instance = yield* InstanceState.context
      const credential = deviceCredential(yield* auth.get(PRODUCT_ID))
      if (!credential) throw new Error("Sign in with /login to create images.")
      if (!params.path || !params.path.toLowerCase().endsWith(".png")) throw new Error("Choose a new .png output path.")
      if ((params.references?.length ?? 0) > 3) throw new Error("Choose at most three PNG reference images.")
      const target = path.resolve(instance.directory, params.path)
      assertMutablePath(target)
      yield* assertExternalDirectoryEffect(ctx, target)
      yield* ctx.ask({ permission: "generate_image", patterns: [target], always: ["*"], metadata: { filepath: target, prompt: params.prompt, references: params.references ?? [], description: "Enhance with Text allowance and generate with Media allowance" } })
      yield* ctx.ask({ permission: "edit", patterns: [path.relative(instance.worktree, target)], always: ["*"], metadata: { filepath: target } })
      const exists = yield* Effect.promise(() => lstat(target).then(() => true, err => { if (err.code === "ENOENT") return false; throw new Error("Cannot inspect the output path.") }))
      if (exists) throw new Error("The output path already exists. Choose a new PNG filename.")
      const output = yield* Effect.promise(() => destination(target))
      assertMutablePath(output)
      yield* assertExternalDirectoryEffect(ctx, output)
      if (output !== target) yield* ctx.ask({ permission: "edit", patterns: [output], always: ["*"], metadata: { filepath: output } })
      const references: string[] = []
      let total = 0
      for (const file of params.references ?? []) {
        const source = yield* Effect.promise(() => realpath(path.resolve(instance.directory, file)))
        yield* assertExternalDirectoryEffect(ctx, source)
        yield* ctx.ask({ permission: "read", patterns: [source], always: ["*"], metadata: { filepath: source } })
        const info = yield* Effect.promise(() => stat(source))
        if (!info.isFile() || info.size > 6 * 1024 * 1024) throw new Error("Choose a PNG reference up to 6 MB.")
        const bytes = yield* Effect.promise(() => readFile(source))
        total += bytes.length
        if (total > 12 * 1024 * 1024 || bytes.length > 6 * 1024 * 1024 || bytes.length < 33
          || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error("Choose valid PNG references totaling at most 12 MB.")
        references.push(`data:image/png;base64,${bytes.toString("base64")}`)
      }
      yield* ctx.metadata({ title: "Dreaming…", metadata: { filepath: output } })
      yield* assertNetwork(new URL(brandConfig().apiUrl).hostname, "generate_image")
      yield* Effect.promise(() => mkdir(path.dirname(output), { recursive: true }))
      const result = yield* Effect.tryPromise(() => dream(credential.accessToken, {
        prompt: params.prompt, aspect_ratio: params.aspect_ratio, resolution: params.resolution, style: params.style,
        ...(references.length ? { reference_images: references } : {}),
      }, ctx.abort))
      ctx.abort.throwIfAborted()
      yield* Effect.promise(() => writeFile(output, result.bytes, { flag: "wx", mode: 0o600 }))
      return { title: path.relative(instance.directory, output), metadata: { filepath: output, width: result.width, height: result.height },
        output: `Image saved to ${output} (${result.width}×${result.height}). Use this path to integrate the image into the project.`,
        attachments: [{ type: "file" as const, mime: "image/png", url: pathToFileURL(output).href, filename: path.basename(output) }] }
    }).pipe(Effect.orDie),
  }
}))
