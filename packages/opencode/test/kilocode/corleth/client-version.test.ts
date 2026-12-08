import { expect, test } from "bun:test"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { hostedProviderDefinition } from "../../../src/kilocode/corleth"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import { clientHeaders } from "../../../src/kilocode/corleth/client-headers"

test("all hosted models send the bundled CLI version, not a configurable version", async () => {
  const previous = process.env.CORLETH_CLI_VERSION
  process.env.CORLETH_CLI_VERSION = "99.99.99"
  try {
    const catalog = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
      Response.json({
        data: [
          { id: "fixture-a", enabled: true },
          { id: "fixture-b", enabled: true },
        ],
      })) as unknown as typeof fetch)
    const models = [
      ...Object.values(hostedProviderDefinition({ CORLETH_CLI_VERSION: "99.99.99" }).models),
      ...Object.values(catalog.models),
    ]
    expect(Object.keys(catalog.models)).toEqual(["fixture-a", "fixture-b"])
    for (const model of models) {
      expect(model.headers).toEqual({ "X-Corleth-Client": "corleth", "X-Corleth-Version": InstallationVersion })
    }
    expect(clientHeaders()).toEqual(models[0]!.headers)
    expect(clientHeaders()).not.toBe(clientHeaders())
  } finally {
    if (previous === undefined) delete process.env.CORLETH_CLI_VERSION
    else process.env.CORLETH_CLI_VERSION = previous
  }
})
