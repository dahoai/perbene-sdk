# Changelog

Both packages, `perbene` on PyPI and `perbene` on npm, share one version number. Within a major version, results
and error codes only gain fields and values; nothing is removed or renamed.

## 0.3.0 (2026-12-10)

- **REST underneath.** Both packages now call the REST API at `https://api.perbene.ai/directory/v1` (test mode:
  `.../directory/v1/test`) instead of JSON-RPC to `/directory/mcp`. Methods, arguments, results and error codes
  are unchanged; errors now also carry the HTTP `status` the API answered. A `base_url` / `baseUrl` still set to
  `.../directory/mcp` is read as `.../directory/v1`.
- `call()` with a tool name that doesn't exist fails at once with `unknown_tool`, without a request.
- `rpc_error` is no longer raised (there is no JSON-RPC left to fail).

## 0.2.0 (2026-12-10)

- **Test mode.** `Perbene(test=True)` / `new Perbene({ test: true })` uses
  `https://api.perbene.ai/directory/mcp/test`: the same tools and results on made-up businesses, with fixed
  inputs that trigger each refusal and error. Nothing is stored, texted or charged.
- **Error codes.** `PerbeneError.code` says what went wrong (`business_not_found`, `rate_limited`,
  `maybe_done`...), and `retry_after` / `retryAfter` how long to wait. `kind` stays as it was.
- **Refusal reasons.** Every refusal has a `reason` (`time_taken`, `visit_limit`, `not_bookable`...) next to its
  words.
- **Safe retries.** Bookings, contacts and orders are sent with an idempotency key; send one again with
  `error.idempotency_key` / `error.idempotencyKey` and you get its first answer, never a second booking.
- **Typed results.** `perbene.types` (Python) and `index.d.ts` (TypeScript) describe every result.
- **Async Python.** `AsyncPerbene`, with no new dependency.
- **API keys.** Optional and free: 300 requests a minute and your app's own allowance for questions. `api_key=` / `apiKey`, or
  `PERBENE_API_KEY`.

## 0.1.1 (2026-12-09)

- Works for any address in the world; descriptions name no country.

## 0.1.0 (2026-12-09)

- First release: every directory tool as a method, `tools()` for OpenAI, Anthropic and MCP tool use, `call()`
  for a model's function calls.
