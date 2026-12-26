/**
 * A stand-in for the six search services, shared by the oracles in this folder.
 *
 * A lane is one way to ask one service. Keenable and Parallel have two, with a
 * key and without; the others have one. A history says what each lane means to
 * answer ("busy, try again in 5 seconds"). This file turns that into the bytes
 * the service would send, and turns the program's requests back into plain
 * facts. It decides nothing about which lane should be asked.
 */
import type { Observation } from "@tanstack/oracles";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { HttpError } from "../../src/errors.js";
import type { HttpRequest, HttpResponse } from "../../src/http.js";
import { HttpClient } from "../../src/http.js";
import type { SettingsShape } from "../../src/settings.js";
import type { Freshness, Provider, Source } from "../../src/types.js";

export const lanes = [
  "keenable",
  "keenable-open",
  "parallel",
  "parallel-open",
  "exa",
  "firecrawl",
  "brave",
  "tinyfish",
] as const;
export type Lane = (typeof lanes)[number];
export const services = [
  "keenable",
  "parallel",
  "exa",
  "firecrawl",
  "brave",
  "tinyfish",
] as const satisfies readonly Provider[];
export type Keys = Readonly<Record<Provider, boolean>>;

/** HTTP allows three ways to write a date. The first is the current one. */
export const dateForms = ["fixdate", "rfc850", "asctime"] as const;
type DateForm = (typeof dateForms)[number];
function httpDate(time: number, form: DateForm): string {
  const fixdate = new Date(time).toUTCString();
  const [, date = "", month = "", year = "", clock = ""] = fixdate.split(" ");
  const weekday = fixdate.slice(0, 3);
  if (form === "asctime")
    return `${weekday} ${month} ${String(Number(date)).padStart(2)} ${clock} ${year}`;
  if (form === "fixdate") return fixdate;
  const names = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ");
  const name = names[new Date(time).getUTCDay()];
  return `${name}, ${date}-${month}-${year.slice(2)} ${clock} GMT`;
}
/** How a rate-limited service says when to come back. */
export type Wait =
  | { readonly as: "nothing" }
  | { readonly as: "seconds"; readonly seconds: number }
  | { readonly as: "date"; readonly seconds: number; readonly form: DateForm }
  | { readonly as: "malformed"; readonly text: string };

export type Reply =
  | { readonly is: "results"; readonly found: number }
  | { readonly is: "empty" }
  | { readonly is: "garbled" }
  /** A failure told inside a good reply. Only open Parallel does this; the
   * others answer with status 500. */
  | { readonly is: "failed inside"; readonly how: "error" | "flag" }
  /** A good reply with the answer missing. Others send an empty body. */
  | { readonly is: "hollow"; readonly missing: "result" | "content" | "text" }
  | { readonly is: "offline" }
  | { readonly is: "status"; readonly status: number }
  | { readonly is: "busy"; readonly wait: Wait; readonly body: "json" | "page" }
  /** Each service's own way to say its free allowance is gone, sent as 429. */
  | { readonly is: "spent"; readonly dialect: "brave" | "tinyfish" };

/** Brave's monthly allowance, which it prints on replies when it cares to. */
export interface Meter {
  readonly limit: number | null;
  readonly remaining: number | null;
  /** Seconds until the month starts over. */
  readonly reset: number | null;
}

export const keyOf = (service: Provider) => `key-for-${service}`;
export function settings(keys: Keys): SettingsShape {
  return Object.fromEntries(
    services.flatMap((s) => (keys[s] ? [[`${s}ApiKey`, keyOf(s)]] : [])),
  );
}

/** What a request says, whichever service's format it uses. */
export interface Asked {
  readonly lane: Lane | "firecrawl-balance" | "usage" | "unknown";
  readonly most: number | null;
  readonly query: string | null;
  /** The oldest page wanted, in days. */
  readonly days: number | null;
  /** The services whose keys the request carries. */
  readonly carries: readonly Provider[];
  /** How long the program is willing to wait, when it says so. */
  readonly patience: number | null;
}

const dayMs = 24 * 60 * 60 * 1000;
/** Parallel takes a date without a time, so windows count whole days. */
export function understand(req: HttpRequest, started: number): Asked {
  const url = new URL(req.url);
  const body = JSON.parse(req.body ?? "{}");
  const raw = JSON.stringify(req);
  const since = (date: string | undefined) =>
    date === undefined ? null : Math.floor((started - Date.parse(date)) / dayMs);
  const letters: Record<string, number> = { d: 1, w: 7, m: 30, y: 365 };
  const facts = {
    carries: services.filter((s) => raw.includes(keyOf(s))),
    patience: req.timeoutMs ?? null,
  };
  // A service turns away a request that lacks what its documentation asks for,
  // so such a request is not on that service's lane at all.
  const has = (headers: Record<string, string>, posted = true) =>
    (posted
      ? req.method === "POST" && req.headers["Content-Type"] === "application/json"
      : req.method === undefined && req.body === undefined) &&
    Object.entries(headers).every(([name, value]) => req.headers[name] === value);
  const holds = (name: string, posted = true) => has({}, posted) && !!req.headers[name];
  const lane = (is: boolean, name: Asked["lane"]) => (is ? name : "unknown");
  const none = { most: null, query: null, days: null };
  switch (`${url.host}${url.pathname}`) {
    case "api.keenable.ai/v1/search":
    case "api.keenable.ai/v1/search/public":
      return {
        ...facts,
        lane: url.pathname.endsWith("public")
          ? lane(has({ "X-Keenable-Title": "web-search" }), "keenable-open")
          : lane(holds("X-API-Key"), "keenable"),
        most: body.max_results,
        query: body.query,
        days: since(body.published_after),
      };
    case "api.parallel.ai/v1/search":
      return {
        ...facts,
        // Any other mode costs five times as much, so it is not this lane.
        lane: lane(
          holds("x-api-key") &&
            body.mode === "fast" &&
            body.objective === body.search_queries[0],
          "parallel",
        ),
        most: body.advanced_settings.max_results,
        query: body.search_queries.join("|"),
        days: since(body.advanced_settings.source_policy?.after_date),
      };
    case "mcp.parallel.ai/mcp":
      return {
        ...facts,
        ...none,
        lane: lane(
          has({
            Accept: "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-06-18",
          }) &&
            body.jsonrpc === "2.0" &&
            body.id !== undefined &&
            body.method === "tools/call" &&
            body.params.name === "web_search" &&
            body.params.arguments.objective === body.params.arguments.search_queries[0],
          "parallel-open",
        ),
        query: body.params.arguments.search_queries.join("|"),
      };
    case "api.exa.ai/search":
      return {
        ...facts,
        // Without highlights a page comes back with no text.
        lane: lane(
          holds("x-api-key") &&
            body.type === "lite" &&
            body.contents?.highlights === true,
          "exa",
        ),
        most: body.numResults,
        query: body.query,
        days: since(body.startPublishedDate),
      };
    case "api.firecrawl.dev/v2/team/credit-usage":
      return {
        ...facts,
        ...none,
        lane: lane(holds("Authorization", false), "firecrawl-balance"),
      };
    case "api.firecrawl.dev/v2/search":
      return {
        ...facts,
        lane: lane(holds("Authorization"), "firecrawl"),
        most: body.limit,
        query: body.query,
        days: body.tbs === undefined ? null : (letters[body.tbs.slice(4)] ?? -1),
      };
    case "api.search.brave.com/res/v1/web/search": {
      const window = url.searchParams.get("freshness");
      return {
        ...facts,
        lane: lane(
          holds("X-Subscription-Token", false) &&
            has({ Accept: "application/json" }, false),
          "brave",
        ),
        most: Number(url.searchParams.get("count")),
        query: url.searchParams.get("q"),
        days: window === null ? null : (letters[window.slice(1)] ?? -1),
      };
    }
    case "api.search.tinyfish.ai/": {
      const minutes = url.searchParams.get("recency_minutes");
      return {
        ...facts,
        lane: lane(holds("X-API-Key", false), "tinyfish"),
        most: null,
        query: url.searchParams.get("query"),
        days: minutes === null ? null : Number(minutes) / (24 * 60),
      };
    }
    case "api.keenable.ai/v1/billing":
    case "agent.tinyfish.ai/v1/usage":
      return { ...facts, ...none, lane: lane(holds("X-API-Key", false), "usage") };
    default:
      return { ...facts, ...none, lane: "unknown" };
  }
}
export const windows: Record<Freshness, number> = {
  day: 1,
  week: 7,
  month: 30,
  year: 365,
};

/** How anonymous Parallel wraps its one answer. All of these mean the same. */
export const framings = [
  "lf",
  "crlf",
  "plain",
  "comment",
  "progress",
  "split",
] as const;
export type Framing = (typeof framings)[number];
function frame(rpc: unknown, framing: Framing): string {
  const json = JSON.stringify(rpc);
  switch (framing) {
    case "lf":
      return `event: message\ndata: ${json}\n\n`;
    case "crlf":
      return `event: message\r\ndata: ${json}\r\n\r\n`;
    case "plain":
      return json;
    case "comment":
      return `: keep-alive\n\ndata: ${json}\n\n: keep-alive\n\n`;
    case "progress":
      return `data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\ndata: ${json}\n\n`;
    case "split":
      return `data: ${JSON.stringify(rpc, null, 1).split("\n").join("\ndata: ")}\n\n`;
  }
}

/** One lane's answer holding these pages, in that lane's own format. */
export function encode(
  lane: Lane,
  pages: readonly Source[],
  framing: Framing = "crlf",
): string {
  // Services leave out what they do not know, or send null where documented.
  const known = (page: Source, field: string) =>
    page.published === null ? {} : { [field]: page.published };
  switch (lane) {
    case "keenable":
    case "keenable-open":
      return JSON.stringify({
        results: pages.map((p) => ({
          url: p.url,
          title: p.title,
          snippet: p.snippet,
          ...known(p, "published_at"),
        })),
      });
    case "parallel":
    case "parallel-open": {
      const results = pages.map((p) => ({
        url: p.url,
        title: p.title || null,
        publish_date: p.published,
        // The program joins excerpts with a space, so cut only at a space.
        excerpts: p.snippet === "" ? null : p.snippet.split(" "),
      }));
      if (lane === "parallel") return JSON.stringify({ results });
      const text = JSON.stringify({ results });
      return frame(
        { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } },
        framing,
      );
    }
    case "exa":
      return JSON.stringify({
        results: pages.map((p) => ({
          url: p.url,
          title: p.title,
          ...(p.snippet === "" ? {} : { highlights: p.snippet.split(" ") }),
          ...known(p, "publishedDate"),
        })),
      });
    case "firecrawl":
      return JSON.stringify({
        success: true,
        data: {
          web: pages.map((p, i) => ({
            url: p.url,
            title: p.title,
            [i % 2 ? "snippet" : "description"]: p.snippet,
            ...known(p, "date"),
          })),
        },
      });
    case "brave":
      return JSON.stringify(
        pages.length
          ? {
              web: {
                results: pages.map((p) => ({
                  url: p.url,
                  title: p.title,
                  description: p.snippet,
                  ...known(p, "age"),
                })),
              },
            }
          : { type: "search" },
      );
    case "tinyfish":
      return JSON.stringify({
        results: pages.map((p) => ({
          url: p.url,
          title: p.title,
          snippet: p.snippet,
          ...known(p, "date"),
        })),
      });
  }
}
export const pageOf = (lane: Lane, index: number): Source => ({
  published: null,
  snippet: `${lane} ${index}`,
  title: "",
  url: `https://${lane}.example/${index}`,
});

function speak(
  lane: Lane,
  reply: Reply,
  meter: Meter,
  now: number,
): HttpResponse | HttpError {
  const printed =
    lane === "brave"
      ? Object.fromEntries(
          Object.entries(meter).flatMap(([name, value]) => {
            // Each header lists a per-second figure, then the monthly one. An
            // unknown monthly figure is left off or is no number, or the whole
            // header is missing.
            if (value !== null) return [[`x-ratelimit-${name}`, `1, ${value}`]];
            if (name === "limit") return [["x-ratelimit-limit", "1, unlimited"]];
            return name === "remaining" ? [["x-ratelimit-remaining", "1"]] : [];
          }),
        )
      : {};
  const http = (status: number, text: string, more = {}) => ({
    headers: { ...printed, ...more },
    status,
    text,
  });
  switch (reply.is) {
    case "results":
      return http(
        200,
        encode(
          lane,
          Array.from({ length: reply.found }, (_, i) => pageOf(lane, i)),
        ),
      );
    case "empty":
      return http(200, encode(lane, []));
    case "garbled":
      return http(200, "<html>Welcome to the hotel Wi-Fi</html>");
    case "failed inside": {
      if (lane !== "parallel-open") return http(500, "{}");
      const said = { content: [{ type: "text", text: "Search failed" }] };
      return http(
        200,
        frame(
          reply.how === "error"
            ? { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal" } }
            : { jsonrpc: "2.0", id: 1, result: { ...said, isError: true } },
          "crlf",
        ),
      );
    }
    case "hollow": {
      if (lane !== "parallel-open") return http(200, "");
      const result = { result: undefined, content: {}, text: { content: [] } };
      return http(
        200,
        frame({ jsonrpc: "2.0", id: 1, result: result[reply.missing] }, "crlf"),
      );
    }
    case "offline":
      return new HttpError();
    case "status":
      return http(reply.status, "{}");
    case "busy": {
      const { wait } = reply;
      const text =
        reply.body === "json"
          ? JSON.stringify({ error: { code: "RATE_LIMITED" } })
          : "<html>Too many requests</html>";
      if (wait.as === "nothing") return http(429, text);
      return http(429, text, {
        "retry-after":
          wait.as === "malformed"
            ? wait.text
            : wait.as === "seconds"
              ? String(wait.seconds)
              : httpDate(now + wait.seconds * 1000, wait.form),
      });
    }
    case "spent":
      return http(
        429,
        JSON.stringify({
          error:
            reply.dialect === "brave"
              ? { code: "QUOTA_LIMITED" }
              : { details: { reason: "free_allowance_exhausted" } },
        }),
      );
  }
}

/** What Firecrawl's balance check answers: a credit count, or a failure. */
export interface Balance {
  readonly credits: number;
  readonly failure: Exclude<Reply, { is: "results" | "empty" }> | null;
}
/** What the services' own usage pages say. Null: the page is down. */
export interface Books {
  readonly keenable: {
    /** In ten-thousandths of a dollar, so the sums stay exact. */
    readonly available: number;
    readonly price: number | null;
  } | null;
  readonly firecrawl: {
    readonly credits: number;
    readonly plan: number | null;
    readonly ends: number | null;
  } | null;
  readonly tinyfish: number | null;
}
function page(host: string, books: Books, now: number, days: string): string | null {
  const { firecrawl, keenable, tinyfish } = books;
  switch (host) {
    case "api.keenable.ai":
      return (
        keenable &&
        JSON.stringify({
          account: { balance: { available: { amount: keenable.available / 1e4 } } },
          prices: [
            { sku: "search.basic", unit_price: { amount: 99 } },
            ...(keenable.price === null
              ? []
              : [{ sku: "search.pro", unit_price: { amount: keenable.price / 1e4 } }]),
          ],
        })
      );
    case "api.firecrawl.dev":
      return (
        firecrawl &&
        JSON.stringify({
          success: true,
          data: {
            remainingCredits: firecrawl.credits,
            ...(firecrawl.plan === null ? {} : { planCredits: firecrawl.plan }),
            billingPeriodEnd:
              firecrawl.ends === null ? null : new Date(firecrawl.ends).toISOString(),
          },
        })
      );
    default: {
      // Today, by the UTC calendar: from this date up to the next one.
      const today = new Date(now).toISOString().slice(0, 10);
      const next = new Date(now + dayMs).toISOString().slice(0, 10);
      const asked = `product=search&start_date=${today}&end_date=${next}`;
      return tinyfish === null
        ? null
        : JSON.stringify({ total_units: days === asked ? tinyfish : -1 });
    }
  }
}
export interface Script {
  /** Set while a usage report is made, and only then. */
  readonly books?: Books;
  readonly replies: Readonly<Record<Lane, Reply>>;
  readonly balance: Balance;
  readonly meter: Meter;
  /** Every request takes this long to answer. */
  readonly latency: number;
  /** When the search began. */
  readonly started: number;
}

/** Answers from the current script, on the test clock, and logs what was asked. */
export function world(current: () => Script, log: (asked: Asked) => void) {
  return Layer.succeed(
    HttpClient,
    HttpClient.of({
      request: (req) =>
        TestClock.testClockWith((clock) =>
          Effect.gen(function* () {
            const script = current();
            const asked = understand(req, script.started);
            log(asked);
            yield* clock.adjust(script.latency);
            const now = clock.currentTimeMillisUnsafe();
            const credits = JSON.stringify({
              success: true,
              data: { remainingCredits: script.balance.credits },
            });
            const answer = ((): HttpResponse | HttpError => {
              if (script.books) {
                const { host, search } = new URL(req.url);
                const text = page(host, script.books, now, search.slice(1));
                const usable =
                  asked.lane === "usage" || asked.lane === "firecrawl-balance";
                return usable && asked.carries.length === 1 && text !== null
                  ? { headers: {}, status: 200, text }
                  : { headers: {}, status: 503, text: "" };
              }
              if (asked.lane === "firecrawl-balance")
                return script.balance.failure
                  ? speak("firecrawl", script.balance.failure, script.meter, now)
                  : { headers: {}, status: 200, text: credits };
              if (asked.lane === "usage" || asked.lane === "unknown")
                return { headers: {}, status: 404, text: "" };
              return speak(asked.lane, script.replies[asked.lane], script.meter, now);
            })();
            if (answer instanceof HttpError) return yield* answer;
            return answer;
          }),
        ),
    }),
  );
}

/**
 * Runs a driver's work and records a crash as something a caller saw, so a law
 * can judge it. Only documented failures may reach a caller.
 */
export async function witness(
  observe: (checkpoint: string, value: unknown) => void,
  work: () => Promise<unknown>,
): Promise<void> {
  try {
    await work();
  } catch (error) {
    observe("crash", error instanceof Error ? error.name : typeof error);
  }
}
/** The crash a trace holds, if any. */
export const crashed = (trace: readonly Observation[]) =>
  trace.find((o) => o.checkpoint === "crash");
