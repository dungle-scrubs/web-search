/** Public API for the web-search library (Effect-native). */

export { boundedCount, MAX_RESULTS } from "./count.js";
export type { WebSearchError } from "./errors.js";
export {
  AllProvidersFailed,
  formatError,
  HttpError,
  MissingQuery,
  ProviderError,
} from "./errors.js";
export type { HttpRequest, HttpResponse } from "./http.js";
export { HttpClient, HttpClientLive } from "./http.js";
export { braveSearch } from "./providers/brave.js";
export { webSearch } from "./search.js";
export type { SettingsShape } from "./settings.js";
export {
  Settings,
  SettingsLive,
  settingsFromEnv,
  settingsLayer,
} from "./settings.js";
export { CooldownStore, CooldownStoreLive, memoryStore } from "./store.js";
export type {
  Freshness,
  Provider,
  ProviderFailure,
  SearchArgs,
  Source,
  WebSearchResponse,
} from "./types.js";
export { FRESHNESS } from "./types.js";
export type { UsageRow } from "./usage.js";
export { usage } from "./usage.js";
