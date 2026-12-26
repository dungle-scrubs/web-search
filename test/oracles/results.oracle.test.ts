/**
 * # What the caller gets from an answer
 *
 * Every service has its own format. Whichever one answers, the caller gets the
 * same thing: the pages in the service's order, with no API key anywhere, and
 * snippets short enough to read and never cut through a character. A blank
 * query is turned down before any service hears of it.
 *
 * A page's text is a list of pieces: words, gaps, emoji and keys that a page
 * happens to repeat. The model writes the expected text straight from the
 * pieces, so it never has to search a string for keys, which is the part the
 * program has to get right.
 */
import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import { Effect, Layer } from "effect";
import fc from "fast-check";
import { HttpClient } from "../../src/http.js";
import { webSearch } from "../../src/search.js";
import { settingsLayer } from "../../src/settings.js";
import { memoryStore } from "../../src/store.js";
import type { Source } from "../../src/types.js";
import type { Asked, Framing, Lane } from "./world.js";
import {
  crashed,
  encode,
  framings,
  lanes,
  services,
  understand,
  witness,
} from "./world.js";

/** Two keys may start alike, as keys from one account often do. */
const secrets = ["sk-live-0001", "sk-live-0001-long-tail", "tf-other-key"] as const;
type Piece =
  | { readonly kind: "word"; readonly text: string; readonly times: number }
  | { readonly kind: "gap"; readonly text: string }
  | { readonly kind: "secret"; readonly which: number };
interface Page {
  readonly title: readonly Piece[];
  readonly snippet: readonly Piece[];
  readonly path: readonly Piece[];
  readonly published: readonly Piece[] | null;
}
interface History {
  readonly lane: Lane;
  readonly framing: Framing;
  readonly count: number;
  readonly query: string;
  /** Which key each service is set up with. */
  readonly assigned: readonly number[];
  /** Spaces a person pasted along with their keys. */
  readonly padded: boolean;
  readonly pages: readonly Page[];
}

const piece: fc.Arbitrary<Piece> = fc.oneof(
  fc.record({
    kind: fc.constant("word" as const),
    text: fc.constantFrom("a", "node", "😀", "é", "日本"),
    times: fc.oneof(
      fc.integer({ min: 1, max: 3 }),
      fc.integer({ min: 240, max: 260 }),
      fc.integer({ min: 995, max: 1005 }),
    ),
  }),
  fc.record({
    kind: fc.constant("gap" as const),
    text: fc.constantFrom(" ", "  ", "\n", "\t \r\n", " "),
  }),
  fc.record({
    kind: fc.constant("secret" as const),
    which: fc.integer({ min: 0, max: secrets.length - 1 }),
  }),
);
const text = fc.array(piece, { maxLength: 6 });
const pageOf = fc.record({
  title: text,
  snippet: text,
  path: text,
  published: fc.option(text),
});
const histories: fc.Arbitrary<History> = fc.record({
  lane: fc.constantFrom(...lanes),
  framing: fc.constantFrom(...framings),
  count: fc.oneof(fc.integer({ min: -2, max: 25 }), fc.constantFrom(0.5, 2.5)),
  query: fc.string({ unit: "grapheme", maxLength: 20 }),
  assigned: fc.array(fc.integer({ min: 0, max: secrets.length - 1 }), {
    minLength: services.length,
    maxLength: services.length,
  }),
  padded: fc.boolean(),
  pages: fc.array(pageOf, { minLength: 1, maxLength: 24 }),
});

const written = (pieces: readonly Piece[]) =>
  pieces
    .map((p) =>
      p.kind === "secret"
        ? secrets[p.which]
        : p.kind === "word"
          ? p.text.repeat(p.times)
          : p.text,
    )
    .join("");

/** The service that answers holds a key only on its keyed lane. Every other
 * service is resting, so exactly one request is sent. */
function set(history: History): Partial<Record<(typeof services)[number], string>> {
  return Object.fromEntries(
    services.flatMap((service, i) =>
      `${service}-open` === history.lane
        ? []
        : [[service, secrets[history.assigned[i] ?? 0]]],
    ),
  );
}

/** The model: what each list of pieces should look like to the caller. */
function shown(pieces: readonly Piece[], history: History): string {
  const known = new Set(Object.values(set(history)));
  return pieces
    .map((p) => {
      if (p.kind !== "secret") return written([p]);
      const secret = secrets[p.which] ?? "";
      if (known.has(secret)) return "[redacted]";
      // Not one of ours, but it may start with one that is.
      const start = [...known].find((k) => k && secret.startsWith(k));
      return start ? `[redacted]${secret.slice(start.length)}` : secret;
    })
    .join("");
}
/** Runs of blanks become one space, then whole characters up to 1,000 units. */
function brief(value: string): string {
  let line = "";
  for (const char of value.split(/\s+/).filter(Boolean).join(" ")) {
    if (line.length + char.length > 1000) break;
    line += char;
  }
  return line;
}

interface Seen {
  readonly provider: string | null;
  readonly results: readonly Source[];
  readonly asked: readonly Asked["lane"][];
  readonly queries: readonly (string | null)[];
}

oracleProperty({
  id: "web-search/results",
  owns: [
    "src/search.ts#webSearch",
    "src/provider.ts#normalize",
    "src/provider.ts#post",
    "src/count.ts",
    "src/providers/keenable.ts#keenable",
    "src/providers/parallel.ts",
    "src/providers/exa.ts",
    "src/providers/firecrawl.ts",
    "src/providers/brave.ts#brave",
    "src/providers/tinyfish.ts#tinyfish",
  ],
  law: {
    statement:
      "A blank query is turned down without a request. Otherwise, for every service and every answer, the caller gets that service's pages in order, no more than asked for and never more than 20, with every configured key replaced, and snippets on one line of at most 1,000 characters that end on a whole character.",
    authority:
      "README.md, 'CLI' (count and output); test/search.test.ts, which keeps API keys out of output.",
    limits:
      "A character is a Unicode code point, so an emoji built from several may be cut between them. A key in another form, such as URL-encoded, is not recognized. Two configured keys that overlap other than by one starting with the other are not covered, nor is a key that contains the text [redacted].",
  },
  histories: {
    arbitrary: histories,
    runs: 400,
    fixedSeeds: [20261226, 7],
    states: [
      ...lanes,
      ...framings.map((f) => `framing ${f}`),
      "cut inside an emoji",
      "one key starts another",
      "count out of range",
      "count is not whole",
      "blank query",
    ],
    constructed: [
      ...lanes.map((lane) => ({
        name: `answered by ${lane}`,
        enters: [lane],
        build: (base: History): History => ({ ...base, query: "q", lane }),
      })),
      ...framings.map((framing) => ({
        name: `open Parallel framed as ${framing}`,
        enters: [`framing ${framing}`],
        build: (base: History): History => ({
          ...base,
          query: "q",
          lane: "parallel-open",
          framing,
        }),
      })),
      {
        name: "an emoji across the limit",
        enters: ["cut inside an emoji"],
        build: (base: History): History => ({
          ...base,
          query: "q",
          count: 1,
          pages: [
            {
              title: [],
              path: [],
              published: null,
              snippet: [
                { kind: "word", text: "a", times: 999 },
                { kind: "word", text: "😀", times: 1 },
              ],
            },
          ],
        }),
      },
      {
        name: "a page repeats the longer of two keys that start alike",
        enters: ["one key starts another"],
        build: (base: History): History => ({
          ...base,
          query: "q",
          count: 1,
          assigned: [0, 1, 0, 1, 0, 1],
          pages: [
            {
              title: [{ kind: "secret", which: 1 }],
              path: [],
              published: null,
              snippet: [],
            },
          ],
        }),
      },
      {
        name: "zero results asked for",
        enters: ["count out of range"],
        build: (base: History): History => ({ ...base, query: "q", count: 0 }),
      },
      {
        name: "half a result asked for",
        enters: ["count is not whole"],
        build: (base: History): History => ({ ...base, query: "q", count: 2.5 }),
      },
      {
        name: "nothing asked",
        enters: ["blank query"],
        build: (base: History): History => ({ ...base, query: " " }),
      },
    ],
  },
  model: (history) => {
    // Half a result makes no sense, so such a count means the usual ten.
    const wanted = history.count % 1 === 0 ? history.count : 10;
    const blank = /^\s*$/.test(history.query);
    return {
      provider: blank ? null : history.lane.replace("-open", ""),
      asked: blank
        ? []
        : history.lane === "firecrawl"
          ? ["firecrawl-balance", "firecrawl"]
          : [history.lane],
      queries: blank ? [] : [history.query.replace(/^\s+|\s+$/g, "")],
      results: blank
        ? []
        : history.pages.slice(0, Math.min(20, Math.max(1, wanted))).map((page) => ({
            published: page.published && shown(page.published, history),
            snippet: brief(shown(page.snippet, history)),
            title: shown(page.title, history),
            url: `https://example.com/${shown(page.path, history)}`,
          })),
    };
  },
  reached: (history) => {
    const known = Object.values(set(history));
    if (/^\s*$/.test(history.query)) return ["blank query"];
    return [
      ...(history.count % 1 ? ["count is not whole"] : []),
      history.lane,
      ...(history.lane === "parallel-open" ? [`framing ${history.framing}`] : []),
      ...(history.count < 1 || history.count > 20 ? ["count out of range"] : []),
      ...(history.pages.some((p) => {
        const line = shown(p.snippet, history).replace(/\s+/g, " ").trim();
        return /[\ud800-\udbff]$/.test(line.slice(0, 1000));
      })
        ? ["cut inside an emoji"]
        : []),
      ...(known.includes(secrets[0]) &&
      known.includes(secrets[1]) &&
      history.pages.some((p) =>
        [...p.title, ...p.snippet].some((t) => t.kind === "secret" && t.which === 1),
      )
        ? ["one key starts another"]
        : []),
    ];
  },
  async driver(history, observe) {
    const asked: Asked[] = [];
    const pages = history.pages.map(
      (page): Source => ({
        published: page.published && written(page.published),
        snippet: written(page.snippet),
        title: written(page.title),
        url: `https://example.com/${written(page.path)}`,
      }),
    );
    const now = Date.now();
    const until = now + 3_600_000;
    const answering = history.lane.replace("-open", "");
    const layer = Layer.mergeAll(
      settingsLayer(
        Object.fromEntries(
          services.map((service) => {
            const key = set(history)[service];
            // A variable that is missing, or set to blanks, is no key at all.
            if (!key) return [`${service}ApiKey`, history.padded ? "  " : undefined];
            return [`${service}ApiKey`, history.padded ? ` ${key}\n` : key];
          }),
        ),
      ),
      memoryStore({
        cooldowns: services
          .filter((service) => service !== answering)
          .flatMap((provider) =>
            (["keyed", "anonymous", null] as const).map((mode) => ({
              provider,
              mode,
              reason: "auth" as const,
              until,
            })),
          ),
      }),
      Layer.succeed(
        HttpClient,
        HttpClient.of({
          request: (request) =>
            Effect.sync(() => {
              const facts = understand(request, now);
              asked.push(facts);
              const body =
                facts.lane === "firecrawl-balance"
                  ? JSON.stringify({ success: true, data: { remainingCredits: 100 } })
                  : encode(history.lane, pages, history.framing);
              return { headers: {}, status: 200, text: body };
            }),
        }),
      ),
    );
    await witness(observe, async () => {
      const answer = await Effect.runPromise(
        webSearch({ query: history.query, count: history.count }).pipe(
          Effect.catchTag("MissingQuery", () =>
            Effect.succeed({ provider: null, results: [] }),
          ),
          Effect.provide(layer),
        ),
      );
      observe("answer", {
        provider: answer.provider,
        results: answer.results.map((r) => ({ ...r })),
        asked: asked.map((a) => a.lane),
        queries: asked.flatMap((a) =>
          a.lane === "firecrawl-balance" ? [] : [a.query],
        ),
      } satisfies Seen);
    });
  },
  check(_history, trace, expected) {
    if (crashed(trace))
      return violation("crash", "the program crashed", "never crashes");
    const seen = trace[0]?.value as Seen;
    return (
      differs("answer", "one service answers", seen.provider, expected.provider) ??
      differs("answer", "one service answers", seen.asked, expected.asked) ??
      differs(
        "answer",
        "the query arrives unchanged",
        seen.queries,
        expected.queries,
      ) ??
      differs(
        "answer",
        "pages arrive as sent, safe to show",
        seen.results,
        expected.results,
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a snippet cut through an emoji",
      law: "pages arrive as sent, safe to show",
      history: { constructed: "an emoji across the limit" },
      corrupt: ([first]) => {
        if (!first) return undefined;
        const seen = first.value as Seen;
        return [
          {
            ...first,
            value: {
              ...seen,
              results: seen.results.map((r) => ({
                ...r,
                snippet: `${r.snippet}\ud83d`,
              })),
            },
          },
        ];
      },
    },
  ],
});
