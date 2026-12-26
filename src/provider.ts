import { Clock, Effect, Option } from "effect";
import { ProviderError } from "./errors.js";
import type { HttpRequest, HttpResponse } from "./http.js";
import { HttpClient } from "./http.js";
import { errorBody } from "./schema.js";
import type { SettingsShape } from "./settings.js";
import type { Freshness, Provider as Name, Source } from "./types.js";
export interface SearchInput {
  readonly count: number;
  readonly freshness: Freshness | undefined;
  readonly key: string;
  readonly now: number;
  readonly query: string;
  readonly recordBrave: (headers: Record<string, string>, now: number) => void;
}
export interface Provider {
  readonly name: Name;
  readonly search: (
    input: SearchInput,
  ) => Effect.Effect<readonly Source[], ProviderError, HttpClient>;
}
export const days = { day: 1, week: 7, month: 30, year: 365 };
export const dayMs = 86400000;
export function after({ freshness, now }: SearchInput): string | undefined {
  return freshness ? new Date(now - days[freshness] * dayMs).toISOString() : undefined;
}
export function monthly(header: string | undefined): number | null {
  const value = header?.split(",")[1]?.trim();
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : null;
}
export function midnight(now: number): number {
  return (Math.floor(now / dayMs) + 1) * dayMs;
}
const month = "(?<month>Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const clock = "(?<clock>\\d\\d:\\d\\d:\\d\\d)";
const dateForms = [
  `(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (?<day>\\d\\d) ${month} (?<year>\\d{4}) ${clock} GMT`,
  `(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day, (?<day>\\d\\d)-${month}-(?<year>\\d\\d) ${clock} GMT`,
  `(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ${month} (?<day>[ \\d]\\d) ${clock} (?<year>\\d{4})`,
].map((form) => new RegExp(`^${form}$`));
/**
 * Reads the three date forms of RFC 9110, section 5.6.7, and gives NaN for any
 * other text. Date.parse alone reads "-5" and "1.5" as days in 2001.
 */
function httpDate(text: string, now: number): number {
  const parts = dateForms.map((form) => form.exec(text)?.groups).find(Boolean);
  if (!parts) return Number.NaN;
  let year = Number(parts.year);
  if (parts.year?.length === 2) {
    // The latest year with these digits that is at most 50 years ahead.
    const latest = new Date(now).getUTCFullYear() + 50;
    year = latest - ((latest - year) % 100);
  }
  return Date.parse(`${parts.day} ${parts.month} ${year} ${parts.clock} GMT`);
}
function classify(
  provider: Name,
  { headers, status, text }: HttpResponse,
  now: number,
): ProviderError {
  const fail = (reason: ProviderError["reason"], retryAt?: number) =>
    new ProviderError({ provider, reason, retryAt });
  if (status === 402) return fail("quota");
  if (status === 401 || status === 403) return fail("auth");
  if (status === 429) {
    const body = Option.getOrUndefined(errorBody(text));
    const error = body?.error ?? body;
    if (provider === "brave" && error?.code === "QUOTA_LIMITED") {
      const seconds = monthly(headers["x-ratelimit-reset"]);
      return fail("quota", seconds === null ? undefined : now + seconds * 1000);
    }
    if (
      provider === "tinyfish" &&
      error?.details?.reason === "free_allowance_exhausted"
    )
      return fail("quota", midnight(now));
    const retry = headers["retry-after"] ?? "";
    const at = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : httpDate(retry, now);
    return fail("rate_limited", Number.isFinite(at) ? at : now + 60000);
  }
  return fail(status >= 500 ? "unavailable" : "bad_request");
}
export const request = Effect.fn("Provider.request")(function* (
  provider: Name,
  req: HttpRequest,
  observe?: SearchInput["recordBrave"],
) {
  const http = yield* HttpClient;
  const response = yield* http
    .request(req)
    .pipe(
      Effect.mapError(() => new ProviderError({ provider, reason: "unavailable" })),
    );
  const now = yield* Clock.currentTimeMillis;
  observe?.(response.headers, now);
  if (response.status < 200 || response.status >= 300)
    return yield* classify(provider, response, now);
  return response.text;
});
export function post(
  url: string,
  headers: Record<string, string>,
  body: unknown,
): HttpRequest {
  return {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...headers },
    method: "POST",
    url,
  };
}

export function normalize(
  results: readonly Source[],
  count: number,
  settings: SettingsShape,
): Source[] {
  const keys = Object.values(settings)
    .flatMap((k) => k?.trim() || [])
    // Longest first: a key that starts another must not leave its tail behind.
    .sort((a, b) => b.length - a.length);
  function clean(value: string): string {
    for (const key of keys) value = value.replaceAll(key, "[redacted]");
    return value;
  }
  function brief(value: string): string {
    const line = value.replace(/\s+/g, " ").trim().slice(0, 1000);
    // Drop the first half of a character that the limit cut in two.
    return line.replace(/[\ud800-\udbff]$/, "");
  }
  return results.slice(0, count).map((item) => ({
    published: item.published === null ? null : clean(item.published),
    snippet: brief(clean(item.snippet)),
    title: clean(item.title),
    url: clean(item.url),
  }));
}
