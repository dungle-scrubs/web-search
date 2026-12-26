import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { CooldownStore, fileStore } from "../src/store.js";
import { all, denied, empty, fixture, ok, response } from "./helpers.js";

it("skips existing outages once then retries, clearing success", async () => {
  const f = fixture(
    [denied, ok],
    {},
    {
      cooldowns: [
        {
          provider: "keenable",
          mode: "anonymous",
          reason: "unavailable",
          until: Date.now() + 30000,
        },
      ],
    },
  );
  const { result, state } = await Effect.runPromise(
    f.inspect.pipe(Effect.provide(f.layer)),
  );
  expect(f.requests.map((r) => new URL(r.url).hostname)).toEqual([
    "mcp.parallel.ai",
    "api.keenable.ai",
  ]);
  expect(result).toMatchObject({ success: { provider: "keenable" } });
  expect(state.cooldowns.map((c) => c.provider)).toEqual(["parallel"]);
});
it("never retries auth or quota and ignores expired entries", async () => {
  const f = fixture(
    [denied],
    {},
    {
      cooldowns: [
        {
          provider: "keenable",
          mode: "anonymous",
          reason: "quota",
          until: Date.now() + 10000,
        },
        { provider: "parallel", mode: "anonymous", reason: "auth", until: 1 },
      ],
    },
  );
  const { state } = await Effect.runPromise(f.inspect.pipe(Effect.provide(f.layer)));
  expect(f.requests).toHaveLength(1);
  expect(state.cooldowns[1]?.until).toBeGreaterThan(Date.now() + 590000);
});
it("separates keys and caps monthly and rate cooldowns", async () => {
  const start = Date.now();
  const f = fixture(
    [
      response({}, 429, { "retry-after": "999999" }),
      empty,
      empty,
      denied,
      response({ error: { code: "QUOTA_LIMITED" } }, 429, {
        "x-ratelimit-limit": "1, 2000",
        "x-ratelimit-remaining": "0, 0",
        "x-ratelimit-reset": "1, 999999",
      }),
      response({ error: { details: { reason: "free_allowance_exhausted" } } }, 429),
    ],
    all,
    {
      cooldowns: [
        {
          provider: "keenable",
          mode: "anonymous",
          reason: "auth",
          until: start + 5000,
        },
      ],
    },
  );
  const { state } = await Effect.runPromise(f.inspect.pipe(Effect.provide(f.layer)));
  expect(state.brave).toMatchObject({ limit: 2000, remaining: 0 });
  expect(state.brave?.reset).toBeGreaterThan(start + 86400000);
  const spans = state.cooldowns.map((c) => Math.round((c.until - start) / 1000));
  expect(spans.slice(0, 4)).toEqual([5, 3600, 3600, 86400]);
  expect(state.cooldowns.at(-1)?.until).toBe(
    (Math.floor(start / 86400000) + 1) * 86400000,
  );
});
it("uses Retry-After seconds or a minute by default", async () => {
  const start = Date.now();
  const f = fixture([response({}, 429, { "retry-after": "15" }), response({}, 429)]);
  const { state } = await Effect.runPromise(f.inspect.pipe(Effect.provide(f.layer)));
  expect(state.cooldowns.map((c) => Math.round((c.until - start) / 1000))).toEqual([
    15, 60,
  ]);
});
it("survives missing, corrupt and unwritable state and writes atomically", async () => {
  const root = await mkdtemp(join(tmpdir(), "web-search-"));
  const dir = join(root, "web-search");
  const path = join(dir, "state.json");
  const layer = fileStore(path);
  const state = { cooldowns: [] };
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* CooldownStore;
      expect(yield* store.load).toEqual(state);
      yield* Effect.all([store.save(state), store.save(state)], { concurrency: 2 });
    }).pipe(Effect.provide(layer)),
  );
  expect((await stat(dir)).mode & 0o777).toBe(0o700);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual(state);
  for (const corrupt of ["{", '{"cooldowns":[1]}']) {
    await writeFile(path, corrupt);
    expect(
      await Effect.runPromise(
        Effect.gen(function* () {
          return yield* (yield* CooldownStore).load;
        }).pipe(Effect.provide(layer)),
      ),
    ).toEqual(state);
  }
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* CooldownStore).save(state);
    }).pipe(Effect.provide(fileStore(join(path, "child")))),
  );
});
