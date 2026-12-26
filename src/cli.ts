#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { argv } from "node:process";
import { fileURLToPath } from "node:url";
import { Command, CommanderError, Option } from "commander";
import { Effect, Layer, Result } from "effect";
import { HttpClientLive } from "./http.js";
import { webSearch } from "./search.js";
import { SettingsLive } from "./settings.js";
import { CooldownStoreLive } from "./store.js";
import type { Freshness } from "./types.js";
import { FRESHNESS } from "./types.js";
import { table, usage } from "./usage.js";

const live = Layer.mergeAll(SettingsLive, HttpClientLive, CooldownStoreLive);
const exitHelp =
  "\nExit codes: 0 success (including empty results), 1 search unavailable, 2 usage error.";
interface Options {
  count: string;
  freshness?: Freshness;
  json?: boolean;
  query?: string;
}
export async function run(args: readonly string[]): Promise<number> {
  const showUsage = args[0] === "usage";
  const command = new Command()
    .exitOverride()
    .name(showUsage ? "web-search usage" : "web-search")
    .version(createRequire(import.meta.url)("../package.json").version)
    .addHelpText("after", exitHelp);
  if (showUsage)
    command.description("Show balances and cooldowns").option("--json", "Print JSON");
  else
    command
      .description(
        "Search the web and print JSON. Run web-search usage [--json] for balances.",
      )
      .argument("[words...]")
      .option("-q, --query <query>", "Search query")
      .option("-c, --count <n>", "Result count, capped at 20", "10")
      .addOption(
        new Option("-f, --freshness <window>", "Filter by recency").choices(FRESHNESS),
      );
  try {
    command.parse(showUsage ? args.slice(1) : args, { from: "user" });
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode === 0 ? 0 : 2;
    throw error;
  }
  const options = command.opts<Options>();
  if (showUsage) {
    const report = await Effect.runPromise(usage().pipe(Effect.provide(live)));
    process.stdout.write(
      `${options.json ? JSON.stringify(report) : table(report.providers)}\n`,
    );
    return 0;
  }
  const query = options.query ?? command.args.join(" ");
  if (
    !query.trim() ||
    (options.query !== undefined && command.args.length) ||
    !/^\d+$/.test(options.count) ||
    Number(options.count) < 1 ||
    !Number.isSafeInteger(Number(options.count))
  ) {
    process.stderr.write(
      "Provide one query using words or -q and a positive integer count.\n",
    );
    return 2;
  }
  const outcome = await Effect.runPromise(
    webSearch({
      query,
      count: Number(options.count),
      freshness: options.freshness,
    }).pipe(Effect.provide(live), Effect.result),
  );
  if (Result.isFailure(outcome)) {
    process.stderr.write(`${outcome.failure.message}\n`);
    return outcome.failure._tag === "MissingQuery" ? 2 : 1;
  }
  process.stdout.write(`${JSON.stringify(outcome.success, null, 2)}\n`);
  return 0;
}
function isMain(): boolean {
  try {
    return !!argv[1] && realpathSync(argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (isMain())
  run(argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch(() => {
      process.stderr.write("Search unavailable\n");
      process.exitCode = 1;
    });
