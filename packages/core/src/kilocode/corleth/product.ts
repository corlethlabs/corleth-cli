declare const CORLETH_CODE_BUILD: boolean

export function isCorleth(env: Record<string, string | undefined> = process.env) {
  return (typeof CORLETH_CODE_BUILD !== "undefined" && CORLETH_CODE_BUILD) || env.CORLETH_CODE_INVOKED === "1"
}

export function withoutCorlethServiceCredentials(env: NodeJS.ProcessEnv) {
  const result = { ...env }
  if (isCorleth()) {
    delete result.CORLETH_SERVICE_API_KEY
    delete result.KILO_AUTH_CONTENT
    delete result.OPENCODE_AUTH_CONTENT
  }
  return result
}
