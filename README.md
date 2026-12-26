# web-search

Your agent's web search keeps working when a provider runs out.

`web-search` asks six search providers in a fixed order and prints the first
results as JSON. When a provider is out of free credit, rate limited, down or
has a bad key, the next provider answers, and `skipped` in the output names
each provider that was passed over and why. Two of the six need no API key, so
the first search works before you sign up anywhere. It replaces a single
provider key that stops your agent on the day its credit ends.

```console
$ KEENABLE_API_KEY=not-a-real-key web-search -c 1 "typescript 6 release notes"
{
  "provider": "parallel",
  "results": [
    {
      ...
      "title": "TypeScript: Documentation - TypeScript 6.0",
      "url": "https://www.typescriptlang.org/docs/handbook/release-notes/typescript-6-0.html"
    }
  ],
  "skipped": [
    {
      "provider": "keenable",
      "mode": "keyed",
      "reason": "auth",
      "message": "auth",
      "retryAt": "2026-12-26T10:01:24.560Z"
    }
  ]
}
```

## Install

`web-search` needs Node.js 22.12 or later.

```sh
npm install -g @dungle-scrubs/web-search
web-search --version
```

No setup is needed for the first search. Keenable and Parallel answer without
an API key.

```sh
web-search current node lts version
```

## Usage

### Search without an API key

Give the query as plain words. When a provider answers, the command prints JSON on stdout and exits 0.

```console
$ web-search -c 2 current node lts version | jq -r '.provider, .results[].url'
keenable
https://nodejs.org/en/download/releases
https://endoflife.date/nodejs
```

### Limit results to recent pages

`-c` sets the number of results, up to 20. `-f` asks the provider for pages
from the last `day`, `week`, `month` or `year`. The provider applies the filter.

```console
$ web-search -c 3 -f week "node.js security release" \
    | jq -r '.results[] | "\(.published[:10])  \(.title[:60])"'
2026-12-23  Defending against a critical JSON.parse vulnerability in Nod
2026-12-19  Node.js 26.15.1 fixes critical security flaw
2026-12-19  Node.js December 2026 Security Releases
```

### Add the free allowances you already have

Each key adds one more provider to fall back on. Set the keys in the process
environment. The command does not read `.env` files, so a file in another
project cannot change which accounts you use.

```sh
export EXA_API_KEY=...
export FIRECRAWL_API_KEY=...
web-search usage
```

[Providers](#providers) lists every variable and the order the providers are
asked in.

### See what is left on each account

`web-search usage` asks the providers that report a balance and prints one row
for each provider. A value that a provider does not report shows as `-`, never
as 0. Add `--json` for a script.

```console
$ web-search usage
Provider   Configured  Source   Remaining  Limit  Unit      Resets  As of  Cooldown  Note
keenable   yes         unknown  -          -      USD       -       -      -         Keyless searches share an IP limit
parallel   yes         unknown  -          -      searches  -       -      -         Anonymous use has no published quota and no account to bill
exa        no          unknown  -          -      searches  -       -      -         No API key configured
firecrawl  no          unknown  -          -      credits   -       -      -         No API key configured
brave      no          unknown  -          -      searches  -       -      -         No API key configured
tinyfish   no          unknown  -          -      searches  -       -      -         No API key configured
```

### Give your agent one search command

Put the command and its exit codes in your agent's instructions. Exit code 1
tells the agent that no provider could answer, so the agent does not report an
outage as "no results".

```text
Search the web with `web-search "<query>"`. It prints JSON with `results`.
Exit 0 with an empty `results` list means nothing was found.
Exit 1 means search was unavailable. Do not treat it as "nothing found".
Never put secrets or confidential text in a query.
```

### Call it from an Effect program

The library exports the same search as an [Effect](https://effect.website)
program. `memoryStore()` keeps cooldowns for the life of the runtime, and
`CooldownStoreLive` shares the state file of the CLI.

```ts
import { Effect, Layer } from "effect";
import {
  HttpClientLive,
  memoryStore,
  settingsLayer,
  webSearch,
} from "@dungle-scrubs/web-search";

const services = Layer.mergeAll(HttpClientLive, settingsLayer({}), memoryStore());
const search = webSearch({ query: "Node.js LTS", count: 2 });
const response = await Effect.runPromise(search.pipe(Effect.provide(services)));
console.log(response.provider, response.results.length, response.skipped);
```

`webSearch` fails with `MissingQuery` or `AllProvidersFailed`. The second error
carries the full `skipped` list. `usage()` uses the same services, and
`SettingsLive` reads the keys from the process environment.

## Reference

### Synopsis

```text
web-search [words...] [-q <query>] [-c <n>] [-f day|week|month|year]
web-search usage [--json]
```

| Option | Meaning |
| --- | --- |
| `words...` | The query. Use `-q` instead if the first word is `usage`. |
| `-q, --query <query>` | The query as one argument. Cannot be combined with words. |
| `-c, --count <n>` | Number of results, from 1 to 20. Default 10. |
| `-f, --freshness <window>` | Ask the provider for pages from the last `day`, `week`, `month` or `year`. |
| `-V, --version` | Print the version. |
| `-h, --help` | Print help. |

### Exit codes

| Exit | Meaning |
| --- | --- |
| 0 | A provider answered. `results` can be empty. Also `usage`, help and version. |
| 1 | Search unavailable. No provider gave a valid answer. The reasons go to stderr. |
| 2 | Invalid arguments. |

### Providers

Providers are asked in this order. Follow each link for the size of the free
allowance.

| Provider | Environment variable | Notes |
| --- | --- | --- |
| [Keenable](https://docs.keenable.ai/pricing) | `KEENABLE_API_KEY` (optional) | Without a key, requests share a limit for your IP address. |
| [Parallel](https://parallel.ai/pricing) | `PARALLEL_API_KEY` (optional) | Without a key, or when the key is out of credit or refused, the anonymous service answers. The anonymous service cannot filter by `-f`. |
| [Exa](https://exa.ai/pricing) | `EXA_API_KEY` | At most 10 results. |
| [Firecrawl](https://www.firecrawl.dev/pricing) | `FIRECRAWL_API_KEY` | At most 10 results. Not searched below 100 credits or when the balance check fails. |
| [Brave](https://brave.com/search/api/) | `BRAVE_API_KEY` | `usage` shows the monthly figures from the last search. |
| [TinyFish](https://www.tinyfish.ai/pricing) | `TINYFISH_API_KEY` | `usage` shows the searches used today in UTC. |

Keyed Parallel also returns at most 10 results.

### Output, reasons and cooldowns

[docs/reference.md](docs/reference.md) describes every output field, every
`reason` with its cooldown, and the state file.

### Privacy and spending

- A query can reach several providers in one search. Keenable, Parallel and
  TinyFish may store queries or use them for training. Keep secrets and
  confidential text out of queries.
- `web-search` never buys credit and never calls a top-up or reload endpoint.
- A provider can still charge a keyed search to an account that has billing
  turned on. To spend nothing, leave keys unset or use accounts without a
  payment card. Parallel spend limits only send alerts, so keep a card off a
  Parallel account.
- `usage` never runs a search to refresh a figure.

## Contributing

```sh
pnpm install
pnpm check
pnpm typecheck
pnpm build
pnpm test
```

Build before you test a change to the CLI: the process tests run the compiled
entry point through a symlink. No test calls a provider.

`test/oracles/` holds [TanStack Oracles](https://tanstack.com/oracles). Each
file states a rule, then checks the rule against the real code over many
generated searches with stand-in providers. After you change code that an
oracle owns, list the planted faults that no rule notices:

```sh
pnpm exec oracle-gaps --package .
```

[CONTRIBUTING.md](https://github.com/dungle-scrubs/web-search/blob/main/CONTRIBUTING.md) has the conventions, and
[SECURITY.md](https://github.com/dungle-scrubs/web-search/blob/main/SECURITY.md) says how to report a vulnerability.

## Status

- Exa and Parallel do not report a balance through their search keys, so
  `usage` shows `-` for both.
- Anonymous Parallel cannot filter by date. With `-f` and no keys, only
  Keenable can answer.
- The tests use stand-in providers. A provider that changes its API shows up as
  `invalid_response` or `bad_request` in `skipped`.

## License

MIT
