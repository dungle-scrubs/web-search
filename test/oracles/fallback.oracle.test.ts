/**
 * # Which service answers a search
 *
 * `webSearch` tries six services in a fixed order and returns the first
 * results it gets. A service that fails is left alone for a while, so the next
 * search does not wait for it again. This oracle states those rules for any run
 * of searches: whichever services fail, however they fail, whatever keys are
 * set, and however long passes in between.
 *
 * The histories and the model are in `history.ts`, the stand-in services in
 * `world.ts`. The driver runs the real `webSearch` against one shared memory
 * and records every request it sends and everything it returns. The check
 * compares after each search, because a wrong pause shows only in a later one.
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
import { webSearch } from "../../src/search.js";
import { Settings } from "../../src/settings.js";
import { memoryStore } from "../../src/store.js";
import {
  day,
  expectAll,
  type History,
  histories,
  newYears,
  rewrite,
  type Skip,
  states,
} from "./history.js";
import type { Asked, Keys, Lane, Reply } from "./world.js";
import {
  crashed,
  keyOf,
  pageOf,
  services,
  settings,
  windows,
  witness,
  world,
} from "./world.js";

const query = "node lts";

/** What a caller sees of one search, and what the services saw of it. */
interface Seen {
  readonly asked: readonly Asked[];
  readonly outcome:
    | { readonly provider: string; readonly urls: readonly string[] }
    | { readonly error: string; readonly message: string };
  readonly skipped: readonly {
    provider: string;
    mode: string | null;
    reason: string;
    message: string;
    retryAt: string | null;
  }[];
}

async function drive(
  history: History,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> {
  let asked: Asked[] = [];
  let script = { ...history.steps[0], started: 0 } as History["steps"][number] & {
    started: number;
  };
  const program = Effect.gen(function* () {
    yield* TestClock.setTime(history.opens + history.timeOfDay);
    for (const [index, step] of history.steps.entries()) {
      const now = yield* TestClock.testClockWith((clock) =>
        Effect.sync(() => clock.currentTimeMillisUnsafe()),
      );
      yield* TestClock.setTime(now + step.wait);
      script = { ...step, started: now + step.wait };
      asked = [];
      const result = yield* webSearch({
        query,
        count: step.count,
        freshness: step.freshness ?? undefined,
      }).pipe(Effect.provideService(Settings, settings(step.keys)), Effect.result);
      const seen: Seen = Result.isSuccess(result)
        ? {
            asked,
            outcome: {
              provider: result.success.provider,
              urls: result.success.results.map((r) => r.url),
            },
            skipped: result.success.skipped.map((s) => ({ ...s })),
          }
        : {
            asked,
            outcome: { error: result.failure._tag, message: result.failure.message },
            skipped:
              result.failure._tag === "AllProvidersFailed"
                ? result.failure.skipped.map((s) => ({ ...s }))
                : [],
          };
      observe(`search ${index + 1}`, seen);
    }
  });
  const layer = Layer.mergeAll(
    memoryStore(),
    world(
      () => script,
      (request) => asked.push(request),
    ),
  ).pipe(Layer.provideMerge(TestClock.layer()));
  await witness(observe, () =>
    Effect.runPromise(program.pipe(Effect.provide(layer), Effect.scoped)),
  );
}

/** A lane in the caller's words: the service, and whether a key was used. */
function named(lane: Lane): { provider: string; mode: string | null } {
  const provider = lane.replace("-open", "");
  if (provider !== "keenable" && provider !== "parallel")
    return { provider, mode: null };
  return { provider, mode: lane.endsWith("-open") ? "anonymous" : "keyed" };
}
const told = ({ lane, reason, retryAt }: Skip) => ({
  ...named(lane),
  reason,
  retryAt: retryAt === null ? null : new Date(retryAt).toISOString(),
});
/** The most results each lane may be asked for. More than 10 costs extra. */
const most: Partial<Record<Asked["lane"], number>> = {
  keenable: 20,
  "keenable-open": 20,
  parallel: 10,
  exa: 10,
  firecrawl: 10,
  brave: 20,
};

const keys = (...on: (keyof Keys)[]): Keys =>
  Object.fromEntries(services.map((s) => [s, on.includes(s)])) as Keys;
const every = keys(...services);
const down: Reply = { is: "status", status: 503 };
const found: Reply = { is: "results", found: 3 };
const broken = { "keenable-open": down, "parallel-open": down } as const;
const rich = { credits: 5000, failure: null };

oracleProperty({
  id: "web-search/fallback",
  owns: [
    "src/search.ts",
    "src/store.ts#active",
    "src/provider.ts#classify",
    "src/provider.ts#request",
    "src/provider.ts#httpDate",
    "src/provider.ts#post",
    "src/provider.ts#after",
    "src/provider.ts#monthly",
    "src/provider.ts#midnight",
    "src/providers/parallel.ts",
    "src/providers/exa.ts",
    "src/providers/firecrawl.ts",
    "src/providers/keenable.ts#keenable",
    "src/providers/brave.ts#brave",
    "src/providers/tinyfish.ts#tinyfish",
  ],
  law: {
    statement:
      "For every run of searches, each search asks the services in their fixed order, passes over the paused ones, stops at the first results, gives the paused-but-passing ones one second chance, and reports every service it moved past with the reason and the time to try again.",
    authority:
      "README.md, 'Providers and privacy' and 'CLI'; the owner's request for 'best > available' with graceful fallbacks and no charges, 2026-12-26.",
    limits:
      "The services are stand-ins that follow their published formats (world.ts); the live services are not called. Searches run one after another, so two runs at once are not covered.",
  },
  histories: {
    arbitrary: histories,
    runs: 300,
    fixedSeeds: [20261226, 7],
    states,
    constructed: [
      {
        name: "everything is resting and one has recovered",
        enters: ["second pass answers", "paused lane passed over"],
        build: (base) =>
          rewrite(base, [
            { wait: 0, latency: 0, freshness: null, keys: keys(), replies: broken },
            {
              wait: 1000,
              latency: 0,
              freshness: null,
              keys: keys(),
              replies: { "keenable-open": down, "parallel-open": found },
            },
          ]),
      },
      {
        name: "a pause ends",
        enters: ["pause outlasted"],
        build: (base) =>
          rewrite(base, [
            { wait: 0, latency: 0, freshness: null, keys: keys(), replies: broken },
            { wait: 60_000, latency: 0, keys: keys() },
          ]),
      },
      {
        name: "a full day's pause, met again at once",
        enters: ["paused lane passed over"],
        build: (base) =>
          rewrite(base, [
            {
              wait: 0,
              latency: 0,
              freshness: "day",
              keys: keys("brave"),
              meter: { limit: 1, remaining: 0, reset: 86_400 },
              replies: {
                "keenable-open": { is: "empty" },
                brave: { is: "spent", dialect: "brave" },
              },
            },
            {
              wait: 0,
              freshness: "day",
              keys: keys("brave"),
              replies: { "keenable-open": { is: "empty" } },
            },
          ]),
      },
      {
        name: "a refused Parallel key",
        enters: ["open Parallel after a refused key"],
        build: (base) =>
          rewrite(base, [
            {
              wait: 0,
              freshness: null,
              keys: keys("parallel"),
              replies: {
                "keenable-open": { is: "empty" },
                parallel: { is: "status", status: 402 },
                "parallel-open": found,
              },
            },
          ]),
      },
      {
        name: "a Parallel key refused on its second chance",
        enters: ["open Parallel on the second pass"],
        build: (base) =>
          rewrite(base, [
            {
              wait: 0,
              latency: 0,
              freshness: null,
              keys: keys("parallel"),
              replies: { "keenable-open": down, parallel: down },
            },
            {
              wait: 1000,
              freshness: null,
              keys: keys("parallel"),
              replies: {
                "keenable-open": down,
                parallel: { is: "status", status: 401 },
              },
            },
          ]),
      },
      {
        name: "a Parallel key refused while open Parallel rests",
        enters: ["resting open Parallel gets its one try"],
        build: (base) =>
          rewrite(base, [
            { wait: 0, latency: 0, freshness: null, keys: keys(), replies: broken },
            {
              wait: 1000,
              latency: 0,
              freshness: null,
              keys: keys("parallel"),
              replies: { ...broken, parallel: down },
            },
            {
              wait: 1000,
              latency: 0,
              freshness: null,
              keys: keys("parallel"),
              replies: { ...broken, parallel: { is: "status", status: 401 } },
            },
          ]),
      },
      {
        name: "nothing to find",
        enters: ["every valid answer empty"],
        build: (base) =>
          rewrite(base, [
            {
              wait: 0,
              freshness: null,
              keys: keys(),
              replies: { "keenable-open": down, "parallel-open": { is: "empty" } },
            },
          ]),
      },
      {
        name: "nobody answers",
        enters: ["nobody answered"],
        build: (base) =>
          rewrite(base, [{ wait: 0, freshness: null, keys: keys(), replies: broken }]),
      },
      {
        name: "Firecrawl is nearly out of credits",
        enters: ["low balance"],
        build: (base) =>
          rewrite(base, [
            {
              wait: 0,
              freshness: null,
              keys: keys("firecrawl"),
              balance: { credits: 99, failure: null },
              replies: { ...broken, firecrawl: found },
            },
          ]),
      },
      {
        name: "the clock is set back two days",
        enters: ["clock set back past a pause"],
        build: (base) =>
          rewrite(base, [
            { wait: 0, freshness: null, keys: keys(), replies: broken },
            { wait: -2 * 86_400_000, keys: keys() },
          ]),
      },
      {
        name: "a wait that is not a number or a date",
        enters: ["malformed wait"],
        build: (base) =>
          rewrite(base, [
            {
              wait: 0,
              keys: every,
              replies: {
                keenable: {
                  is: "busy",
                  body: "json",
                  wait: { as: "malformed", text: "1.5" },
                },
              },
            },
          ]),
      },
      ...newYears.map((opens) => ({
        name: `a two-digit year across New Year ${new Date(opens).getUTCFullYear() + 1}`,
        enters: ["paused lane passed over"],
        build: (base: History): History => ({
          ...rewrite(base, [
            {
              wait: 0,
              latency: 0,
              freshness: null,
              keys: keys(),
              replies: {
                ...broken,
                "keenable-open": {
                  is: "busy",
                  body: "json",
                  wait: { as: "date", form: "rfc850", seconds: 1800 },
                },
              },
            },
            { wait: 90_000, freshness: null, keys: keys(), replies: broken },
          ]),
          opens,
          timeOfDay: day - 60_000,
        }),
      })),
      {
        name: "TinyFish's free searches are used up",
        enters: ["allowance back at midnight"],
        build: (base) =>
          rewrite(base, [
            {
              wait: 0,
              freshness: "day",
              keys: keys("tinyfish"),
              balance: rich,
              replies: {
                "keenable-open": down,
                tinyfish: { is: "spent", dialect: "tinyfish" },
              },
            },
          ]),
      },
    ],
  },
  model: (history) => expectAll(history),
  reached: (_history, _trace, expected) => expected.flatMap((e) => [...e.entered]),
  driver: drive,
  check(history, trace, expected) {
    if (crashed(trace))
      return violation("crash", "the program crashed", "never crashes");
    for (const [index, step] of history.steps.entries()) {
      const checkpoint = `search ${index + 1}`;
      const seen = trace[index]?.value as Seen | undefined;
      const owed = expected[index];
      if (!seen || !owed)
        return violation(checkpoint, "the search gave no answer", "always answers");

      // The order of requests is the order of preference, and a request to a
      // paused service, or a search on a low balance, would show up here.
      const verdict =
        differs(
          checkpoint,
          "asks the right services",
          seen.asked.map((a) => a.lane),
          owed.asked,
        ) ??
        differs(
          checkpoint,
          "reports what it moved past",
          seen.skipped.map(({ message: _, ...skip }) => skip),
          owed.skips.map(told),
        ) ??
        differs(
          checkpoint,
          "first results win",
          "provider" in seen.outcome ? seen.outcome : seen.outcome.error,
          owed.answer
            ? {
                provider: named(owed.answer.lane).provider,
                urls: Array.from(
                  { length: Math.min(owed.answer.found, step.count, 20) },
                  (_, i) => pageOf(owed.answer?.lane ?? "exa", i).url,
                ),
              }
            : "AllProvidersFailed",
        );
      if (verdict) return verdict;

      for (const skip of seen.skipped)
        if (skip.message !== skip.reason.replace(/_/g, " "))
          return violation(checkpoint, skip.message, "reports what it moved past");
      // "No results" would be a lie: nobody looked.
      if (
        "message" in seen.outcome &&
        (!seen.outcome.message.startsWith("Search unavailable: ") ||
          seen.outcome.message.includes("no results") ||
          !seen.skipped.every(
            (s) =>
              "message" in seen.outcome &&
              seen.outcome.message.includes(`${s.provider} ${s.message}`),
          ))
      )
        return violation(
          checkpoint,
          seen.outcome.message,
          "says search is unavailable",
        );

      for (const request of seen.asked) {
        const { lane } = request;
        if (lane === "usage" || lane === "unknown")
          return violation(checkpoint, `asked ${lane}`, "asks the right services");
        const service = lane === "firecrawl-balance" ? "firecrawl" : lane;
        const shape =
          differs(
            checkpoint,
            "keys go only to their own service",
            request.carries,
            service.endsWith("-open") ? [] : [service],
          ) ??
          (lane === "firecrawl-balance"
            ? undefined
            : differs(
                checkpoint,
                "asks for what the caller wanted",
                { most: request.most, query: request.query, days: request.days },
                {
                  most:
                    most[lane] === undefined
                      ? null
                      : Math.min(step.count, most[lane] ?? 0),
                  query,
                  days: step.freshness ? windows[step.freshness] : null,
                },
              ));
        if (shape) return shape;
        // Firecrawl's search is slower, so it gets longer than the usual wait.
        const patience = differs(
          checkpoint,
          "waits long enough",
          request.patience,
          lane === "firecrawl" ? 15_000 : null,
        );
        if (patience) return patience;
      }
      if (
        services.some((s) =>
          JSON.stringify([seen.outcome, seen.skipped]).includes(keyOf(s)),
        )
      )
        return violation(
          checkpoint,
          "a key was printed",
          "keys go only to their own service",
        );
    }
    return pass;
  },
  calibrations: [
    {
      name: "a paused service is asked anyway",
      law: "asks the right services",
      history: { constructed: "everything is resting and one has recovered" },
      corrupt: (trace) =>
        edit(trace, 1, (seen) => ({ ...seen, asked: [...seen.asked].reverse() })),
    },
    {
      name: "a skip is left out",
      law: "reports what it moved past",
      history: { constructed: "nobody answers" },
      corrupt: (trace) =>
        edit(trace, 0, (seen) => ({ ...seen, skipped: seen.skipped.slice(1) })),
    },
    {
      name: "an outage reads as an empty answer",
      law: "first results win",
      history: { constructed: "nobody answers" },
      corrupt: (trace) =>
        edit(trace, 0, (seen) => ({
          ...seen,
          outcome: { provider: "keenable", urls: [] },
        })),
    },
    {
      name: "a key is sent to another service",
      law: "keys go only to their own service",
      history: { constructed: "nobody answers" },
      corrupt: (trace) =>
        edit(trace, 0, (seen) => ({
          ...seen,
          asked: seen.asked.map((a) => ({ ...a, carries: ["exa"] })),
        })),
    },
  ],
});

function edit(
  trace: readonly Observation[],
  index: number,
  change: (seen: Seen) => Seen,
): readonly Observation[] | undefined {
  return trace[index]
    ? trace.map((o, i) => (i === index ? { ...o, value: change(o.value as Seen) } : o))
    : undefined;
}
