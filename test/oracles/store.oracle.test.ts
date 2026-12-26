/**
 * # The state file
 *
 * Pauses live in one small file that every run of the CLI reads and rewrites.
 * People delete it, disks fill up, two runs write at once, and an old version
 * may have left something else there. None of that may break a search, and no
 * run may ever read half of what another wrote.
 *
 * A history is a list of things that happen to the file. After each one the
 * driver loads it with the real store. The model says which state the load must
 * return: the last one written, or an empty one. After two writes at once, either
 * may land last, and which one does is chance, so the driver records only
 * whether the loaded state is one of the two.
 */
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import { Effect } from "effect";
import fc from "fast-check";
import type { State } from "../../src/store.js";
import { CooldownStore, fileStore } from "../../src/store.js";
import { crashed, services, witness } from "./world.js";

const damages = [
  "cut short",
  "not JSON",
  "blank",
  "null",
  "no list",
  "unknown service",
  "time as text",
] as const;
type Damage = (typeof damages)[number];
type Happening =
  | { readonly does: "save"; readonly state: State }
  | { readonly does: "save both"; readonly state: State; readonly other: State }
  | { readonly does: "edit"; readonly state: State }
  | { readonly does: "damage"; readonly state: State; readonly how: Damage }
  | { readonly does: "delete" }
  /** A folder sits where the file should be, so nothing can be written. */
  | { readonly does: "block"; readonly state: State };

const time = fc.integer({ min: 0, max: 4_102_444_800_000 });
const amount = fc.option(fc.integer({ min: 0, max: 100_000 }));
const cooldown = fc.record({
  mode: fc.constantFrom("keyed" as const, "anonymous" as const, null),
  provider: fc.constantFrom(...services),
  reason: fc.constantFrom("auth", "quota", "rate_limited", "unavailable"),
  until: time,
});
const state: fc.Arbitrary<State> = fc.record(
  {
    brave: fc.record({
      asOf: time,
      limit: amount,
      remaining: amount,
      reset: fc.option(time),
    }),
    cooldowns: fc.array(cooldown, { maxLength: 4 }),
  },
  { requiredKeys: ["cooldowns"] },
);
const does = <const T extends string>(name: T) => fc.constant(name);
const happening: fc.Arbitrary<Happening> = fc.oneof(
  fc.record({ does: does("save"), state }),
  fc.record({ does: does("save both"), state, other: state }),
  fc.record({ does: does("edit"), state }),
  fc.record({ does: does("damage"), state, how: fc.constantFrom(...damages) }),
  fc.record({ does: does("delete") }),
  fc.record({ does: does("block"), state }),
);

const nothing: State = { cooldowns: [] };
const example: State = {
  cooldowns: [
    { mode: null, provider: "exa", reason: "quota", until: 1_798_243_200_000 },
  ],
};
/** As long as a generated state gets. */
const busy: State = {
  cooldowns: Array.from({ length: 4 }, () => example.cooldowns).flat(),
};
function damaged(value: State, how: Damage): string {
  const whole = JSON.stringify(value);
  const [first] = example.cooldowns;
  switch (how) {
    case "cut short":
      return whole.slice(0, -1);
    case "not JSON":
      return "<<<<<<< HEAD";
    case "blank":
      return "";
    case "null":
      return "null";
    case "no list":
      return JSON.stringify({ ...value, cooldowns: undefined });
    case "unknown service":
      return JSON.stringify({ cooldowns: [{ ...first, provider: "serper" }] });
    case "time as text":
      return JSON.stringify({ cooldowns: [{ ...first, until: "tomorrow" }] });
  }
}

interface Seen {
  readonly loaded: State | "one of the two";
  /** Whether anybody reading during a write saw something never written. */
  readonly torn: boolean;
  readonly files: readonly string[];
  readonly modes: readonly number[] | null;
}

oracleProperty({
  id: "web-search/state-file",
  owns: ["src/store.ts#fileStore"],
  law: {
    statement:
      "Whatever happens to the state file, loading returns the last whole state written or an empty one, saving never fails a search, and only the owner can read what is saved.",
    authority:
      "README.md, 'CLI': 'Searches continue if state is missing, corrupt or unwritable.'",
    limits:
      "Two writes at once run in one process. When two runs overlap, the later write wins and the earlier run's new pauses are lost, which the design accepts. A power cut during a write is not covered.",
  },
  histories: {
    arbitrary: fc.array(happening, { minLength: 1, maxLength: 5 }),
    runs: 60,
    fixedSeeds: [20261226, 7],
    states: ["saved", "saved twice at once", "blocked", ...damages],
    constructed: [
      {
        name: "a plain save",
        enters: ["saved"],
        build: () => [{ does: "save", state: example }],
      },
      {
        name: "two saves at once",
        enters: ["saved twice at once"],
        build: () => [{ does: "save both", state: example, other: nothing }],
      },
      {
        name: "two saves at once over an older state",
        enters: ["saved twice at once"],
        build: () => [
          { does: "save", state: example },
          { does: "save both", state: busy, other: example },
        ],
      },
      {
        name: "a folder in the way",
        enters: ["blocked"],
        build: () => [
          { does: "save", state: example },
          { does: "block", state: example },
        ],
      },
      ...damages.map((how) => ({
        name: `damaged: ${how}`,
        enters: [how],
        build: (): Happening[] => [
          { does: "damage", state: example, how },
          { does: "save", state: example },
        ],
      })),
    ],
  },
  model: (history) =>
    history.map((event): Seen["loaded"] => {
      switch (event.does) {
        case "save":
        case "edit":
          return event.state;
        case "save both":
          return "one of the two";
        default:
          return nothing;
      }
    }),
  reached: (history) =>
    history.flatMap((event) =>
      event.does === "damage"
        ? [event.how]
        : event.does === "save"
          ? ["saved"]
          : event.does === "save both"
            ? ["saved twice at once"]
            : event.does === "block"
              ? ["blocked"]
              : [],
    ),
  async driver(history, observe) {
    const root = await mkdtemp(join(tmpdir(), "web-search-oracle-"));
    const folder = join(root, "nested", "web-search");
    const path = join(folder, "state.json");
    const run = <T>(work: Effect.Effect<T, never, CooldownStore>) =>
      Effect.runPromise(work.pipe(Effect.provide(fileStore(path))));
    const save = (value: State) =>
      run(Effect.flatMap(CooldownStore, (store) => store.save(value)));
    try {
      await witness(observe, async () => {
        const load = async (): Promise<unknown> =>
          JSON.parse(
            JSON.stringify(
              await run(Effect.flatMap(CooldownStore, (store) => store.load)),
            ),
          );
        const among = (value: unknown, states: readonly unknown[]) =>
          states.some((one) =>
            isDeepStrictEqual(value, JSON.parse(JSON.stringify(one))),
          );
        // Somebody else's folders are open to all, whatever the umask here.
        const open = async () => {
          if ((await mkdir(folder, { recursive: true })) === undefined) return;
          for (const one of [dirname(folder), folder]) await chmod(one, 0o755);
        };
        let before: unknown = nothing;
        for (const [index, event] of history.entries()) {
          let torn = false;
          const clear = () => rm(path, { force: true, recursive: true });
          const place = async (text: string) => {
            await open();
            await clear();
            await writeFile(path, text);
          };
          // A blocked file stays blocked until something clears it away.
          const blocked = await stat(path).then(
            (s) => s.isDirectory(),
            () => false,
          );
          if (blocked) await clear();
          switch (event.does) {
            case "save":
              await save(event.state);
              break;
            case "save both":
              {
                // Another run keeps reading until both writes are done.
                let writing = true;
                const reader = (async () => {
                  while (writing)
                    if (!among(await load(), [before, event.state, event.other]))
                      torn = true;
                })();
                await Promise.all([save(event.state), save(event.other)]);
                writing = false;
                await reader;
              }
              break;
            case "edit":
              await place(JSON.stringify(event.state));
              break;
            case "damage":
              await place(damaged(event.state, event.how));
              break;
            case "delete":
              await clear();
              break;
            case "block":
              await clear();
              await open();
              await mkdir(path);
              await save(event.state);
              break;
          }
          const loaded = await load();
          before = loaded;
          const either =
            event.does === "save both" && among(loaded, [event.state, event.other]);
          const wrote = event.does === "save" || event.does === "save both";
          observe(`event ${index + 1}`, {
            loaded: either ? "one of the two" : (loaded as State),
            torn,
            files: await readdir(folder).catch(() => []),
            modes: wrote
              ? await Promise.all(
                  [dirname(folder), folder, path].map(
                    async (one) => (await stat(one)).mode & 0o777,
                  ),
                )
              : null,
          } satisfies Seen);
        }
      });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
  check(history, trace, expected) {
    // A folder the program makes is private from the start, parents included.
    // One that was there before is made private, but its parents are left alone.
    const first = history.find((event) => event.does !== "delete")?.does;
    const parent = first === "save" || first === "save both" ? 0o700 : 0o755;
    if (crashed(trace))
      return violation("crash", "the program crashed", "never crashes");
    for (const [index, owed] of expected.entries()) {
      const checkpoint = `event ${index + 1}`;
      const seen = trace[index]?.value as Seen | undefined;
      if (!seen) return violation(checkpoint, "never got this far", "never fails");
      const verdict =
        differs(checkpoint, "loads a whole state", seen.loaded, owed) ??
        differs(checkpoint, "loads a whole state", seen.torn, false) ??
        differs(
          checkpoint,
          "leaves nothing behind",
          seen.files.filter((name) => name !== "state.json"),
          [],
        ) ??
        (seen.modes
          ? differs(checkpoint, "only the owner can read it", seen.modes, [
              parent,
              0o700,
              0o600,
            ])
          : undefined);
      if (verdict) return verdict;
    }
    return pass;
  },
  calibrations: [
    {
      name: "a damaged file is believed",
      law: "loads a whole state",
      history: { constructed: "damaged: cut short" },
      corrupt: (trace) =>
        trace.map((o, i) =>
          i ? o : { ...o, value: { ...(o.value as Seen), loaded: example } },
        ),
    },
  ],
});
