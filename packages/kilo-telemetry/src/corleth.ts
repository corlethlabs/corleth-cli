import type { Telemetry as NativeTelemetry } from "./telemetry.js"
import type { Identity as NativeIdentity } from "./identity.js"

export { TelemetryEvent } from "./events.js"
export type { ReviewCommand, TelemetryProperties } from "./telemetry.js"

const noop = () => undefined
const done = async () => undefined

export const Telemetry: typeof NativeTelemetry = {
  init: done,
  setEnabled: noop,
  isEnabled: () => false,
  updateIdentity: done,
  track: noop,
  trackCliStart: noop,
  flushInBackground: noop,
  trackCliExit: noop,
  trackSessionStart: noop,
  trackSessionEnd: noop,
  trackSessionMessage: noop,
  trackLlmCompletion: noop,
  trackCommandUsed: noop,
  trackToolUsed: noop,
  trackAgentUsed: noop,
  trackPlanFollowup: noop,
  trackSuggestionAccepted: noop,
  trackSuggestionShown: noop,
  trackIndexingStarted: noop,
  trackIndexingCompleted: noop,
  trackIndexingFileCount: noop,
  trackIndexingBatchRetry: noop,
  trackIndexingError: noop,
  trackShareCreated: noop,
  trackShareDeleted: noop,
  trackMcpServerConnected: noop,
  trackMcpServerError: noop,
  trackRemoteConnectionOpened: noop,
  trackAuthSuccess: noop,
  trackAuthLogout: noop,
  trackError: noop,
  trackFeedback: noop,
  shutdown: done,
}

export namespace Telemetry {
  export type FeedbackProperties = NativeTelemetry.FeedbackProperties
}

export const Identity: typeof NativeIdentity = {
  setDataPath: noop,
  getMachineId: done,
  getDistinctId: () => "unknown",
  getUserId: () => null,
  getOrganizationId: () => null,
  setOrganizationId: noop,
  updateFromKiloAuth: done,
  reset: noop,
}
