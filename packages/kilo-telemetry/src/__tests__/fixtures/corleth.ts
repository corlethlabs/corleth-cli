import assert from "node:assert/strict"
import fs from "node:fs/promises"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import tls from "node:tls"

const attempts: string[] = []
function deny(name: string) {
  return () => {
    attempts.push(name)
    throw new Error(`Unexpected telemetry transport: ${name}`)
  }
}
Object.defineProperty(globalThis, "fetch", { value: async () => deny("fetch")() })
for (const [name, module, methods] of [
  ["http", http, ["request", "get"]],
  ["https", https, ["request", "get"]],
  ["net", net, ["connect", "createConnection"]],
  ["tls", tls, ["connect"]],
  ["bun", Bun, ["connect"]],
] as const) {
  for (const method of methods) Object.defineProperty(module, method, { value: deny(`${name}.${method}`) })
}

const root = process.env.CORLETH_TEST_DATA!
const before = await fs.readdir(root)
export async function exercise({ Telemetry, Identity, TelemetryEvent }: typeof import("@kilocode/kilo-telemetry")) {
  await Telemetry.init({ dataPath: root, version: "privacy-test", enabled: true })
  Telemetry.setEnabled(true)
  assert.equal(Telemetry.isEnabled(), false)
  Identity.setDataPath(root)
  assert.equal(await Identity.getMachineId(), undefined)
  Identity.setOrganizationId("synthetic-organization")
  await Identity.updateFromKiloAuth("synthetic-token", "synthetic-organization")
  await Telemetry.updateIdentity("synthetic-token", "synthetic-organization")
  assert.equal(Identity.getUserId(), null)
  assert.equal(Identity.getOrganizationId(), null)
  assert.equal(Identity.getDistinctId(), "unknown")
  for (const event of Object.values(TelemetryEvent)) Telemetry.track(event, { synthetic: true })
  for (const [name, method] of Object.entries(Telemetry)) {
    if (name.startsWith("track")) Reflect.apply(method, undefined, ["synthetic", { synthetic: true }])
  }
  Telemetry.flushInBackground()
  Telemetry.setEnabled(false)
  Telemetry.setEnabled(true)
  assert.equal(Telemetry.isEnabled(), false)
  await Telemetry.shutdown(1)
  await Telemetry.init({ dataPath: root, version: "privacy-test", enabled: true })
  assert.equal(Telemetry.isEnabled(), false)
  Identity.reset()
  assert.deepEqual(attempts, [])
  assert.deepEqual(await fs.readdir(root), before)
  console.log("Telemetry, identity, consent, flush, and shutdown stayed inert")
}

await exercise(await import("@kilocode/kilo-telemetry"))
