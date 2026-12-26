/**
 * # What `usage` reports
 *
 * `web-search usage` shows until when each service is resting. That is only
 * useful if the next search agrees. So the first law ties the report to
 * behavior: a service shows a pause exactly when a search started at that
 * moment would pass it over, and shows the same end.
 *
 * It also shows what is left on each account. There the danger is a number
 * that looks known and is not. So the second law says that a number appears
 * only when its service gave it, and that a row without one says why.
 *
 * It uses the searches and the model from `history.ts`. After each search the
 * clock moves on by the next step's wait, and the driver asks for the report
 * just before that next search.
 */
import {
  differs,
  type Observation,
  oracleProperty,
  pass,
  violation,
} from "@tanstack/oracles";
import { Effect, Layer, Result } from "effect";
import { TestClock } from "effect/testing";
import fc from "fast-check";
import { webSearch } from "../../src/search.js";
import { Settings } from "../../src/settings.js";
import { memoryStore } from "../../src/store.js";
import type { Provider } from "../../src/types.js";
import { usage } from "../../src/usage.js";
import {
  type Allowance,
  day,
  expectAll,
  firstDay,
  histories,
  laneOf,
  rewrite,
  type History as Searches,
  showing,
} from "./history.js";
import type { Books, Keys } from "./world.js";
import { crashed, services, settings, witness, world } from "./world.js";

interface Row {
  readonly provider: string;
  readonly until: string | null;
  readonly configured: boolean;
  readonly source: string;
  readonly unit: string;
  readonly remaining: number | null;
  readonly limit: number | null;
  readonly resetsAt: string | null;
  readonly asOf: string | null;
  /** The whole numbers in the note, such as an estimate of searches left. */
  readonly numbers: readonly number[];
  readonly explained: boolean;
}
interface History {
  readonly searches: Searches;
  /** What the accounts say. They do not change during a history. */
  readonly books: Books;
}

const amount = fc.integer({ min: 0, max: 400_000 });
const reports: fc.Arbitrary<History> = fc.record({
  searches: histories,
  books: fc.record({
    keenable: fc.option(
      fc.record({
        available: amount,
        price: fc.option(fc.integer({ min: -100, max: 100 })),
      }),
    ),
    firecrawl: fc.option(
      fc.record({
        credits: amount,
        plan: fc.option(amount),
        ends: fc.option(fc.integer({ min: firstDay, max: firstDay + 40 * day })),
      }),
    ),
    tinyfish: fc.option(amount),
  }),
});

const all = (on: boolean): Keys => ({
  brave: on,
  exa: on,
  firecrawl: on,
  keenable: on,
  parallel: on,
  tinyfish: on,
});
const noKeys = all(false);
const down = { is: "status", status: 503 } as const;
const inSearches = (base: History, edits: Parameters<typeof rewrite>[1]): History => ({
  ...base,
  searches: rewrite(base.searches, edits),
});
const iso = (time: number | null) =>
  time === null ? null : new Date(time).toISOString();

/** The model: what a row should show, from the keys and the books alone. */
function row(
  service: Provider,
  keys: Keys,
  books: Books,
  allowance: Allowance | null,
  now: number,
): Omit<Row, "provider" | "until"> {
  const blank = {
    configured: laneOf(service, keys) !== null,
    source: "unknown",
    unit: { firecrawl: "credits", keenable: "USD" }[service as string] ?? "searches",
    remaining: null,
    limit: null,
    resetsAt: null,
    asOf: null,
    numbers: [],
    explained: true,
  };
  if (!keys[service]) return blank;
  const live = { ...blank, source: "live", asOf: iso(now) };
  const { firecrawl, keenable, tinyfish } = books;
  if (service === "keenable" && keenable)
    return {
      ...live,
      remaining: keenable.available / 1e4,
      numbers:
        (keenable.price ?? 0) > 0 && keenable.price
          ? [Math.floor(keenable.available / keenable.price)]
          : [],
    };
  if (service === "firecrawl" && firecrawl)
    return {
      ...live,
      remaining: firecrawl.credits,
      limit: firecrawl.plan,
      resetsAt: iso(firecrawl.ends),
      explained: false,
    };
  // TinyFish says what was used today, never what is left.
  if (service === "tinyfish" && tinyfish !== null)
    return { ...live, numbers: [tinyfish] };
  if (service === "brave" && allowance)
    return {
      ...blank,
      source: "last_known",
      remaining: allowance.remaining,
      limit: allowance.limit,
      resetsAt: iso(allowance.reset),
      asOf: iso(allowance.asOf),
      explained: false,
    };
  return blank;
}

async function drive(
  { books, searches }: History,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  type Now = Searches["steps"][number] & { books?: Books; started: number };
  let script = { ...searches.steps[0], started: 0 } as Now;
  const program = Effect.gen(function* () {
    yield* TestClock.setTime(searches.opens + searches.timeOfDay);
    for (const [index, step] of searches.steps.entries()) {
      const started = yield* TestClock.testClockWith((clock) =>
        Effect.sync(() => clock.currentTimeMillisUnsafe() + step.wait),
      );
      yield* TestClock.setTime(started);
      const withKeys = Effect.provideService(Settings, settings(step.keys));
      // Asking for the report takes no time, so the search starts right after.
      script = { ...step, books, latency: 0, started };
      const { providers } = yield* usage().pipe(withKeys);
      observe(
        `report ${index + 1}`,
        providers.map(
          (r): Row => ({
            provider: r.provider,
            until: r.coolingDownUntil,
            configured: r.configured,
            source: r.source,
            unit: r.unit,
            remaining: r.remaining,
            limit: r.limit,
            resetsAt: r.resetsAt,
            asOf: r.asOf,
            numbers: (r.note.match(/\d+/g) ?? []).map(Number),
            explained: r.note !== "",
          }),
        ),
      );
      script = { ...step, started };
      const result = yield* webSearch({
        query: "node lts",
        count: step.count,
        freshness: step.freshness ?? undefined,
      }).pipe(withKeys, Effect.result);
      if (Result.isFailure(result) && result.failure._tag === "MissingQuery")
        return yield* Effect.die(result.failure);
    }
  });
  const layer = Layer.mergeAll(
    memoryStore(),
    world(
      () => script,
      () => {},
    ),
  ).pipe(Layer.provideMerge(TestClock.layer()));
  await witness(observe, () =>
    Effect.runPromise(program.pipe(Effect.provide(layer), Effect.scoped)),
  );
}

const pausesOf = (rows: readonly Row[]) =>
  rows.map(({ provider, until }) => ({ provider, until }));
const numbersOf = (rows: readonly Row[]) =>
  rows.map(({ numbers: _, until: __, ...rest }) => rest);
const change = (trace: readonly Observation[], edit: (row: Row) => Row) =>
  trace.map((o) => ({ ...o, value: (o.value as Row[]).map(edit) }));

oracleProperty({
  id: "web-search/usage",
  owns: [
    "src/usage.ts#usage",
    "src/usage.ts#iso",
    "src/store.ts#active",
    "src/search.ts#webSearch",
    "src/providers/keenable.ts#billing",
    "src/providers/tinyfish.ts#totals",
    "src/providers/firecrawl.ts#credits",
  ],
  law: {
    statement:
      "At every moment, usage shows a service as resting until T exactly when a search started then would pass it over until T. It shows a balance only when the service gave one, and says why when it shows none.",
    authority:
      "README.md, 'CLI': 'Unknown values appear as a dash or JSON null' and 'Brave figures reflect the last recorded response'; the owner's request for a real-time view of usage, 2026-12-26.",
    limits:
      "Keenable's estimate of searches left may be one off, because it divides fractions of a dollar. The wording of notes and the printed table are not checked here, and neither is asking the services at the same time.",
  },
  histories: {
    arbitrary: reports,
    runs: 200,
    fixedSeeds: [20261226, 7],
    states: [
      "shows a pause",
      "hides a pause from a clock set back",
      "Brave allowance",
      "every account answers",
    ],
    constructed: [
      {
        name: "straight after an outage",
        enters: ["shows a pause"],
        build: (base) =>
          inSearches(base, [
            { wait: 0, keys: noKeys, replies: { "keenable-open": down } },
            { wait: 1000, keys: noKeys },
          ]),
      },
      {
        name: "the clock is set back two days",
        enters: ["hides a pause from a clock set back"],
        build: (base) =>
          inSearches(base, [
            { wait: 0, keys: noKeys, replies: { "keenable-open": down } },
            { wait: -2 * day, keys: noKeys },
          ]),
      },
      {
        name: "Brave's month is used up",
        enters: ["Brave allowance"],
        build: (base) =>
          inSearches(base, [
            {
              wait: 0,
              latency: 0,
              freshness: "day",
              keys: { ...noKeys, brave: true },
              meter: { limit: 2000, remaining: 0, reset: 3600 },
              replies: {
                "keenable-open": down,
                brave: { is: "spent", dialect: "brave" },
              },
            },
            { wait: 1000, keys: { ...noKeys, brave: true } },
          ]),
      },
      {
        name: "Brave stops printing its allowance",
        enters: ["Brave allowance"],
        build: (base) =>
          inSearches(
            base,
            [2000, null, null].map((limit) => ({
              wait: 0,
              latency: 0,
              freshness: "day" as const,
              keys: { ...noKeys, brave: true },
              meter: { limit, remaining: limit, reset: null },
              replies: {
                "keenable-open": { is: "empty" as const },
                brave: { is: "results" as const, found: 1 },
              },
            })),
          ),
      },
      {
        name: "every account answers",
        enters: ["every account answers"],
        build: (base) => ({
          ...inSearches(base, [{ wait: 0, keys: all(true) }]),
          books: {
            keenable: { available: 20_000, price: 40 },
            firecrawl: { credits: 200, plan: 500, ends: firstDay + day },
            tinyfish: 17,
          },
        }),
      },
    ],
  },
  model: ({ books, searches }) => {
    const after = expectAll(searches);
    return searches.steps.map((step, index) => {
      const left = after[index - 1];
      const now = after[index]?.started ?? 0;
      const pauses = left?.pauses ?? {};
      return {
        rows: services.map(
          (service): Row => ({
            provider: service,
            until: iso(showing(service, step.keys, pauses, now)),
            ...row(service, step.keys, books, left?.allowance ?? null, now),
          }),
        ),
        ignored: Object.values(pauses).some((p) => p && p.until - now > day),
      };
    });
  },
  reached: (_history, _trace, expected) =>
    expected.flatMap(({ ignored, rows }) => [
      ...(rows.some((r) => r.until) ? ["shows a pause"] : []),
      ...(ignored ? ["hides a pause from a clock set back"] : []),
      ...(rows.some((r) => r.source === "last_known") ? ["Brave allowance"] : []),
      ...(rows.filter((r) => r.source === "live").length === 3
        ? ["every account answers"]
        : []),
    ]),
  driver: drive,
  check(_history, trace, expected) {
    if (crashed(trace))
      return violation("crash", "the program crashed", "never crashes");
    for (const [index, { rows }] of expected.entries()) {
      const checkpoint = `report ${index + 1}`;
      const seen = trace[index]?.value as readonly Row[] | undefined;
      if (!seen) return violation(checkpoint, "no report", "always reports");
      const verdict =
        differs(
          checkpoint,
          "agrees with the next search",
          pausesOf(seen),
          pausesOf(rows),
        ) ??
        differs(
          checkpoint,
          "shows only known numbers",
          numbersOf(seen),
          numbersOf(rows),
        );
      if (verdict) return verdict;
      for (const [at, { numbers, provider }] of rows.entries()) {
        const said = seen[at]?.numbers ?? [];
        const close =
          said.length === numbers.length &&
          numbers.every(
            (n, i) =>
              Math.abs(n - (said[i] ?? Number.NaN)) <=
              (provider === "keenable" ? 1 : 0),
          );
        if (!close)
          return violation(
            checkpoint,
            `${provider} says ${said.join()}, owed ${numbers.join()}`,
            "shows only known numbers",
          );
      }
    }
    return pass;
  },
  calibrations: [
    {
      name: "the report forgets every pause",
      law: "agrees with the next search",
      history: { constructed: "straight after an outage" },
      corrupt: (trace) => change(trace, (r) => ({ ...r, until: null })),
    },
    {
      name: "a missing number reads as zero",
      law: "shows only known numbers",
      history: { constructed: "straight after an outage" },
      corrupt: (trace) => change(trace, (r) => ({ ...r, remaining: r.remaining ?? 0 })),
    },
  ],
});
