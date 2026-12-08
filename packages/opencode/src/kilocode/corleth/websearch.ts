import { Duration, Effect, Schema } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import { brandConfig } from "./index"
import { clientHeaders } from "./client-headers"

const SearchResponse = Schema.Struct({ text: Schema.String })

export const callCorlethSearch = Effect.fn("CorlethWebSearch.call")(function* (
  http: HttpClient.HttpClient,
  query: string,
  accessToken: string,
) {
  const request = yield* HttpClientRequest.post(`${brandConfig().apiUrl}/search`).pipe(
    HttpClientRequest.setHeaders(clientHeaders()),
    HttpClientRequest.bearerToken(accessToken),
    HttpClientRequest.acceptJson,
    HttpClientRequest.bodyJson({ query: query.trim().slice(0, 500) }),
  )
  const response = yield* http.execute(request).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(30),
      orElse: () => Effect.die(new Error("Web search timed out. Try again.")),
    }),
  )
  if (response.status === 401) return yield* Effect.die(new Error("Sign in again with corleth login to search the web."))
  if (response.status === 429) return yield* Effect.die(new Error("Too many web searches. Try again in a few minutes."))
  if (response.status < 200 || response.status >= 300)
    return yield* Effect.die(new Error("Web search is unavailable. Try again later."))
  const data = yield* Schema.decodeUnknownEffect(SearchResponse)(yield* response.json).pipe(Effect.orDie)
  return data.text.trim() || undefined
})
