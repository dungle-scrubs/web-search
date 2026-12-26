import { Effect } from "effect";
import { expect, it } from "vitest";
import { usage } from "../src/usage.js";
import { all, fixture, response, token } from "./helpers.js";

it("queries only usage endpoints, retaining other rows on failure", async () => {
  const f = fixture(
    [
      response({
        account: { balance: { available: { amount: 2 } } },
        prices: [{ sku: "search.pro", unit_price: { amount: 0.004 } }],
      }),
      response(token, 503),
      response({ total_units: 17 }),
    ],
    all,
    {
      brave: { asOf: 1000, remaining: 5, limit: 10, reset: 5000 },
      cooldowns: [
        { provider: "brave", mode: null, reason: "quota", until: Date.now() + 60000 },
      ],
    },
  );
  const report = await Effect.runPromise(usage().pipe(Effect.provide(f.layer)));
  expect(report.providers).toMatchObject([
    { source: "live", remaining: 2, note: expect.stringContaining("500") },
    { source: "unknown", note: expect.stringContaining("notify") },
    { remaining: null, note: expect.stringContaining("service key") },
    { source: "unknown", note: expect.stringContaining("unavailable") },
    { source: "last_known", remaining: 5, coolingDownUntil: expect.any(String) },
    { source: "live", remaining: null, note: expect.stringContaining("17 searches") },
  ]);
  expect(f.requests.map((r) => new URL(r.url).pathname)).toEqual([
    "/v1/billing",
    "/v2/team/credit-usage",
    "/v1/usage",
  ]);
  const params = new URL(f.requests[2]?.url ?? "").searchParams;
  expect(
    Date.parse(params.get("end_date") ?? "") -
      Date.parse(params.get("start_date") ?? ""),
  ).toBe(86400000);
  expect(JSON.stringify(report)).not.toContain(token);
});
it("reports Firecrawl plan credits and reset", async () => {
  const f = fixture(
    [
      response({
        success: true,
        data: {
          planCredits: 500,
          remainingCredits: 200,
          billingPeriodEnd: "2027-01-01T00:00:00Z",
        },
      }),
    ],
    { firecrawlApiKey: token },
  );
  const report = await Effect.runPromise(usage().pipe(Effect.provide(f.layer)));
  expect(report.providers[3]).toMatchObject({
    remaining: 200,
    limit: 500,
    resetsAt: "2027-01-01T00:00:00.000Z",
  });
});
