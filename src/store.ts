import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Context, Effect, Layer, Schema } from "effect";
import { dayMs } from "./provider.js";
import { ProviderName } from "./types.js";

const Cooldown = Schema.Struct({
  mode: Schema.NullOr(Schema.Literals(["keyed", "anonymous"])),
  provider: ProviderName,
  reason: Schema.Literals(["auth", "quota", "rate_limited", "unavailable"]),
  until: Schema.Finite,
});
const Brave = Schema.Struct({
  asOf: Schema.Finite,
  limit: Schema.NullOr(Schema.Finite),
  remaining: Schema.NullOr(Schema.Finite),
  reset: Schema.NullOr(Schema.Finite),
});
const State = Schema.Struct({
  brave: Schema.optional(Brave),
  cooldowns: Schema.Array(Cooldown),
});
export type State = typeof State.Type;
export type Cooldown = typeof Cooldown.Type;
/**
 * The cooldowns that hold at this moment. None lasts longer than a day, so one
 * that ends later was saved before the clock was set back, and is ignored.
 */
export function active(cooldowns: readonly Cooldown[], now: number): Cooldown[] {
  return cooldowns.filter((c) => c.until > now && c.until <= now + dayMs);
}
export class CooldownStore extends Context.Service<
  CooldownStore,
  {
    readonly load: Effect.Effect<State>;
    readonly save: (state: State) => Effect.Effect<void>;
  }
>()("web-search/CooldownStore") {}
export const memoryStore = (
  initial: State = { cooldowns: [] },
): Layer.Layer<CooldownStore> =>
  Layer.sync(CooldownStore, () => {
    let state = initial;
    return CooldownStore.of({
      load: Effect.sync(() => state),
      save: (next) =>
        Effect.sync(() => {
          state = next;
        }),
    });
  });
export function fileStore(path: string): Layer.Layer<CooldownStore> {
  const dir = dirname(path);
  return Layer.succeed(
    CooldownStore,
    CooldownStore.of({
      load: Effect.tryPromise(() => readFile(path, "utf8")).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(State))),
        Effect.orElseSucceed((): State => ({ cooldowns: [] })),
      ),
      save: (state) =>
        Effect.tryPromise(async () => {
          await mkdir(dir, { mode: 0o700, recursive: true });
          await chmod(dir, 0o700);
          const temp = `${path}.${randomUUID()}`;
          try {
            await writeFile(temp, JSON.stringify(state), { flag: "wx", mode: 0o600 });
            await rename(temp, path);
          } finally {
            await unlink(temp).catch(() => undefined);
          }
        }).pipe(Effect.ignore),
    }),
  );
}
export const CooldownStoreLive = Layer.suspend(() =>
  fileStore(
    join(
      process.env.XDG_STATE_HOME || join(homedir(), ".local/state"),
      "web-search/state.json",
    ),
  ),
);
