import { describe, expect, test } from "bun:test"
import {
  PRODUCT_ID,
  PRODUCT_MODEL_ID,
  brandConfig,
  hostedProviderDefinition,
  invokedBinary,
} from "../../../src/kilocode/corleth"
import {
  parseDeviceAuthorization,
  pollUntilDone,
  requestDeviceAuthorization,
  revokeDeviceAuthorization,
  validateDeviceAuthorization,
} from "../../../src/kilocode/corleth/device-auth"
import {
  parseQueueStatus,
  queueStatusFromHeaders,
  reportQueueStatus,
  setQueueStatusObserver,
} from "../../../src/kilocode/corleth/queue"
import { fetchReleaseManifest } from "../../../src/kilocode/corleth/release"
import { PROTOTYPE_SERVICE_URL, serviceEndpoints } from "../../../src/kilocode/corleth/service"
import { authorizedHostedProvider } from "../../../src/kilocode/corleth/catalog"
import { CORE_MODEL_ID, MUSE_MODEL_ID, OUTPOST_MODEL_ID } from "@opencode-ai/core/kilocode/corleth/models"
import path from "path"
import { tmpdir } from "../../fixture/fixture"
const deviceToken = "qwd_123e4567-e89b-12d3-a456-426614174000." + "d".repeat(43)
const dashboardOrigin = PROTOTYPE_SERVICE_URL

describe("Corleth Labs product configuration", () => {
  test("uses stable ids and development-only endpoint overrides", () => {
    const config = brandConfig({
      CORLETH_SERVICE_API_URL: "https://api.example/v1/",
      CORLETH_SERVICE_DISPLAY_NAME: "Legacy Service",
    })
    expect(config.id).toBe(PRODUCT_ID)
    expect(config.displayName).toBe("Corleth")
    expect(config.providerName).toBe("Corleth Labs")
    expect(config.apiUrl).toBe("https://api.example/v1")
    expect(config.dashboardUrl).toBe(dashboardOrigin + "/dashboard")
  })

  test("exposes only the signed-in account's server catalog through the hosted gateway", async () => {
    const provider = hostedProviderDefinition({ CORLETH_SERVICE_API_URL: "https://api.example/v1" })
    expect(provider.id).toBe(PRODUCT_ID)
    expect(provider.env).toEqual([])
    expect(provider.options.baseURL).toBe("https://api.example/v1")
    expect(JSON.stringify(provider)).not.toMatch(/contributor-free|zen\/|Bearer|synthetic-private-key/)
    expect(JSON.stringify(provider)).not.toMatch(/opencode/i)
    expect(PRODUCT_ID).toBe("corleth-labs")
    expect(PRODUCT_MODEL_ID).toBe("deepseek-v4.1-flash-1017")
    expect(Object.keys((await authorizedHostedProvider(undefined)).models)).toEqual([])
    const catalog = await authorizedHostedProvider({ type: "device", accessToken: "synthetic" }, (async () =>
      Response.json({
        data: [
          {
            id: PRODUCT_MODEL_ID,
            name: "DeepSeek · Normal",
            enabled: true,
            context_window: 262_144,
            max_output_tokens: 32_768,
            capabilities: { reasoning: true, tool_calling: true, input: ["text", "image"] },
          },
          { id: MUSE_MODEL_ID, enabled: false },
          { id: CORE_MODEL_ID, enabled: false },
        ],
      })) as unknown as typeof fetch)
    expect(Object.keys(catalog.models)).toEqual([PRODUCT_MODEL_ID])
    expect(JSON.stringify(catalog)).not.toMatch(/Bearer|synthetic/)
    const model = catalog.models[PRODUCT_MODEL_ID]
    expect(model.name).toBe("DeepSeek · Normal")
    expect(model.providerID).toBe(PRODUCT_ID)
    expect(model.api).toEqual({ id: PRODUCT_MODEL_ID, url: brandConfig().apiUrl, npm: "@ai-sdk/openai-compatible" })
    expect(model.limit.context).toBe(262_144)
    expect(model.limit.output).toBe(32_768)
    expect(model.capabilities).toMatchObject({
      reasoning: true,
      toolcall: true,
      input: { text: true, image: true, video: false },
    })
  })

  test("keeps the upstream development entrypoint while branding the Corleth executable", () => {
    expect(invokedBinary(["bun", "/usr/local/bin/corleth"])).toBe("corleth")
    expect(invokedBinary(["bun", "/usr/local/bin/kilo"])).toBe("kilo")
    expect(invokedBinary(["bun", "/resolved/opencode"], { CORLETH_CODE_INVOKED: "1" })).toBe("corleth")
  })

  test("cannot revive the retired Outpost catalog through old trial environment flags", () => {
    const env = { CORLETH_OUTPOST_TRIAL: "1", CORLETH_OUTPOST_EXPIRES_AT: new Date(Date.now() + 60000).toISOString() }
    const provider = hostedProviderDefinition(env)
    expect(Object.keys(provider.models)).toEqual(Object.keys(hostedProviderDefinition({}).models))
    expect(provider.models[OUTPOST_MODEL_ID]).toBeUndefined()
    expect(
      hostedProviderDefinition({ ...env, CORLETH_OUTPOST_EXPIRES_AT: "2000-01-01" }).models[OUTPOST_MODEL_ID],
    ).toBeUndefined()
    expect(
      hostedProviderDefinition({ ...env, CORLETH_SERVICE_API_URL: "https://service.example.org/v1" }).models[
        OUTPOST_MODEL_ID
      ],
    ).toBeUndefined()
  })

  test("permits loopback IPv6 for local development", () => {
    expect(brandConfig({ CORLETH_SERVICE_API_URL: "http://[::1]:8080/v1" }).apiUrl).toBe("http://[::1]:8080/v1")
  })

  test("pins OAuth endpoints to the dashboard origin", () => {
    const config = brandConfig({
      CORLETH_SERVICE_DASHBOARD_URL: "https://dashboard.example/ignored-path",
      CORLETH_SERVICE_DEVICE_CODE_URL: "https://attacker.example/oauth/device/code",
    })
    expect(config.deviceCodeUrl).toBe("https://dashboard.example/oauth/device/code")
    expect(config.deviceTokenUrl).toBe("https://dashboard.example/oauth/token")
  })

  test("starts with the prototype service without any environment configuration", () => {
    const config = brandConfig({})
    expect(config.apiUrl).toBe(PROTOTYPE_SERVICE_URL + "/v1")
    expect(config.deviceCodeUrl).toBe(PROTOTYPE_SERVICE_URL + "/oauth/device/code")
    expect(config.releaseUrl).toBe(PROTOTYPE_SERVICE_URL + "/dashboard/releases")
  })

  test("validates the single bundled origin and rejects unsafe or placeholder endpoints", () => {
    expect(serviceEndpoints("https://service.example.org/").apiUrl).toBe("https://service.example.org/v1")
    expect(serviceEndpoints(PROTOTYPE_SERVICE_URL).prototype).toBe(true)
    for (const value of [
      "http://example.org",
      "https://api.corleth-labs.example",
      "https://user:secret@example.org",
      "https://example.org/path",
      "https://example.org/?token=x",
      "https://example.org/#fragment",
    ]) {
      expect(() => serviceEndpoints(value)).toThrow()
    }
  })

  test("compiled releases ignore shell endpoint overrides for API, device login, and downloads", async () => {
    const result = await Bun.build({
      entrypoints: [path.resolve(import.meta.dir, "../../../src/kilocode/corleth/index.ts")],
      target: "bun",
      define: { CORLETH_BUNDLED_SERVICE_URL: JSON.stringify("https://service.example.org") },
    })
    expect(result.success).toBe(true)
    await using tmp = await tmpdir()
    const fixture = path.join(tmp.path, "product.mjs")
    await Bun.write(fixture, await result.outputs[0].text())
    const module = await import(fixture)
    const config = module.brandConfig({
      CORLETH_SERVICE_API_URL: "https://attacker.example.org/v1",
      CORLETH_SERVICE_DASHBOARD_URL: "https://attacker.example.org",
      CORLETH_SERVICE_RELEASE_URL: "https://attacker.example.org/releases",
    })
    expect(config.apiUrl).toBe("https://service.example.org/v1")
    expect(config.dashboardUrl).toBe("https://service.example.org/dashboard/")
    expect(config.deviceCodeUrl).toBe("https://service.example.org/oauth/device/code")
    expect(config.deviceTokenUrl).toBe("https://service.example.org/oauth/token")
    expect(config.revokeUrl).toBe("https://service.example.org/oauth/revoke")
    expect(config.releaseUrl).toBe("https://service.example.org/dashboard/releases")
    expect(
      module.hostedProviderDefinition({
        CORLETH_OUTPOST_TRIAL: "1",
        CORLETH_OUTPOST_EXPIRES_AT: new Date(Date.now() + 60000).toISOString(),
      }).models[OUTPOST_MODEL_ID],
    ).toBeUndefined()
  })
})

describe("Corleth Labs device authorization", () => {
  test("verifies saved sign-ins with the bundled authenticated model route", async () => {
    const result = await validateDeviceAuthorization(deviceToken, async (url, init) => {
      expect(String(url)).toBe(dashboardOrigin + "/v1/models")
      expect(init?.redirect).toBe("error")
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${deviceToken}`)
      expect(init?.body).toBeUndefined()
      return new Response("{}", { status: 200 })
    })
    expect(result).toBe(true)
  })

  test.each([401, 403])("rejects invalid or revoked saved sign-ins: %s", async (status) => {
    expect(await validateDeviceAuthorization(deviceToken, async () => new Response(null, { status }))).toBe(false)
  })

  test.each([204, 302, 429, 500, 503])("keeps the gate closed on unexpected gateway responses: %s", async (status) => {
    await expect(validateDeviceAuthorization(deviceToken, async () => new Response(null, { status }))).rejects.toThrow(
      "Could not verify",
    )
  })

  test("never sends a malformed or API credential to verify device login", async () => {
    expect(
      await validateDeviceAuthorization("api-key-wrong-kind", async () => {
        throw new Error("must not fetch")
      }),
    ).toBe(false)
  })

  test("cancels a startup sign-in check when the CLI closes", async () => {
    const controller = new AbortController()
    const result = validateDeviceAuthorization(
      deviceToken,
      async (_url, init) => {
        controller.abort(new Error("closed"))
        init?.signal?.throwIfAborted()
        return new Response(null)
      },
      controller.signal,
    )
    await expect(result).rejects.toThrow("closed")
  })

  test("cancels device polling when a login dialog is closed", async () => {
    const controller = new AbortController()
    let requests = 0
    const polling = pollUntilDone({
      authorization: {
        deviceCode: "synthetic",
        userCode: "TEST-CODE",
        verificationUrl: dashboardOrigin,
        expiresIn: 60,
        interval: 5,
      },
      signal: controller.signal,
      fetcher: async () => {
        requests++
        controller.abort(new Error("cancelled"))
        return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 })
      },
    })
    await expect(polling).rejects.toThrow("cancelled")
    expect(requests).toBe(1)
  })
  test("parses device-code responses and polls pending through success", async () => {
    const authorization = parseDeviceAuthorization({
      device_code: "device-code",
      user_code: "ABCD-EFGH",
      verification_uri_complete: dashboardOrigin + "/device",
      expires_in: 60,
      interval: 1,
    })
    let calls = 0
    const fetcher = async () => {
      calls++
      return new Response(
        JSON.stringify(
          calls === 1
            ? { error: "authorization_pending" }
            : {
                access_token: deviceToken,
                token_type: "Bearer",
                expires_in: 2_592_000,
              },
        ),
        { status: 200 },
      )
    }
    const result = await pollUntilDone({ authorization, fetcher, sleep: async () => {} })
    expect(result).toEqual({
      type: "success",
      accessToken: deviceToken,
      expiresIn: 2_592_000,
    })
    expect(calls).toBe(2)
  })

  test("posts standard device-code client details without exposing credentials", async () => {
    let body = ""
    const result = await requestDeviceAuthorization(async (_url, init) => {
      body = String(init?.body)
      return new Response(
        JSON.stringify({
          device_code: "d",
          user_code: "u",
          verification_uri: dashboardOrigin + "/verify",
          expires_in: 30,
          interval: 5,
        }),
      )
    })
    expect(body).toBe(`client_id=${PRODUCT_ID}`)
    expect(result.userCode).toBe("u")
  })

  test("rejects an unsafe browser verification URL", () => {
    expect(() =>
      parseDeviceAuthorization({
        device_code: "device-code",
        user_code: "ABCD-EFGH",
        verification_uri: "https://attacker.example/verify",
        expires_in: 30,
      }),
    ).toThrow()
  })

  test("rejects a token exchange response that is not a Corleth device credential", async () => {
    const authorization = parseDeviceAuthorization({
      device_code: "device-code",
      user_code: "ABCD-EFGH",
      verification_uri: dashboardOrigin + "/device",
      expires_in: 30,
    })
    await expect(
      pollUntilDone({
        authorization,
        fetcher: async () => new Response(JSON.stringify({ access_token: "api-key-legacy" })),
        sleep: async () => {},
      }),
    ).rejects.toThrow("token")
  })

  test("revokes a device credential with the RFC form body", async () => {
    let url = ""
    let body = ""
    await revokeDeviceAuthorization(deviceToken, async (input, init) => {
      url = String(input)
      body = String(init?.body)
      expect(init?.redirect).toBe("error")
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      return new Response(null, { status: 204 })
    })
    expect(url).toBe(dashboardOrigin + "/oauth/revoke")
    expect(body).toBe(`client_id=${PRODUCT_ID}&token=${deviceToken}`)
  })
})

test("queue metadata accepts safe service headers/comments only", () => {
  expect(parseQueueStatus('{"queue_position":2,"status":"waiting"}')).toEqual({ position: 2, status: "waiting" })
  expect(parseQueueStatus("not-json")).toBeUndefined()
  expect(
    queueStatusFromHeaders(new Headers({ "x-corleth-queue-position": "3", "x-corleth-queue-status": "queued" })),
  ).toEqual({ position: 3, status: "queued" })
})

test("queue transport observers are opt-in", () => {
  const seen: unknown[] = []
  const remove = setQueueStatusObserver((status) => seen.push(status))
  reportQueueStatus({ position: 1, status: "queued" })
  remove()
  reportQueueStatus({ position: 0, status: "running" })
  expect(seen).toEqual([{ position: 1, status: "queued" }])
})

test("queue comments are observed even when the final comment has no newline", async () => {
  const seen: unknown[] = []
  const source = new Response(': {"queue_status":"queued","queue_position":2}', {
    headers: { "content-type": "text/event-stream" },
  })
  const { observeQueueComments } = await import("../../../src/kilocode/corleth/queue")
  const observed = observeQueueComments(source, (status) => seen.push(status))
  await observed.text()
  expect(seen).toEqual([{ position: 2, status: "queued" }])
})

test("queue observation preserves original SSE bytes and clears state at completion", async () => {
  const { observeQueueComments } = await import("../../../src/kilocode/corleth/queue")
  const input =
    ': {"queue_status":"queued","queue_position":3}\n\ndata: {"choices":[]}\n\n: {"queue_status":"running","queue_position":0}\n\ndata: [DONE]\n\n'
  const seen: unknown[] = []
  const response = observeQueueComments(
    new Response(input, { headers: { "content-type": "text/event-stream" } }),
    (status) => seen.push(status),
    () => seen.push("complete"),
  )
  expect(await response.text()).toBe(input)
  expect(seen).toEqual([{ status: "queued", position: 3 }, { status: "running", position: 0 }, "complete"])
})

test("queue observation forwards cancellation and clears the observer state", async () => {
  const { observeQueueComments } = await import("../../../src/kilocode/corleth/queue")
  const seen: string[] = []
  const response = observeQueueComments(
    new Response(
      new ReadableStream({
        cancel() {
          seen.push("cancelled")
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    ),
    () => {},
    () => seen.push("complete"),
  )
  await response.body!.cancel()
  expect(seen).toEqual(["complete", "cancelled"])
})

test("release hook uses the public Corleth backend manifest without credentials", async () => {
  const manifest = await fetchReleaseManifest({
    origin: "https://corleth.example.org",
    platform: "linux-arm64",
    fetcher: async (url, options) => {
      expect(String(url)).toBe("https://corleth.example.org/dashboard/releases/downloads.json")
      expect(options?.redirect).toBe("error")
      expect(options?.credentials).toBe("omit")
      expect(new Headers(options?.headers).has("authorization")).toBe(false)
      return new Response(
        JSON.stringify([
          {
            name: "Corleth",
            version: "1.2.3",
            platform: "linux-arm64",
            service_url: "https://corleth.example.org",
            url: "/dashboard/releases/corleth.tar.gz",
            sha256: "a".repeat(64),
          },
        ]),
      )
    },
  })
  expect(manifest.version).toBe("1.2.3")
})
