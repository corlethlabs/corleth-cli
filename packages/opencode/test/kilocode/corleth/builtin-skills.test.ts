import { expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../../fixture/fixture"

test.each([true, false])("compiled skill catalog respects the Corleth boundary (%s)", async (enabled) => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "builtin.mjs")
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      path.resolve(import.meta.dir, "../../../src/kilocode/skills/builtin.ts"),
      "--target=bun",
      `--define=CORLETH_CODE_BUILD=${enabled}`,
      `--outfile=${file}`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  )
  expect(await build.exited).toBe(0)
  const module = await import(file)
  expect(module.BUILTIN_SKILLS.map((skill: { name: string }) => skill.name)).toEqual(enabled ? [] : ["kilo-config"])
})
