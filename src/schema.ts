import { Effect, Schema } from "effect";
import { ProviderError } from "./errors.js";
import type { Provider } from "./types.js";

const text = Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed("")));
const nullableText = Schema.NullOr(Schema.String).pipe(
  Schema.withDecodingDefaultKey(Effect.succeed(null)),
);
const page = { title: text, url: Schema.String };
/** Brave leaves out `web` when it finds nothing. */
export const BraveResponse = Schema.Struct({
  web: Schema.Struct({
    results: Schema.Array(
      Schema.Struct({ ...page, age: nullableText, description: text }),
    ),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({ results: [] }))),
});
export const KeenableResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({ ...page, published_at: nullableText, snippet: text }),
  ),
});
export const TinyfishResponse = Schema.Struct({
  results: Schema.Array(Schema.Struct({ ...page, date: nullableText, snippet: text })),
});
export const ParallelResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      url: Schema.String,
      title: nullableText,
      publish_date: nullableText,
      excerpts: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
    }),
  ),
});
export const RpcResponse = Schema.Struct({
  error: Schema.optional(Schema.Unknown),
  result: Schema.optional(
    Schema.Struct({
      content: Schema.optional(Schema.Array(Schema.Struct({ text: Schema.String }))),
      isError: Schema.optional(Schema.Boolean),
    }),
  ),
});
export const ExaResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      url: Schema.String,
      title: nullableText,
      publishedDate: nullableText,
      highlights: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
});
export const FirecrawlResponse = Schema.Struct({
  success: Schema.Literal(true),
  data: Schema.Struct({
    web: Schema.Array(
      Schema.Struct({ ...page, description: text, snippet: text, date: nullableText }),
    ),
  }),
});
export const Credits = Schema.Struct({
  success: Schema.Literal(true),
  data: Schema.Struct({
    billingPeriodEnd: nullableText,
    planCredits: Schema.optional(Schema.Finite),
    remainingCredits: Schema.Finite,
  }),
});
const money = Schema.Struct({ amount: Schema.Finite });
export const Billing = Schema.Struct({
  account: Schema.Struct({ balance: Schema.Struct({ available: money }) }),
  prices: Schema.Array(Schema.Struct({ sku: Schema.String, unit_price: money })),
});
export const UsageTotals = Schema.Struct({ total_units: Schema.Finite });
const details = Schema.Struct({ reason: Schema.optional(Schema.String) });
const errorFields = {
  code: Schema.optional(Schema.String),
  details: Schema.optional(details),
};
export const errorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...errorFields,
      error: Schema.optional(Schema.Struct(errorFields)),
    }),
  ),
);
export function decode<TValue>(
  provider: Provider,
  schema: Schema.Codec<TValue, unknown>,
  body: string,
): Effect.Effect<TValue, ProviderError> {
  return Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body).pipe(
    Effect.mapError(() => new ProviderError({ provider, reason: "invalid_response" })),
  );
}
