import { Effect, Layer } from "effect";
import { HttpError } from "../src/errors.js";
import type { HttpRequest, HttpResponse } from "../src/http.js";
import { HttpClient } from "../src/http.js";
import { webSearch } from "../src/search.js";
import type { SettingsShape } from "../src/settings.js";
import { settingsLayer } from "../src/settings.js";
import type { State } from "../src/store.js";
import { CooldownStore, memoryStore } from "../src/store.js";
import type { SearchArgs } from "../src/types.js";

export function response(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): HttpResponse {
  return {
    headers,
    status,
    text: typeof body === "string" ? body : JSON.stringify(body),
  };
}
export const page = { title: "Node", url: "https://nodejs.org" };
export const ok = response({ results: [page] });
export const empty = response({ results: [] });
export const denied = response({ error: { code: "INVALID_KEY" } }, 401);
export const token = "fixture-credential";
export const all = {
  braveApiKey: token,
  exaApiKey: token,
  firecrawlApiKey: token,
  keenableApiKey: token,
  parallelApiKey: token,
  tinyfishApiKey: token,
};
export function fixture(
  replies: (HttpResponse | HttpError)[],
  settings: SettingsShape = {},
  state: State = { cooldowns: [] },
) {
  const requests: HttpRequest[] = [];
  const layer = Layer.mergeAll(
    settingsLayer(settings),
    memoryStore(state),
    Layer.succeed(
      HttpClient,
      HttpClient.of({
        request: (req) =>
          Effect.suspend(() => {
            requests.push(req);
            const next = replies.shift();
            if (!next) return Effect.die(new Error("Unexpected request"));
            return next instanceof HttpError ? Effect.fail(next) : Effect.succeed(next);
          }),
      }),
    ),
  );
  const search = (args: Partial<SearchArgs> = {}) =>
    webSearch({ query: "node lts", ...args });
  return {
    requests,
    layer,
    search,
    inspect: Effect.gen(function* () {
      const result = yield* Effect.result(search());
      return { result, state: yield* (yield* CooldownStore).load };
    }),
  };
}
