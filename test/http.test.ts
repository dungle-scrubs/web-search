import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { HttpClient, HttpClientLive } from "../src/http.js";
import { token } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const send = Effect.gen(function* () {
  const client = yield* HttpClient;
  return yield* client.request({ url: "https://example.org", headers: {} });
}).pipe(Effect.provide(HttpClientLive));
it("retains non-success bodies and normalizes headers", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response("limited", { headers: { "Retry-After": "5" }, status: 429 }),
    ),
  );
  expect(await Effect.runPromise(send)).toMatchObject({
    status: 429,
    headers: { "retry-after": "5" },
    text: "limited",
  });
});
it("uses a ten second timeout and suppresses transport details", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new DOMException(token, "TimeoutError")),
  );
  const error = await Effect.runPromise(Effect.flip(send));
  expect(timeout).toHaveBeenCalledWith(10000);
  expect(error.message).not.toContain(token);
});
