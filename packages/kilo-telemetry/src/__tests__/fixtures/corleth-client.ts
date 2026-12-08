import { exercise } from "./corleth"
import assert from "node:assert/strict"

const { Client } = await import("../../client")
const { TelemetryEvent } = await import("../../events")
const { Telemetry } = await import("../../telemetry")
const { Identity } = await import("../../identity")
await exercise({ Telemetry, Identity, TelemetryEvent })
Client.init()
Client.setEnabled(true)
assert.equal(Client.getClient(), null)
assert.equal(Client.isEnabled(), false)
Client.capture(TelemetryEvent.CLI_START, { synthetic: true })
Client.identify("synthetic-user", { synthetic: true })
Client.alias("synthetic-user", "synthetic-machine")
Client.flushInBackground(0)
await Client.shutdown(1)
assert.equal(Client.getClient(), null)
console.log("Direct client APIs stayed inert")
