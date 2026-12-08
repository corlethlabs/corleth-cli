import { afterEach, expect, test } from "bun:test"
import { childEnv } from "@/tool/shell"

const invoked = process.env.CORLETH_CODE_INVOKED

afterEach(() => {
  if (invoked === undefined) delete process.env.CORLETH_CODE_INVOKED
  else process.env.CORLETH_CODE_INVOKED = invoked
})

test("Corleth shell subprocesses cannot inherit hosted-service credentials", () => {
  process.env.CORLETH_CODE_INVOKED = "1"
  const env = childEnv({
    PATH: "/bin",
    CORLETH_SERVICE_API_KEY: "synthetic-secret",
    KILO_AUTH_CONTENT: "secret-json",
  })
  expect(env).toEqual({ PATH: "/bin" })
})

test("legacy shell subprocesses retain their environment", () => {
  delete process.env.CORLETH_CODE_INVOKED
  const env = childEnv({ CORLETH_SERVICE_API_KEY: "legacy-value" })
  expect(env.CORLETH_SERVICE_API_KEY).toBe("legacy-value")
})
