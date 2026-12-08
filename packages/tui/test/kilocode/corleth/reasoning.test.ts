import { expect, test } from "bun:test"
import { visibleReasoning, privateReasoning } from "../../../src/kilocode/corleth/reasoning"
test("all Orren 3 history is private even if an older server stored a trace", () => {
  for (const model of ["spark", "orren-3-spark", "orren-3-turbo", "orren-3", "orren-3-max", "orren-3:fast"]) {
    expect(privateReasoning("corleth-labs/" + model)).toBe(true)
    expect(visibleReasoning("Historical secret", "corleth-labs/" + model)).toBe("")
  }
  expect(privateReasoning("other/orren-3")).toBe(false)
})

test("hide all Spark traces including historical messages", () => {
  expect(privateReasoning("corleth-labs/spark")).toBe(true)
  expect(privateReasoning("corleth-labs/orren-2")).toBe(false)
  expect(visibleReasoning("[REDACTED]", "corleth-labs/spark")).toBe("")
  expect(visibleReasoning("Private historical trace", "corleth-labs/spark")).toBe("")
  expect(visibleReasoning("Other model text", "corleth-labs/orren-2")).toBe("Other model text")
})

test("hide empty and dot-only thoughts without hiding meaningful text", () => {
  for (const text of ["", " ", ".", " ... ", "…", "[REDACTED] ."]) expect(visibleReasoning(text)).toBe("")
  for (const text of ["Check the file.", ".git contains metadata", "0.5", "... then test", "**Checking**\n\nRead files."]) {
    expect(visibleReasoning(text)).toBe(text)
  }
})

test("a streaming dot prefix becomes visible when real text arrives", () => {
  expect(visibleReasoning(".")).toBe("")
  expect(visibleReasoning(".git")).toBe(".git")
})
