import { Effect } from "effect";
import type { Provider, SearchInput } from "../provider.js";
import { after, post, request } from "../provider.js";
import { Billing, decode, KeenableResponse } from "../schema.js";

const base = "https://api.keenable.ai/v1";
export const billing = Effect.fn("keenable.billing")(function* (key: string) {
  return yield* decode(
    "keenable",
    Billing,
    yield* request("keenable", {
      url: `${base}/billing`,
      headers: { "X-API-Key": key },
    }),
  );
});
export const keenable: Provider = {
  name: "keenable",
  search: Effect.fn("keenable.search")(function* (input: SearchInput) {
    const { key, query, count } = input;
    const body = yield* request(
      "keenable",
      post(
        base + (key ? "/search" : "/search/public"),
        key ? { "X-API-Key": key } : { "X-Keenable-Title": "web-search" },
        { query, max_results: count, published_after: after(input) },
      ),
    );
    const { results } = yield* decode("keenable", KeenableResponse, body);
    return results.map(({ published_at, ...page }) => ({
      ...page,
      published: published_at,
    }));
  }),
};
