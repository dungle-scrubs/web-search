import { Schema } from "effect";

export const FRESHNESS = ["day", "week", "month", "year"] as const;
export type Freshness = (typeof FRESHNESS)[number];
export const ProviderName = Schema.Literals([
  "keenable",
  "parallel",
  "exa",
  "firecrawl",
  "brave",
  "tinyfish",
]);
export type Provider = typeof ProviderName.Type;
export const Reason = Schema.Literals([
  "quota",
  "auth",
  "rate_limited",
  "unavailable",
  "invalid_response",
  "bad_request",
  "empty",
  "unsupported",
  "not_configured",
]);
export type Reason = typeof Reason.Type;
export const Failure = Schema.Struct({
  message: Schema.String,
  mode: Schema.NullOr(Schema.Literals(["anonymous", "keyed"])),
  provider: ProviderName,
  reason: Reason,
  retryAt: Schema.NullOr(Schema.String),
});
export type ProviderFailure = typeof Failure.Type;
export interface Source {
  readonly published: string | null;
  readonly snippet: string;
  readonly title: string;
  readonly url: string;
}
export interface WebSearchResponse {
  readonly provider: Provider;
  readonly results: readonly Source[];
  readonly skipped: readonly ProviderFailure[];
}
export interface SearchArgs {
  readonly count?: number;
  readonly freshness?: Freshness | undefined;
  readonly query: string;
}
