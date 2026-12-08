import { expect, test } from "bun:test"
import { dream } from "../../../src/kilocode/corleth/dream"
import { brandConfig } from "../../../src/kilocode/corleth"
const token = "qwd_00000000-0000-4000-8000-000000000000." + "a".repeat(43)
const signal = () => new AbortController().signal
const png = Buffer.alloc(33)
Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png)
png.write("IHDR", 12)
png.writeUInt32BE(1024, 16)
png.writeUInt32BE(1024, 20)
const image = () => ({
  model: "corleth-labs/dream",
  width: 1024,
  height: 1024,
  data: [{ b64_json: png.toString("base64") }],
})
test("Dream uses the bundled gateway, device auth and private image history", async () => {
  let calls = 0
  const result = await dream(
    token,
    { prompt: "A logo", reference_images: ["data:image/png;base64," + png.toString("base64")] },
    signal(),
    async (url, init) => {
      calls++
      expect(url).toBe(brandConfig().apiUrl + "/images/tools/generations")
      expect(init?.redirect).toBe("error")
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + token)
      expect(JSON.parse(String(init?.body))).toMatchObject({ private: true, prompt: "A logo" })
      return new Response("\n\n" + JSON.stringify(image()))
    },
  )
  expect(calls).toBe(1)
  expect(result.bytes).toEqual(png)
})
test("rejects API keys before any network call", async () => {
  await expect(
    dream("api-key-invalid", { prompt: "test" }, signal(), async () => {
      throw Error("must not call")
    }),
  ).rejects.toThrow("Sign in")
})
test.each([402, 429, 503])("sanitizes status %s including heartbeat envelopes without retrying", async (status) => {
  let calls = 0
  await expect(
    dream(token, { prompt: "test" }, signal(), async () => {
      calls++
      return Response.json({ status, error: { message: "private upstream credential" } })
    }),
  ).rejects.toThrow(status === 402 ? "allowance" : status === 429 ? "busy" : "unavailable")
  expect(calls).toBe(1)
})
test("rejects malformed or incorrect image output", async () => {
  await expect(
    dream(token, { prompt: "test" }, signal(), async () => Response.json({ ...image(), width: 1 })),
  ).rejects.toThrow("dimensions")
  await expect(
    dream(token, { prompt: "test" }, signal(), async () => Response.json({ ...image(), model: "private-name" })),
  ).rejects.toThrow("valid image")
})
