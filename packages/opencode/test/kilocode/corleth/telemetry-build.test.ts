import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { corlethTelemetry } from "../../../script/kilocode/corleth-telemetry"

const root = path.resolve(import.meta.dirname, "../../..")
const telemetry = path.resolve(root, "../kilo-telemetry/src")

function bundle(contents: string) {
  return Bun.build({
    entrypoints: ["corleth-telemetry-check"],
    target: "bun",
    minify: true,
    throw: false,
    plugins: [
      {
        name: "synthetic-entrypoint",
        setup(build) {
          build.onResolve({ filter: /^corleth-telemetry-check$/ }, () => ({
            path: "entry.ts",
            namespace: "corleth-test",
          }))
          build.onLoad({ filter: /.*/, namespace: "corleth-test" }, () => ({
            contents,
            loader: "ts",
            resolveDir: root,
          }))
        },
      },
      corlethTelemetry,
    ],
  })
}

test("release telemetry stays inert without the development flag, despite opt-in environment settings", async () => {
  const source = await fs.readFile(path.join(telemetry, "__tests__/fixtures/corleth.ts"), "utf8")
  const result = await bundle(source)
  expect(result.success).toBe(true)
  const artifact = result.outputs.at(0)
  if (!artifact) throw new Error("Missing telemetry test bundle")
  const output = await artifact.text()
  expect(output).not.toMatch(/posthog|phc_|telemetry-profile|fetchProfile|us\.i\./i)
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "corleth-telemetry-build-"))
  try {
    const child = Bun.spawn([process.execPath, "--eval", output], {
      cwd: dir,
      env: {
        ...process.env,
        CORLETH_CODE_INVOKED: "0",
        CORLETH_TEST_DATA: dir,
        KILO_TELEMETRY_LEVEL: "all",
        KILO_MACHINE_ID: "synthetic-env-machine",
      },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
    expect(stdout).toContain("Telemetry, identity, consent, flush, and shutdown stayed inert")
    expect(await fs.readdir(dir)).toEqual([])
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

for (const specifier of [
  "posthog-node",
  "posthog-js",
  "@posthog/core",
  "@kilocode/kilo-telemetry/src/client",
  ...["index", "client", "identity", "telemetry"].map((file) => path.join(telemetry, `${file}.ts`)),
]) {
  test(`release build rejects telemetry bypass: ${path.basename(specifier)}`, async () => {
    const result = await bundle(`import * as reporting from ${JSON.stringify(specifier)}; console.log(reporting)`)
    expect(result.success).toBe(false)
    expect(result.logs.map((log) => log.message).join("\n")).toContain("forbidden in Corleth")
  })
}
