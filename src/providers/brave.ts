import { Effect } from "effect";
import { boundedCount } from "../count.js";
import type { Provider, SearchInput } from "../provider.js";
import { normalize, request } from "../provider.js";
import { BraveResponse, decode } from "../schema.js";
import type { Freshness } from "../types.js";
export const brave: Provider = {
  name: "brave",
  search: Effect.fn("brave.search")(function* ({
    key,
    query,
    count,
    freshness,
    recordBrave,
  }: SearchInput) {
    const params = new URLSearchParams({ count: String(count), q: query });
    if (freshness) params.set("freshness", `p${freshness[0]}`);
    const body = yield* request(
      "brave",
      {
        url: `https://api.search.brave.com/res/v1/web/search?${params}`,
        headers: { Accept: "application/json", "X-Subscription-Token": key },
      },
      recordBrave,
    );
    const { web } = yield* decode("brave", BraveResponse, body);
    return web.results.map(({ age, description, ...page }) => ({
      ...page,
      published: age,
      snippet: description,
    }));
  }),
};

export const braveSearch = Effect.fn("braveSearch")(function* (
  key: string,
  query: string,
  count = 10,
  freshness?: Freshness,
) {
  const results = yield* brave.search({
    key,
    query,
    count: boundedCount(count),
    freshness,
    now: 0,
    recordBrave: () => {},
  });
  return normalize(results, boundedCount(count), { braveApiKey: key });
});
