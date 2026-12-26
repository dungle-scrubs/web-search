import { Clock, Effect } from "effect";
import type { ProviderError } from "./errors.js";
import type { HttpClient } from "./http.js";
import { credits } from "./providers/firecrawl.js";
import { billing } from "./providers/keenable.js";
import { totals } from "./providers/tinyfish.js";
import { attempt, providers } from "./search.js";
import { Settings } from "./settings.js";
import { active, CooldownStore } from "./store.js";
import type { Provider } from "./types.js";

export interface UsageRow {
  readonly asOf: string | null;
  readonly configured: boolean;
  readonly coolingDownUntil: string | null;
  readonly limit: number | null;
  readonly note: string;
  readonly provider: Provider;
  readonly remaining: number | null;
  readonly resetsAt: string | null;
  readonly source: "live" | "last_known" | "unknown";
  readonly unit: string;
}
function iso(time: number | null): string | null {
  return time !== null && Math.abs(time) <= 8.64e15
    ? new Date(time).toISOString()
    : null;
}
const units = {
  brave: "searches",
  exa: "searches",
  firecrawl: "credits",
  keenable: "USD",
  parallel: "searches",
  tinyfish: "searches",
};
export const usage = Effect.fn("usage")(function* () {
  const settings = yield* Settings;
  const state = yield* (yield* CooldownStore).load;
  const now = yield* Clock.currentTimeMillis;
  const cooldowns = active(state.cooldowns, now);
  const rows = yield* Effect.forEach(
    providers,
    (provider) => {
      const { key, mode } = attempt(provider, settings);
      const name = provider.name;
      const configured = !!key || mode === "anonymous";
      const cooldown = cooldowns.find((c) => c.provider === name && c.mode === mode);
      const row: UsageRow = {
        asOf: null,
        configured,
        coolingDownUntil: configured ? iso(cooldown?.until ?? null) : null,
        limit: null,
        note: "",
        provider: name,
        remaining: null,
        resetsAt: null,
        source: "unknown",
        unit: units[name],
      };
      const live: UsageRow = { ...row, asOf: iso(now), source: "live" };
      return Effect.gen(function* (): Effect.fn.Return<
        UsageRow,
        ProviderError,
        HttpClient
      > {
        if (!configured) return { ...row, note: "No API key configured" };
        switch (name) {
          case "keenable": {
            if (!key) return { ...row, note: "Keyless searches share an IP limit" };
            const info = yield* billing(key);
            const remaining = info.account.balance.available.amount;
            const price = info.prices.find((p) => p.sku === "search.pro")?.unit_price
              .amount;
            return {
              ...live,
              remaining,
              note:
                price && price > 0
                  ? `About ${Math.floor(remaining / price)} searches at the search.pro price`
                  : "search.pro price unknown",
            };
          }
          case "parallel":
            return {
              ...row,
              note: key
                ? "Balance needs an account login token at https://platform.parallel.ai. Keep cards off file. Spend limits only notify."
                : "Anonymous use has no published quota and no account to bill",
            };
          case "exa":
            return {
              ...row,
              note: "Balance needs a service key at https://dashboard.exa.ai/billing",
            };
          case "firecrawl": {
            const data = yield* credits(key);
            return {
              ...live,
              remaining: data.remainingCredits,
              limit: data.planCredits ?? null,
              resetsAt: data.billingPeriodEnd
                ? iso(Date.parse(data.billingPeriodEnd))
                : null,
            };
          }
          case "brave": {
            const last = state.brave;
            return last
              ? {
                  ...row,
                  asOf: iso(last.asOf),
                  remaining: last.remaining,
                  limit: last.limit,
                  resetsAt: iso(last.reset),
                  source: "last_known",
                }
              : { ...row, note: "No monthly headers recorded" };
          }
          case "tinyfish":
            return {
              ...live,
              note: `${yield* totals(key, now)} searches used today (UTC)`,
            };
        }
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed({ ...row, note: `Usage unavailable: ${error.message}` }),
        ),
      );
    },
    { concurrency: "unbounded" },
  );
  return { providers: rows };
});
export function table(rows: readonly UsageRow[]): string {
  const cells = [
    [
      "Provider",
      "Configured",
      "Source",
      "Remaining",
      "Limit",
      "Unit",
      "Resets",
      "As of",
      "Cooldown",
      "Note",
    ],
    ...rows.map((row) =>
      [
        row.provider,
        row.configured ? "yes" : "no",
        row.source,
        row.remaining,
        row.limit,
        row.unit,
        row.resetsAt,
        row.asOf,
        row.coolingDownUntil,
        row.note,
      ].map((value) => String(value ?? "-")),
    ),
  ];
  const widths = cells[0]?.map((_, index) =>
    Math.max(...cells.map((row) => row[index]?.length ?? 0)),
  );
  return cells
    .map((row) =>
      row
        .map((cell, index) => cell.padEnd(widths?.[index] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}
