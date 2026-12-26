import { Effect, Result } from "effect";
import { expect, it } from "vitest";
import { HttpError } from "../src/errors.js";
import { braveSearch } from "../src/providers/brave.js";
import { all, denied, empty, fixture, ok, page, response, token } from "./helpers.js";

const balance = (remainingCredits: number) =>
  response({ success: true, data: { remainingCredits } });
const rpc = (result: unknown) =>
  response(
    "event: message\r\ndata: " +
      JSON.stringify({ jsonrpc: "2.0", id: 1, result }) +
      "\r\n\r\n",
  );
const anonymous = rpc({
  content: [
    {
      type: "text",
      text: JSON.stringify({ results: [{ ...page, excerpts: ["a  b", "c"] }, page] }),
    },
  ],
});
it("rejects blank input before HTTP", async () => {
  const f = fixture([]);
  expect(
    await Effect.runPromise(
      f.search({ query: " " }).pipe(Effect.flip, Effect.provide(f.layer)),
    ),
  ).toMatchObject({ _tag: "MissingQuery" });
});
it("sends a bounded keyless Keenable request and normalizes results", async () => {
  const f = fixture([
    response({ results: [{ ...page, snippet: `  a\n b ${"x".repeat(1100)}` }, page] }),
  ]);
  const answer = await Effect.runPromise(
    f.search({ count: 1 }).pipe(Effect.provide(f.layer)),
  );
  expect(answer.results).toEqual([
    { ...page, published: null, snippet: `a b ${"x".repeat(996)}` },
  ]);
  expect(f.requests[0]).toMatchObject({
    url: "https://api.keenable.ai/v1/search/public",
    headers: { "X-Keenable-Title": "web-search" },
  });
  expect(f.requests[0]?.headers).not.toHaveProperty("X-API-Key");
});
it("follows the six tiers and passes freshness without paid options", async () => {
  const f = fixture(
    [
      denied,
      empty,
      empty,
      balance(100),
      response({ success: true, data: { web: [] } }),
      response({ web: { results: [] } }),
      ok,
    ],
    all,
  );
  const answer = await Effect.runPromise(
    f.search({ count: 99, freshness: "week" }).pipe(Effect.provide(f.layer)),
  );
  expect(answer.provider).toBe("tinyfish");
  expect(answer.skipped.map((s) => s.provider)).toEqual([
    "keenable",
    "parallel",
    "exa",
    "firecrawl",
    "brave",
  ]);
  const bodies = f.requests.map((r) => JSON.parse(r.body ?? "{}"));
  expect(bodies[0]).toMatchObject({
    max_results: 20,
    published_after: expect.any(String),
  });
  expect(bodies[1]).toMatchObject({
    mode: "fast",
    advanced_settings: {
      max_results: 10,
      source_policy: { after_date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) },
    },
  });
  expect(bodies[2]).toMatchObject({
    type: "lite",
    numResults: 10,
    startPublishedDate: expect.any(String),
    contents: { highlights: true },
  });
  expect(bodies[4]).toEqual({ query: "node lts", limit: 10, tbs: "qdr:w" });
  expect(f.requests[4]?.timeoutMs).toBe(15000);
  expect(f.requests[5]?.url).toContain("freshness=pw");
  expect(f.requests[6]?.url).toContain("recency_minutes=10080");
});
it("maps Brave results and caps direct requests", async () => {
  const f = fixture([
    response({
      web: { results: [{ ...page, description: "snippet", age: "yesterday" }] },
    }),
  ]);
  expect(
    await Effect.runPromise(
      braveSearch(token, "test query", 100, "week").pipe(Effect.provide(f.layer)),
    ),
  ).toEqual([{ ...page, snippet: "snippet", published: "yesterday" }]);
  expect(f.requests[0]?.url).toContain("count=20&q=test+query&freshness=pw");
});
it("treats a Brave reply without web results as empty", async () => {
  const f = fixture([response({ type: "search" })]);
  expect(
    await Effect.runPromise(braveSearch(token, "q").pipe(Effect.provide(f.layer))),
  ).toEqual([]);
});
it.each([401, 402, 403])("uses anonymous Parallel after keyed %i", async (status) => {
  const f = fixture([denied, response({}, status), anonymous], all);
  const answer = await Effect.runPromise(
    f.search({ count: 1 }).pipe(Effect.provide(f.layer)),
  );
  expect(answer.skipped.map((s) => s.mode)).toEqual(["keyed", "keyed"]);
  expect(answer.results).toEqual([{ ...page, snippet: "a b c", published: null }]);
  expect(f.requests[2]?.headers).toMatchObject({
    "MCP-Protocol-Version": "2025-06-18",
    Accept: "application/json, text/event-stream",
  });
  expect(JSON.stringify(f.requests[2])).not.toContain(token);
});
it.each([
  response({ error: { code: -32600, message: token } }),
  rpc({ isError: true, content: [{ text: token }] }),
])("handles RPC failures without echoing diagnostics", async (reply) => {
  const f = fixture([denied, reply]);
  const failure = await Effect.runPromise(
    f.search().pipe(Effect.flip, Effect.provide(f.layer)),
  );
  expect(failure.message).toMatch(/^Search unavailable/);
  expect(failure.message).not.toMatch(/no results|fixture-credential/);
  expect(failure).toMatchObject({
    skipped: [
      { reason: "auth" },
      { reason: "unavailable" },
      ...Array(4).fill({ reason: "not_configured" }),
    ],
  });
});
it("preserves the first empty result and skips anonymous freshness", async () => {
  const f = fixture([empty]);
  const answer = await Effect.runPromise(
    f.search({ freshness: "day" }).pipe(Effect.provide(f.layer)),
  );
  expect(answer).toMatchObject({ provider: "keenable", results: [] });
  expect(answer.skipped.slice(0, 2).map((s) => s.reason)).toEqual([
    "empty",
    "unsupported",
  ]);
});
it.each([
  [balance(99), "quota"],
  [denied, "auth"],
  [new HttpError(), "unavailable"],
  [response("invalid"), "invalid_response"],
] as const)("never searches on low or unknown credits", async (reply, reason) => {
  const f = fixture([empty, reply], { firecrawlApiKey: token });
  const answer = await Effect.runPromise(
    f.search({ freshness: "day" }).pipe(Effect.provide(f.layer)),
  );
  expect(answer.skipped[3]?.reason).toBe(reason);
  expect(f.requests.map((r) => r.url)).toEqual([
    "https://api.keenable.ai/v1/search/public",
    "https://api.firecrawl.dev/v2/team/credit-usage",
  ]);
});
it.each([
  [402, "quota"],
  [401, "auth"],
  [403, "auth"],
  [429, "rate_limited"],
  [503, "unavailable"],
  [400, "bad_request"],
  [200, "invalid_response"],
] as const)("classifies %i", async (status, reason) => {
  const f = fixture(
    [response(status === 200 ? "<html>" : { error: token }, status), anonymous],
    { keenableApiKey: token },
  );
  const { result, state } = await Effect.runPromise(
    f.inspect.pipe(Effect.provide(f.layer)),
  );
  expect(result).toMatchObject({ success: { skipped: [{ reason }] } });
  expect(JSON.stringify({ result, state })).not.toContain(token);
});
it("redacts echoed credentials in decoded fields", async () => {
  const f = fixture(
    [response({ results: [{ ...page, title: token, snippet: token }] })],
    all,
  );
  expect(
    JSON.stringify(await Effect.runPromise(f.inspect.pipe(Effect.provide(f.layer)))),
  ).not.toContain(token);
});
it("distinguishes empty answers from transport failures", async () => {
  const f = fixture([empty, empty, new HttpError(), new HttpError()]);
  const results = await Effect.runPromise(
    Effect.all([Effect.result(f.search()), Effect.result(f.search())]).pipe(
      Effect.provide(f.layer),
    ),
  );
  expect(results[0]).toMatchObject({ success: { provider: "keenable", results: [] } });
  expect(results[1] && Result.isFailure(results[1])).toBe(true);
});

it("uses anonymous Parallel when a second-pass keyed request exhausts quota", async () => {
  const f = fixture(
    [denied, response({}, 402), anonymous],
    { parallelApiKey: token },
    {
      cooldowns: [
        {
          provider: "parallel",
          mode: "keyed",
          reason: "rate_limited",
          until: Date.now() + 60000,
        },
      ],
    },
  );
  const answer = await Effect.runPromise(f.search().pipe(Effect.provide(f.layer)));
  expect(answer.provider).toBe("parallel");
  expect(f.requests.map((r) => new URL(r.url).hostname)).toEqual([
    "api.keenable.ai",
    "api.parallel.ai",
    "mcp.parallel.ai",
  ]);
});
