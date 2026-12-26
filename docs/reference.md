# Reference

The lookup tables for `web-search`. The [README](../README.md) has the
commands, the exit codes and the providers.

## Output

A search prints one JSON object.

| Field | Meaning |
| --- | --- |
| `provider` | The provider that answered. If every valid answer was empty, the first one that answered. |
| `results[]` | `title`, `url`, `snippet` and `published`. `published` is `null` when the provider gives no date. A snippet is one line of at most 1,000 characters. |
| `skipped[]` | `provider`, `mode`, `reason`, `message` and `retryAt` for each provider passed over. `mode` is `keyed`, `anonymous` or `null`. `retryAt` is an ISO 8601 time, or `null` when there is no cooldown. |

API keys are removed from every field before printing.

## Reasons and cooldowns

A provider that fails is left alone for a while, so the next search does not
wait for the same failure. That pause is a cooldown, and `web-search` saves it
between runs. A provider in a cooldown is passed over without a request. If no
provider returns results, the providers that were passed over for a rate-limit
or outage cooldown are tried once, in order, until one returns results. A provider that is out of
credit or has a bad key is not asked again until its cooldown ends.

| `reason` | Cause | Cooldown |
| --- | --- | --- |
| `quota` | Out of credit: HTTP 402, or a quota reply from Brave, TinyFish or the Firecrawl balance check | Until the allowance resets, at most 24 hours. 1 hour if the reset time is unknown. |
| `auth` | HTTP 401 or 403 | 10 minutes |
| `rate_limited` | HTTP 429 | The time in `Retry-After`, at most 1 hour. 60 seconds without one. |
| `unavailable` | HTTP 5xx, a network error or a timeout | 60 seconds |
| `invalid_response` | A reply that cannot be decoded | None |
| `bad_request` | Any other HTTP 4xx | None |
| `empty` | A valid reply with no results | None |
| `unsupported` | Anonymous Parallel with `-f` | None |
| `not_configured` | No API key for a provider that needs one | None |

A request times out after 10 seconds, or 15 seconds for a Firecrawl search.
With and without a key, Keenable and Parallel keep separate cooldowns, so a key
that you add to either one is used at once. A key that replaces a refused key
waits for the cooldown of the old key to end.

## State file

Cooldowns and the last Brave usage figures are saved in
`${XDG_STATE_HOME:-~/.local/state}/web-search/state.json`, readable only by
you. The file holds no queries and no keys. A search still runs when the file
is missing, damaged or cannot be written.
