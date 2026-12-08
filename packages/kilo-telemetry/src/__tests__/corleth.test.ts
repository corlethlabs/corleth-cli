import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { Telemetry as NativeTelemetry } from "../telemetry"
import { Identity as NativeIdentity } from "../identity"
import { Telemetry, Identity } from "../corleth"

test("the release replacement covers every upstream telemetry and identity API", () => {
  expect(Object.keys(Telemetry).sort()).toEqual(Object.keys(NativeTelemetry).sort())
  expect(Object.keys(Identity).sort()).toEqual(Object.keys(NativeIdentity).sort())
})

for (const invoked of ["0", "1"])
  for (const cached of [false, true]) {
    test(`Corleth source cannot initialize tracking (product flag ${invoked}, existing identity ${cached})`, async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "corleth-telemetry-test-"))
      const entries = cached
        ? {
            "telemetry-id": "synthetic-old-machine",
            "telemetry-profile.json": JSON.stringify({
              token: createHash("sha256").update("synthetic-token").digest("hex"),
              email: "synthetic@example.test",
              fetchedAt: 0,
            }),
          }
        : {}
      try {
        for (const [file, value] of Object.entries(entries)) await fs.writeFile(path.join(root, file), value)
        const child = Bun.spawn(
          [
            process.execPath,
            path.join(import.meta.dirname, invoked === "1" ? "fixtures/corleth-client.ts" : "fixtures/corleth.ts"),
          ],
          {
            env: {
              ...process.env,
              CORLETH_CODE_INVOKED: invoked,
              CORLETH_TEST_DATA: root,
              KILO_TELEMETRY_LEVEL: "all",
              KILO_MACHINE_ID: "synthetic-env-machine",
              KILO_APP_NAME: "synthetic-app",
              KILO_PLATFORM: "vscode",
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        const [stdout, stderr, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ])
        expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
        expect(stdout).toContain(
          invoked === "1"
            ? "Direct client APIs stayed inert"
            : "Telemetry, identity, consent, flush, and shutdown stayed inert",
        )
        expect((await fs.readdir(root)).sort()).toEqual(Object.keys(entries).sort())
        for (const [file, value] of Object.entries(entries))
          expect(await fs.readFile(path.join(root, file), "utf8")).toBe(value)
      } finally {
        await fs.rm(root, { recursive: true, force: true })
      }
    })
  }
