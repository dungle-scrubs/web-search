import { Context, Effect, Layer } from "effect";
import { HttpError } from "./errors.js";
export interface HttpRequest {
  readonly body?: string;
  readonly headers: Record<string, string>;
  readonly method?: "GET" | "POST";
  readonly timeoutMs?: number;
  readonly url: string;
}
export interface HttpResponse {
  readonly headers: Record<string, string>;
  readonly status: number;
  readonly text: string;
}
export class HttpClient extends Context.Service<
  HttpClient,
  { readonly request: (request: HttpRequest) => Effect.Effect<HttpResponse, HttpError> }
>()("web-search/HttpClient") {}
export const HttpClientLive = Layer.succeed(
  HttpClient,
  HttpClient.of({
    request: ({ timeoutMs = 10000, url, ...init }) =>
      Effect.tryPromise({
        try: async (signal) => {
          const response = await fetch(url, {
            ...init,
            redirect: "manual",
            signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
          });
          return {
            headers: Object.fromEntries(response.headers),
            status: response.status,
            text: await response.text(),
          };
        },
        catch: () => new HttpError(),
      }),
  }),
);
