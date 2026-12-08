import { expect, test } from "bun:test"
import { directory } from "../../../script/kilocode/corleth-output"

test("default builds keep the existing development output", () => {
  expect(directory("/workspace/cli")).toBe("/workspace/cli/dist")
})

test("production output cannot overwrite the development targets", () => {
  expect(() => directory("/workspace/cli", undefined, true)).toThrow("Production builds require")
  expect(() => directory("/workspace/cli", "dist", true)).toThrow("Production builds require")
  expect(directory("/workspace/cli", "dist/production/1.0.0", true)).toBe("/workspace/cli/dist/production/1.0.0")
})

test("release output cannot escape its dedicated build tree", () => {
  for (const value of ["/", ".", "..", "../other", "dist/../../other", "dist-sibling"])
    expect(() => directory("/workspace/cli", value)).toThrow("Release output must stay")
})
