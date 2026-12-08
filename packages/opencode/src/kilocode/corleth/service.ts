export const PROTOTYPE_SERVICE_URL = "http://127.0.0.1:3011"

export function serviceEndpoints(value: string) {
  const url = new URL(value)
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("The bundled service must use HTTPS, or loopback HTTP for prototype testing")
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("The bundled service URL must be an origin without credentials, a path, query, or fragment")
  }
  if (url.hostname.endsWith(".example")) throw new Error("Replace the placeholder service hostname before building")
  return {
    origin: url.origin,
    prototype: loopback,
    apiUrl: `${url.origin}/v1`,
    dashboardUrl: `${url.origin}/dashboard/`,
    releaseUrl: `${url.origin}/dashboard/releases`,
  }
}
