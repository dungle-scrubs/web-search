import { Effect } from "effect";
import { ProviderError } from "../errors.js";
import type { Provider, SearchInput } from "../provider.js";
import { post, request } from "../provider.js";
import { Credits, decode, FirecrawlResponse } from "../schema.js";

const base = "https://api.firecrawl.dev/v2";
export const credits = Effect.fn("firecrawl.credits")(function* (key: string) {
  const body = yield* request("firecrawl", {
    url: `${base}/team/credit-usage`,
    headers: { Authorization: `Bearer ${key}` },
  });
  return (yield* decode("firecrawl", Credits, body)).data;
});
export const firecrawl: Provider = {
  name: "firecrawl",
  search: Effect.fn("firecrawl.search")(function* ({
    key,
    query,
    count,
    freshness,
  }: SearchInput) {
    const balance = yield* credits(key).pipe(Effect.option);
    if (balance._tag === "None" || balance.value.remainingCredits < 100)
      return yield* new ProviderError({ provider: "firecrawl", reason: "quota" });
    const body = yield* request("firecrawl", {
      ...post(
        `${base}/search`,
        { Authorization: `Bearer ${key}` },
        {
          query,
          limit: Math.min(count, 10),
          tbs: freshness ? `qdr:${freshness[0]}` : undefined,
        },
      ),
      timeoutMs: 15000,
    });
    const { data } = yield* decode("firecrawl", FirecrawlResponse, body);
    return data.web.map(({ url, title, date, snippet, description }) => ({
      url,
      title,
      published: date,
      snippet: snippet || description,
    }));
  }),
};
