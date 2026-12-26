/**
 * Histories and the model for a run of searches that share one memory.
 *
 * A history is a few searches in a row. Before each one the clock moves, keys
 * may be added or removed, and every service gets a script for how it will
 * answer. Every combination is legal: services fail as they like, and a person
 * can change keys or correct the clock at any time.
 */
import fc from "fast-check";
import type { Freshness, Provider, Reason } from "../../src/types.js";
import type { Balance, Keys, Lane, Meter, Reply, Wait } from "./world.js";
import { dateForms, services } from "./world.js";

export interface Step {
  /** Milliseconds since the last search ended. Negative when a clock is set back. */
  readonly wait: number;
  readonly count: number;
  readonly freshness: Freshness | null;
  readonly keys: Keys;
  readonly replies: Readonly<Record<Lane, Reply>>;
  readonly balance: Balance;
  readonly meter: Meter;
  readonly latency: number;
}
export interface History {
  /** The day of the first search: a usual one, or the last of an awkward year. */
  readonly opens: number;
  /** Time of day of the first search: free allowances return at midnight UTC. */
  readonly timeOfDay: number;
  readonly steps: readonly Step[];
}

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
export const day = 24 * hour;
export const firstDay = Date.UTC(2026, 11, 26);
// Dates with two-digit years are hard to read around these New Years.
export const newYears = [Date.UTC(2049, 11, 31), Date.UTC(2099, 11, 31)] as const;

// Waits sit around every pause length the rules name: 60 s, 10 min, 1 h, 24 h.
const near = (values: readonly number[], spread: number) =>
  fc.oneof(
    ...values.map((v) => fc.integer({ min: Math.max(0, v - spread), max: v + spread })),
  );
const is = <const T extends string>(name: T) => fc.constant(name);
const seconds = near([0, 5, 60, 3600, 86400, 30 * 86400], 2);
const wait: fc.Arbitrary<Wait> = fc.oneof(
  fc.record({ as: is("nothing") }),
  fc.record({ as: is("seconds"), seconds }),
  fc.record({
    as: is("date"),
    seconds: fc.integer({ min: -120, max: 7200 }),
    form: fc.constantFrom(...dateForms),
  }),
  fc.record({
    as: is("malformed"),
    text: fc.constantFrom(
      "-5",
      "1.5",
      "1.5 GMT",
      "Fake Dec 26 23:59:59 2026",
      "soon",
      "",
      "+30",
      "5 seconds",
    ),
  }),
);
const failure = fc.oneof(
  fc.record({ is: is("garbled") }),
  fc.record({ is: is("failed inside"), how: fc.constantFrom("error", "flag") }),
  fc.record({
    is: is("hollow"),
    missing: fc.constantFrom("result", "content", "text"),
  }),
  fc.record({ is: is("offline") }),
  fc.record({
    is: is("status"),
    status: fc.constantFrom(
      300,
      302,
      400,
      401,
      402,
      403,
      404,
      422,
      499,
      500,
      502,
      503,
      529,
    ),
  }),
  fc.record({ is: is("busy"), wait, body: fc.constantFrom("json", "page") }),
  fc.record({
    is: is("spent"),
    dialect: fc.constantFrom("brave", "tinyfish"),
  }),
);
const reply: fc.Arbitrary<Reply> = fc.oneof(
  {
    weight: 1,
    arbitrary: fc.record({ is: is("results"), found: fc.integer({ min: 1, max: 25 }) }),
  },
  { weight: 1, arbitrary: fc.record({ is: is("empty") }) },
  { weight: 5, arbitrary: failure },
);
const flag = fc.boolean();
const step: fc.Arbitrary<Step> = fc.record({
  wait: fc.oneof(
    { weight: 6, arbitrary: near([0, minute, 10 * minute, hour, day], 90 * second) },
    { weight: 1, arbitrary: fc.integer({ min: -3 * day, max: 0 }) },
  ),
  count: fc.integer({ min: 1, max: 25 }),
  freshness: fc.option(fc.constantFrom("day", "week", "month", "year"), { freq: 2 }),
  keys: fc.record({
    keenable: flag,
    parallel: flag,
    exa: flag,
    firecrawl: flag,
    brave: flag,
    tinyfish: flag,
  }),
  replies: fc.record({
    keenable: reply,
    "keenable-open": reply,
    parallel: reply,
    "parallel-open": reply,
    exa: reply,
    firecrawl: reply,
    brave: reply,
    tinyfish: reply,
  }),
  balance: fc.record({
    credits: fc.constantFrom(0, 99, 100, 5000),
    failure: fc.option(failure, { freq: 3 }),
  }),
  meter: fc.record({
    limit: fc.option(fc.integer({ min: 0, max: 2000 })),
    remaining: fc.option(fc.integer({ min: 0, max: 2000 })),
    reset: fc.option(seconds),
  }),
  latency: fc.integer({ min: 0, max: 15 * second }),
});
export const histories: fc.Arbitrary<History> = fc.record({
  opens: fc.constantFrom(firstDay, ...newYears),
  timeOfDay: fc.integer({ min: 0, max: day - 1 }),
  steps: fc.array(step, { minLength: 1, maxLength: 5 }),
});

/** Edits every search of a generated history, to build one that reaches a state. */
export function rewrite(
  base: History,
  edits: readonly (Partial<Omit<Step, "replies">> & {
    readonly replies?: Partial<Record<Lane, Reply>>;
  })[],
): History {
  const [first] = base.steps;
  if (!first) return base;
  return {
    ...base,
    steps: edits.map((edit, i) => {
      const from = base.steps[i] ?? first;
      return { ...from, ...edit, replies: { ...from.replies, ...edit.replies } };
    }),
  };
}

// The model ------------------------------------------------------------------
//
// It answers one question: which lanes are asked, in what order, and what does
// each say? It works on meanings, never on status codes in headers or bodies,
// and it keeps one thing between searches: until when each lane is paused.

type PauseReason = "quota" | "auth" | "rate_limited" | "unavailable";
interface Pause {
  readonly reason: PauseReason;
  readonly until: number;
}
export type Pauses = Partial<Record<Lane, Pause>>;
/** Brave prints its monthly allowance on some replies. It is kept for later. */
export interface Allowance {
  readonly asOf: number;
  readonly limit: number | null;
  readonly remaining: number | null;
  readonly reset: number | null;
}
export interface Skip {
  readonly lane: Lane;
  readonly reason: Reason;
  readonly retryAt: number | null;
}
export interface Expected {
  readonly asked: readonly string[];
  readonly skips: readonly Skip[];
  readonly answer: { readonly lane: Lane; readonly found: number } | null;
  readonly pauses: Pauses;
  readonly allowance: Allowance | null;
  readonly ended: number;
  /** Which of the states the laws depend on this search entered. */
  readonly entered: readonly State[];
}
export const states = [
  "second pass answers",
  "pause outlasted",
  "paused lane passed over",
  "open Parallel after a refused key",
  "open Parallel on the second pass",
  "resting open Parallel gets its one try",
  "every valid answer empty",
  "nobody answered",
  "low balance",
  "clock set back past a pause",
  "malformed wait",
  "allowance back at midnight",
] as const;
export type State = (typeof states)[number];

/** The lane each service is reached by. No lane means it has no key. */
export function laneOf(service: Provider, keys: Keys): Lane | null {
  if (keys[service]) return service;
  if (service === "keenable") return "keenable-open";
  if (service === "parallel") return "parallel-open";
  return null;
}
/** A pause counts until it ends. One that ends over a day from now came from a
 * clock that has since been set back, because no pause lasts longer than that. */
export const holds = (pause: Pause | undefined, now: number) =>
  pause !== undefined && pause.until > now && pause.until - now <= day;

/** What a failure means, and when to try again: null for "no pause". */
function meaning(
  lane: Lane,
  reply: Exclude<Reply, { is: "results" | "empty" }>,
  meter: Meter,
  now: number,
): { reason: Reason; until: number | null } {
  const paused = (reason: PauseReason, length: number, longest = length) => ({
    reason,
    until: now + Math.min(length, longest),
  });
  switch (reply.is) {
    case "failed inside":
      return paused("unavailable", minute);
    case "hollow":
    case "garbled":
      return { reason: "invalid_response", until: null };
    case "offline":
      return paused("unavailable", minute);
    case "status":
      if (reply.status === 402) return paused("quota", hour);
      if (reply.status === 401 || reply.status === 403)
        return paused("auth", 10 * minute);
      return reply.status >= 500
        ? paused("unavailable", minute)
        : { reason: "bad_request", until: null };
    case "busy":
      switch (reply.wait.as) {
        case "seconds":
          return paused("rate_limited", reply.wait.seconds * second, hour);
        case "date": {
          // HTTP dates have no fraction of a second.
          const at = Math.floor((now + reply.wait.seconds * second) / second) * second;
          return paused("rate_limited", at - now, hour);
        }
        default:
          return paused("rate_limited", minute);
      }
    case "spent":
      // Each service's words count only when that service says them.
      if (lane === "brave" && reply.dialect === "brave")
        return meter.reset === null
          ? paused("quota", hour)
          : paused("quota", meter.reset * second, day);
      if (lane === "tinyfish" && reply.dialect === "tinyfish")
        return paused("quota", day - (now % day));
      return paused("rate_limited", minute);
  }
}

/** One search, told as a walk along the lanes in their fixed order. */
export function expectSearch(
  step: Step,
  started: number,
  before: Pauses,
  known: Allowance | null,
): Expected {
  const held = Object.fromEntries(
    Object.entries(before).filter(([, pause]) => holds(pause, started)),
  ) as Pauses;
  const pauses: Pauses = { ...held };
  const asked: string[] = [];
  const skips: Skip[] = [];
  const entered = new Set<State>();
  let allowance = known;
  let now = started;
  let empty: Lane | null = null;
  if (Object.entries(before).some(([, p]) => p && p.until - started > day))
    entered.add("clock set back past a pause");
  if (Object.entries(before).some(([, p]) => p && p.until <= started))
    entered.add("pause outlasted");

  /** Asks a lane. Returns the number of results, or null to move on. */
  function ask(lane: Lane): number | null {
    let reply = step.replies[lane];
    if (lane === "firecrawl") {
      asked.push("firecrawl-balance");
      now += step.latency;
      // Below 100 credits a search could run the account dry, so none is sent.
      if (step.balance.failure) reply = step.balance.failure;
      else if (step.balance.credits < 100) {
        reply = { is: "status", status: 402 };
        entered.add("low balance");
      }
    }
    if (lane !== "firecrawl" || reply === step.replies[lane]) {
      asked.push(lane);
      now += step.latency;
    }
    const { limit, remaining, reset } = step.meter;
    const printed = limit !== null || remaining !== null || reset !== null;
    if (lane === "brave" && reply.is !== "offline" && printed)
      allowance = {
        asOf: now,
        limit,
        remaining,
        reset: reset === null ? null : now + reset * second,
      };
    delete pauses[lane];
    if (reply.is === "results") return reply.found;
    if (reply.is === "empty") {
      empty ??= lane;
      skips.push({ lane, reason: "empty", retryAt: null });
      return null;
    }
    const { reason, until } = meaning(lane, reply, step.meter, now);
    if (reply.is === "busy" && reply.wait.as === "malformed")
      entered.add("malformed wait");
    if (lane === "tinyfish" && reason === "quota" && reply.is === "spent")
      entered.add("allowance back at midnight");
    if (until !== null) pauses[lane] = { reason: reason as PauseReason, until };
    skips.push({ lane, reason, retryAt: until });
    return null;
  }

  /**
   * One lane's turn, with the detour from a refused Parallel key. On the second
   * pass the detour can lead to an open lane that is itself resting. It has not
   * had its turn yet, so it gets the same one try as every resting lane.
   */
  function turn(lane: Lane, second: boolean): { lane: Lane; found: number } | null {
    if (lane === "parallel-open" && step.freshness) {
      skips.push({ lane, reason: "unsupported", retryAt: null });
      return null;
    }
    const pause = held[lane];
    const passing =
      pause && (pause.reason === "rate_limited" || pause.reason === "unavailable");
    if (pause && !(second && passing)) {
      entered.add("paused lane passed over");
      skips.push({ lane, reason: pause.reason, retryAt: pause.until });
      if (passing) later.push(lane);
    } else {
      if (pause && lane === "parallel-open" && !later.includes(lane))
        entered.add("resting open Parallel gets its one try");
      const found = ask(lane);
      if (found !== null) return { lane, found };
    }
    const last = skips.at(-1)?.reason;
    if (lane === "parallel" && (last === "quota" || last === "auth")) {
      entered.add("open Parallel after a refused key");
      if (second) entered.add("open Parallel on the second pass");
      return turn("parallel-open", second);
    }
    return null;
  }
  const later: Lane[] = [];
  const finish = (answer: Expected["answer"]): Expected => ({
    asked,
    skips,
    answer,
    pauses,
    allowance,
    ended: now,
    entered: [...entered],
  });
  for (const service of services) {
    const lane = laneOf(service, step.keys);
    if (!lane) {
      skips.push({ lane: service, reason: "not_configured", retryAt: null });
      continue;
    }
    const answer = turn(lane, false);
    if (answer) return finish(answer);
  }
  for (const lane of [...later]) {
    const answer = turn(lane, true);
    if (answer) {
      entered.add("second pass answers");
      return finish(answer);
    }
  }
  entered.add(empty ? "every valid answer empty" : "nobody answered");
  return finish(empty && { lane: empty, found: 0 });
}

/** The pause a service shows right now, on the lane its keys would use. */
export function showing(
  service: Provider,
  keys: Keys,
  pauses: Pauses,
  now: number,
): number | null {
  const lane = laneOf(service, keys);
  const pause = lane ? pauses[lane] : undefined;
  return pause && holds(pause, now) ? pause.until : null;
}

/** The whole history, each search starting from what the last one left. */
export function expectAll(
  history: History,
): readonly (Expected & { started: number })[] {
  let now = history.opens + history.timeOfDay;
  let pauses: Pauses = {};
  let allowance: Allowance | null = null;
  return history.steps.map((step) => {
    const started = now + step.wait;
    const expected = expectSearch(step, started, pauses, allowance);
    ({ pauses, allowance, ended: now } = expected);
    return { ...expected, started };
  });
}
