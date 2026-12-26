import { Effect } from "effect";
import { ProviderError } from "../errors.js";
import type { Provider, SearchInput } from "../provider.js";
import { after, post, request } from "../provider.js";
import { decode, ParallelResponse, RpcResponse } from "../schema.js";

const anonymous = Effect.fn("parallel.anonymous")(function* (query: string) {
  const body = yield* request(
    "parallel",
    post(
      "https://mcp.parallel.ai/mcp",
      {
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      },
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "web_search",
          arguments: { objective: query, search_queries: [query] },
        },
      },
    ),
  );
  const events = body
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    )
    .filter(Boolean);
  const rpc = yield* decode("parallel", RpcResponse, events.at(-1) ?? body);
  if (rpc.error || rpc.result?.isError)
    return yield* new ProviderError({ provider: "parallel", reason: "unavailable" });
  return rpc.result?.content?.[0]?.text ?? "";
});
export const parallel: Provider = {
  name: "parallel",
  search: Effect.fn("parallel.search")(function* (input: SearchInput) {
    const { key, query, count } = input;
    const body = key
      ? yield* request(
          "parallel",
          post(
            "https://api.parallel.ai/v1/search",
            { "x-api-key": key },
            {
              objective: query,
              search_queries: [query],
              mode: "fast",
              advanced_settings: {
                max_results: Math.min(count, 10),
                source_policy: input.freshness
                  ? { after_date: after(input)?.slice(0, 10) }
                  : undefined,
              },
            },
          ),
        )
      : yield* anonymous(query);
    const { results } = yield* decode("parallel", ParallelResponse, body);
    return results.map((item) => ({
      url: item.url,
      title: item.title ?? "",
      published: item.publish_date,
      snippet: item.excerpts?.join(" ") ?? "",
    }));
  }),
};
