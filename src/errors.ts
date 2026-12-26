import { Schema } from "effect";
import { Failure, ProviderName, Reason } from "./types.js";

export class MissingQuery extends Schema.TaggedErrorClass<MissingQuery>()(
  "MissingQuery",
  {},
) {
  override get message() {
    return "Missing required query";
  }
}
export class AllProvidersFailed extends Schema.TaggedErrorClass<AllProvidersFailed>()(
  "AllProvidersFailed",
  { skipped: Schema.Array(Failure) },
) {
  override get message() {
    return (
      "Search unavailable: " +
      this.skipped.map((s) => `${s.provider} ${s.message}`).join(", ")
    );
  }
  get failures() {
    return this.skipped;
  }
}
export class ProviderError extends Schema.TaggedErrorClass<ProviderError>()(
  "ProviderError",
  { provider: ProviderName, reason: Reason, retryAt: Schema.optional(Schema.Number) },
) {
  override get message() {
    return this.reason.replaceAll("_", " ");
  }
}
export class HttpError extends Schema.TaggedErrorClass<HttpError>()("HttpError", {}) {
  override get message() {
    return "Network error or timeout";
  }
}
export type WebSearchError = MissingQuery | AllProvidersFailed;
export function formatError(error: WebSearchError): string {
  return error.message;
}
