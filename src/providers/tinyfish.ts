import { Effect } from "effect";
import type { Provider, SearchInput } from "../provider.js";
import { days, midnight, request } from "../provider.js";
import { decode, TinyfishResponse, UsageTotals } from "../schema.js";
export const totals = Effect.fn("tinyfish.totals")(function* (
  key: string,
  now: number,
) {
  const params = new URLSearchParams({
    product: "search",
    start_date: new Date(now).toISOString().slice(0, 10),
    end_date: new Date(midnight(now)).toISOString().slice(0, 10),
  });
  const body = yield* request("tinyfish", {
    url: `https://agent.tinyfish.ai/v1/usage?${params}`,
    headers: { "X-API-Key": key },
  });
  return (yield* decode("tinyfish", UsageTotals, body)).total_units;
});
export const tinyfish: Provider = {
  name: "tinyfish",
  search: Effect.fn("tinyfish.search")(function* ({
    key,
    query,
    freshness,
  }: SearchInput) {
    const params = new URLSearchParams({ query });
    if (freshness) params.set("recency_minutes", String(days[freshness] * 1440));
    const body = yield* request("tinyfish", {
      url: `https://api.search.tinyfish.ai?${params}`,
      headers: { "X-API-Key": key },
    });
    const { results } = yield* decode("tinyfish", TinyfishResponse, body);
    return results.map(({ date, ...page }) => ({ ...page, published: date }));
  }),
};
