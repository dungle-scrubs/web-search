# web-search

Search the web from the command line or an Effect program. The first provider
with results wins. Each result includes a title, URL, snippet and publication
date when available.

```sh
pnpm add @dungle-scrubs/web-search
pnpm exec web-search node lts version
pnpm exec web-search -q "Node.js releases" -c 5 -f week
pnpm exec web-search usage
pnpm exec web-search usage --json
```

## Providers and privacy

Keenable and Parallel work without keys. **Keep secrets and confidential client
text out of queries.** Keenable, Parallel and TinyFish may store queries or use
them for training. A query can reach several providers during fallback.

The CLI reads keys from the process environment only. It ignores `.env` and
`.env.local` in the working directory, so changing projects cannot silently
select different accounts.

The table lists providers in search order. Follow each pricing link to check
its free allowance.

| Provider | Environment variable | Search behavior |
| --- | --- | --- |
| [Keenable](https://docs.keenable.ai/pricing) | `KEENABLE_API_KEY` (optional) | Keyless requests share an IP limit. A failed keyed request moves to Parallel. |
| [Parallel](https://parallel.ai/pricing) | `PARALLEL_API_KEY` (optional) | Keyed requests use fast mode. Missing keys, quota and authentication failures select anonymous search unless freshness is set. |
| [Exa](https://exa.ai/pricing) | `EXA_API_KEY` | Lite search with highlights |
| [Firecrawl](https://www.firecrawl.dev/pricing) | `FIRECRAWL_API_KEY` | Skipped below 100 credits or when the balance check fails |
| [Brave](https://brave.com/search/api/) | `BRAVE_API_KEY` | Reports monthly usage from search headers |
| [TinyFish](https://www.tinyfish.ai/pricing) | `TINYFISH_API_KEY` | Reports searches used today in UTC |

For zero spending, leave keys unset or use accounts that cannot incur charges.
The tool never purchases credits or calls a reload endpoint. Providers can
still charge for keyed searches under the account's billing settings. Keep
payment cards off Parallel accounts because spend limits only send alerts.

## CLI

Use positional words or `-q, --query` for a query. Use `-q` if the first word
is `usage`. Set `-c, --count` to a positive integer (default 10, maximum 20).
Keyed Parallel, Exa and Firecrawl request at most 10 results. The
`-f, --freshness` filter accepts `day`, `week`, `month` or `year`.

Search writes JSON to stdout. The `skipped` list explains each fallback with
the provider, mode, reason, message and retry time. If every valid answer is
empty, the first provider to answer supplies the empty result.

| Exit | Meaning |
| --- | --- |
| 0 | Success, including empty results, help and version |
| 1 | Search unavailable. No provider gave a valid answer. |
| 2 | Invalid arguments |

Errors go to stderr. The `usage` command prints a table or JSON with
`--json`. Unknown values appear as a dash or JSON `null`. It never runs a
search to refresh usage. Brave figures reflect the last recorded response.

The CLI saves cooldowns and Brave usage in
`${XDG_STATE_HOME:-~/.local/state}/web-search/state.json`. It stores neither
queries nor keys. Searches continue if state is missing, corrupt or unwritable.
If the first pass finds nothing, the tool retries providers skipped because
of a pre-existing rate limit or outage once. If that retry shows that the
Parallel key is refused, anonymous Parallel gets its one try too. Quota and authentication
cooldowns stay in effect.

## Library

```ts
import { Effect, Layer } from "effect";
import {
  HttpClientLive,
  memoryStore,
  settingsLayer,
  webSearch,
} from "@dungle-scrubs/web-search";

const services = Layer.mergeAll(HttpClientLive, settingsLayer({}), memoryStore());
const search = webSearch({ query: "Node.js LTS", count: 5 });
const response = await Effect.runPromise(search.pipe(Effect.provide(services)));
console.log(response.provider, response.results, response.skipped);
```

Use `SettingsLive` to read process credentials and `CooldownStoreLive` to
share the CLI's state. A shared `memoryStore()` layer retains cooldowns for
the lifetime of its Effect runtime. The `usage()` program uses the same
services. Handle `MissingQuery` and `AllProvidersFailed` with `Effect.result`.
The latter includes the full `skipped` list.

## Development

```sh
pnpm install
pnpm check
pnpm typecheck
pnpm build
pnpm test
```

Build before testing changes to the CLI. The process tests run the compiled
entry point through a symlink. Tests use simulated provider responses.

`test/oracles/` holds [TanStack Oracles](https://tanstack.com/oracles). Each
file states a rule, then checks it against the real code over many generated
searches with stand-in services, so no test calls a provider. After you change
code that an oracle owns, find the faults that no rule would notice:

```sh
pnpm exec oracle-gaps --package .
```
