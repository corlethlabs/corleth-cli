import { afterEach, expect, test } from "bun:test"
import { Database } from "../../../src/database/database"
import { loggers as fileLoggers } from "../../../src/observability/logging"
import { loggers as otlpLoggers, tracingLayer } from "../../../src/observability/otlp"
import { isCorleth, withoutCorlethServiceCredentials } from "../../../src/kilocode/corleth/product"

const previousInvoked = process.env.CORLETH_CODE_INVOKED

afterEach(() => {
  if (previousInvoked === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = previousInvoked
})

test("Corleth honors explicit test memory storage and disables observability exporters", async () => {
  process.env.CORLETH_CODE_INVOKED = "1"

  expect(isCorleth()).toBe(true)
  expect(Database.path()).toBe(":memory:")
  expect(fileLoggers()).toEqual([])
  expect(otlpLoggers()).toEqual([])
  expect(await tracingLayer()).toBeDefined()
  expect(
    withoutCorlethServiceCredentials({
      PATH: "/bin",
      CORLETH_SERVICE_API_KEY: "secret",
      KILO_AUTH_CONTENT: "secret-json",
    }),
  ).toEqual({ PATH: "/bin" })
})

test("legacy entrypoint retains its durable-product predicate", () => {
  delete process.env.CORLETH_CODE_INVOKED
  expect(isCorleth()).toBe(false)
})
