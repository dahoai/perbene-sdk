# Perbene SDK

Book local businesses from your own app or agent: find who serves an address, see each business's real free
times from its live calendar, book a time for a person, ask a business a question, or order from its catalog.

| | Install | Docs |
|---|---|---|
| Python 3.10+ | `pip install perbene` | [python/README.md](python/README.md) |
| Node 20+ / TypeScript | `npm install perbene` | [js/README.md](js/README.md) |
| n8n | Community node `n8n-nodes-perbene` | [n8n/README.md](n8n/README.md) |

```python
from perbene import Perbene

pb = Perbene(test=True)                      # made-up businesses while you build; Perbene() when you go live
found = pb.find_businesses("Toronto")
times = pb.business_times("sandbox-hair-studio", "sandbox-cut")
held = pb.book_business("sandbox-hair-studio", "sandbox-cut", times["times"][0],
                        name="Ana Silva", phone="+14165550100")
print(held["next"])
```

No account needed, and neither package has dependencies. Both call one public endpoint,
`https://api.perbene.ai/directory/mcp`, which is also an MCP server if your agent speaks MCP.

## Test mode

`Perbene(test=True)` in Python and `new Perbene({ test: true })` in Node talk to `https://api.perbene.ai/directory/mcp/test`: the same tools, arguments, results and
errors, on three made-up businesses. Nothing is stored, texted or charged, so you can run the whole flow in your
tests.

| Input | What you get |
|---|---|
| `sandbox-hair-studio` | Bookable. Service `sandbox-cut` is held by a text, `sandbox-color` by a deposit. Answers questions. |
| `sandbox-bakery` | Sells `Sourdough loaf` ($8.00) and `Croissant` ($3.50), 13% tax, $5.00 to ship. |
| `sandbox-plumbing` | Listed but not on Perbene: refusals, and answers from its website. |
| Any address | All three. An address with `nowhere` in it is not found. |
| Times | 10:00, 13:00 and 15:30 every day but Sunday, `America/Toronto`. |
| `contact_business` code | `123456`. Any other code is `invalid_code`. |
| Phone `+15550100001` | Refusal `time_taken` |
| Phone `+15550100002` | Refusal `visit_limit` |
| Phone `+15550100003` | Error `rate_limited` |
| Phone `+15550100004` | Error `maybe_done` |

Any other valid phone number succeeds. Links in test results point here. An API key is ignored in test
mode.

## API keys

You don't need a key. Without one, limits count per server address (60 requests a minute), shared with
everything else on your server's address. A free key gives your app 300 requests a minute and its own allowance
for `ask_business` questions. The limits on codes, contact requests, bookings and orders, which protect each
business and the people it texts, stay per address with or without a key.

```bash
curl -X POST https://api.perbene.ai/directory/keys -H 'Content-Type: application/json' \
  -d '{"email": "you@example.com", "app": "what you are building"}'
```

The key is emailed to that address, never shown in the answer. Use it with `Perbene(api_key="pbd_...")`, `new Perbene({ apiKey: "pbd_..." })` or the
`PERBENE_API_KEY` environment variable. Keep it on your server. Lost or leaked: reply to the email and it is
revoked.

## REST API

The same tools as plain REST, for any HTTP client (the n8n node uses it). Base `https://api.perbene.ai/directory/v1`,
or `.../directory/v1/test` for test mode; the same key header, limits and results.

| Tool | Request |
|---|---|
| `find_businesses` | `GET /businesses?address=Toronto&type=plumber&sort=soonest` |
| `get_business` | `GET /businesses/{slug}` |
| `ask_business` | `POST /businesses/{slug}/ask` `{"question": "..."}` |
| `contact_business` | `POST /businesses/{slug}/contact` `{"message", "name", "phone", "code"?}` |
| `business_times` | `GET /businesses/{slug}/times?service_id=...&day=YYYY-MM-DD` |
| `book_business` | `POST /businesses/{slug}/bookings` `{"service_id", "start", "name", "phone"}` |
| `quote_order` | `POST /businesses/{slug}/quotes` `{"items": [{"title", "quantity"}], "delivery"?}` |
| `place_order` | `POST /businesses/{slug}/orders` `{"items", "expected_total_minor", "contact"}` |

The body takes the tool's other arguments by the same names. A result is the tool's JSON (a refusal is a
normal result with `reason`). An error is `{"error": {"code", "message"}}` with a status: 400 `invalid_argument`
or `invalid_code`, 401 `invalid_api_key`, 404 `business_not_found` or `service_not_found`, 409
`idempotency_conflict` or `in_progress`, 429 `rate_limited` (with `Retry-After`), 500 `maybe_done` or
`internal_error`, 503 `unavailable`, 504 `no_answer`. Send `Idempotency-Key: <a UUID>` (or `idempotency_key` in
the body) on bookings, contacts and orders. `GET /key` answers `{"key": "valid"}` for a good key.

## Other languages

No package for your language? The packages are thin: any HTTP client can make the same calls. Each call is
one JSON-RPC `POST` to `https://api.perbene.ai/directory/mcp` (or `.../directory/mcp/test` for test mode):

```bash
curl https://api.perbene.ai/directory/mcp/test \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
       "params": {"name": "business_times",
                  "arguments": {"slug": "sandbox-hair-studio", "service_id": "sandbox-cut"}}}'
```

- **The result** is in `result.structuredContent`, the same object the packages return (the Python README's
  "Results" lists the fields). `result.content[0].text` holds it again as JSON text, for language models.
- **An error** comes back with HTTP 200 and `result.isError: true`. Branch on
  `result.structuredContent.error.code` (the codes are listed in [python/README.md](python/README.md#errors));
  `error.retry_after` is set when there is a wait.
- **A refusal** is a normal result with `reason` and `refused`.
- **HTTP errors:** `429` when you send too many requests (wait the `Retry-After` header's seconds) and `401` for a
  wrong API key. A malformed request gets a JSON-RPC `error` object.
- **Tools and their arguments:** `{"jsonrpc": "2.0", "id": 1, "method": "tools/list"}` returns each tool with
  its JSON Schema. The argument names are the same as in the packages.
- **Safe retries:** send `"idempotency_key": "<a UUID>"` in the arguments of `contact_business`,
  `book_business` and `place_order`, and the same key again when you retry (see "Retrying safely" in the
  Python README).
- **API key:** the header `Authorization: Bearer pbd_...`.
- **Calls stand alone:** there's no session and no `initialize` step to send first.

## Versioning

Both packages share one version number ([CHANGELOG.md](CHANGELOG.md)). Within a major version a result field or
error code is never removed, renamed or given another type; new ones can appear, so read what you need and ignore
the rest.

## Contributing

This repository is published from Perbene's main codebase, where the packages are tested against the directory
itself. Issues are welcome here; for a change, open an issue first and we'll make it there.

Questions: hello@perbene.ai. MIT licence.
