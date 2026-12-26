import { Effect } from "effect";
import type { Provider, SearchInput } from "../provider.js";
import { after, post, request } from "../provider.js";
import { decode, ExaResponse } from "../schema.js";
export const exa: Provider = {
  name: "exa",
  search: Effect.fn("exa.search")(function* (input: SearchInput) {
    const { key, query, count } = input;
    const body = yield* request(
      "exa",
      post(
        "https://api.exa.ai/search",
        { "x-api-key": key },
        {
          query,
          type: "lite",
          numResults: Math.min(count, 10),
          startPublishedDate: after(input),
          contents: { highlights: true },
        },
      ),
    );
    const { results } = yield* decode("exa", ExaResponse, body);
    return results.map((item) => ({
      url: item.url,
      title: item.title ?? "",
      published: item.publishedDate,
      snippet: item.highlights?.join(" ") ?? "",
    }));
  }),
};
