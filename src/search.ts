import { Clock, Effect, Result } from "effect";
import { boundedCount } from "./count.js";
import type { ProviderError, WebSearchError } from "./errors.js";
import { AllProvidersFailed, MissingQuery } from "./errors.js";
import type { HttpClient } from "./http.js";
import type { Provider } from "./provider.js";
import { dayMs, monthly, normalize } from "./provider.js";
import { brave } from "./providers/brave.js";
import { exa } from "./providers/exa.js";
import { firecrawl } from "./providers/firecrawl.js";
import { keenable } from "./providers/keenable.js";
import { parallel } from "./providers/parallel.js";
import { tinyfish } from "./providers/tinyfish.js";
import type { SettingsShape } from "./settings.js";
import { Settings } from "./settings.js";
import type { Cooldown } from "./store.js";
import { CooldownStore } from "./store.js";
import type { ProviderFailure, SearchArgs, WebSearchResponse } from "./types.js";

export const providers = [keenable, parallel, exa, firecrawl, brave, tinyfish];
type Mode = ProviderFailure["mode"];
interface Attempt {
  readonly provider: Provider;
  readonly key: string;
  readonly mode: Mode;
}
export function attempt(provider: Provider, settings: SettingsShape): Attempt {
  const key = settings[`${provider.name}ApiKey`]?.trim() ?? "";
  const optional = provider === keenable || provider === parallel;
  return { provider, key, mode: optional ? (key ? "keyed" : "anonymous") : null };
}
function cooldown(error: ProviderError, mode: Mode, now: number): Cooldown | undefined {
  const { provider, reason, retryAt } = error;
  const hour = 3600000;
  switch (reason) {
    case "quota":
      return {
        provider,
        mode,
        reason,
        until: Math.min(retryAt ?? now + hour, now + dayMs),
      };
    case "auth":
      return { provider, mode, reason, until: now + 600000 };
    case "unavailable":
      return { provider, mode, reason, until: now + 60000 };
    case "rate_limited":
      return {
        provider,
        mode,
        reason,
        until: Math.min(retryAt ?? now + 60000, now + hour),
      };
    default:
      return undefined;
  }
}
export const webSearch = Effect.fn("webSearch")(function* (
  args: SearchArgs,
): Effect.fn.Return<
  WebSearchResponse,
  WebSearchError,
  HttpClient | Settings | CooldownStore
> {
  const query = args.query.trim();
  if (!query) return yield* new MissingQuery();
  const settings = yield* Settings;
  const store = yield* CooldownStore;
  const start = yield* Clock.currentTimeMillis;
  const initial = yield* store.load;
  let braveUsage = initial.brave;
  let cooldowns = initial.cooldowns.filter(
    (c) => c.until > start && c.until <= start + dayMs,
  );
  const count = boundedCount(args.count ?? 10);
  const skipped: ProviderFailure[] = [];
  const queue = providers.map((provider) => attempt(provider, settings));
  const retries: Attempt[] = [];
  let empty: Provider["name"] | undefined;
  for (const pass of [queue, retries]) {
    while (pass.length) {
      const current = pass.shift();
      if (!current) break;
      const { provider, key, mode } = current;
      const name = provider.name;
      function skip(reason: ProviderFailure["reason"], until?: number): void {
        skipped.push({
          provider: name,
          mode,
          reason,
          message: reason.replaceAll("_", " "),
          retryAt: until === undefined ? null : new Date(until).toISOString(),
        });
        if (
          provider === parallel &&
          mode === "keyed" &&
          (reason === "quota" || reason === "auth")
        )
          pass.unshift(attempt(parallel, {}));
      }
      if (!key && mode === null) {
        skip("not_configured");
        continue;
      }
      if (provider === parallel && !key && args.freshness) {
        skip("unsupported");
        continue;
      }
      const matches = (c: Cooldown) => c.provider === name && c.mode === mode;
      const existing = cooldowns.find(matches);
      if (
        existing &&
        (pass === queue || existing.reason === "quota" || existing.reason === "auth")
      ) {
        skip(existing.reason, existing.until);
        if (existing.reason === "rate_limited" || existing.reason === "unavailable")
          retries.push(current);
        continue;
      }
      const outcome = yield* Effect.result(
        provider.search({
          count,
          freshness: args.freshness,
          key,
          now: start,
          query,
          recordBrave: (headers, now) => {
            const reset = monthly(headers["x-ratelimit-reset"]);
            const remaining = monthly(headers["x-ratelimit-remaining"]);
            const limit = monthly(headers["x-ratelimit-limit"]);
            if (reset !== null || remaining !== null || limit !== null)
              braveUsage = {
                asOf: now,
                limit,
                remaining,
                reset: reset === null ? null : now + reset * 1000,
              };
          },
        }),
      );
      cooldowns = cooldowns.filter((c) => !matches(c));
      if (Result.isFailure(outcome)) {
        const entry = cooldown(outcome.failure, mode, yield* Clock.currentTimeMillis);
        if (entry) cooldowns.push(entry);
        skip(outcome.failure.reason, entry?.until);
      } else if (!outcome.success.length) {
        empty ??= name;
        skip("empty");
      } else {
        yield* store.save({ brave: braveUsage, cooldowns });
        return {
          provider: name,
          results: normalize(outcome.success, count, settings),
          skipped,
        };
      }
    }
  }
  yield* store.save({ brave: braveUsage, cooldowns });
  if (empty) return { provider: empty, results: [], skipped };
  return yield* new AllProvidersFailed({ skipped });
});
