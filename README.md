# Perbene SDK

Book local businesses from your own app or agent: find who serves an address, see each business's real free
times from its live calendar, book a time for a person, ask a business a question, or order from its catalog.

| | Install | Docs |
|---|---|---|
| Python 3.10+ | `pip install perbene` | [python/README.md](python/README.md) |
| Node 20+ / TypeScript | `npm install perbene` | [js/README.md](js/README.md) |
| n8n | Community node `n8n-nodes-perbene` | [n8n/README.md](n8n/README.md) |
| Agent skill | `npx skills add dahoai/perbene-sdk` | [skills/perbene/SKILL.md](skills/perbene/SKILL.md) |

```python
from perbene import Perbene

pb = Perbene(test=True)                      # made-up businesses while you build; Perbene() when you go live
found = pb.find_businesses("Toronto")
times = pb.business_times("sandbox-hair-studio", "sandbox-cut")
held = pb.book_business("sandbox-hair-studio", "sandbox-cut", times["times"][0],
                        name="Ana Silva", phone="+14165550100")
print(held["next"])
```

No account needed, and neither package has dependencies. Both call Perbene's public REST API,
`https://api.perbene.ai/directory/v1` ([below](#rest-api), for any other language). The same directory is an MCP
server at `https://api.perbene.ai/directory/mcp`, if your agent speaks MCP.

## Test mode

`Perbene(test=True)` in Python and `new Perbene({ test: true })` in Node talk to `https://api.perbene.ai/directory/v1/test`: the same tools, arguments, results and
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

What the packages call, and what any HTTP client in any language can call the same way (the n8n node does too).
Base `https://api.perbene.ai/directory/v1`, or `.../directory/v1/test` for test mode; the same results as the
packages.

```bash
curl 'https://api.perbene.ai/directory/v1/test/businesses/sandbox-hair-studio/times?service_id=sandbox-cut'

curl https://api.perbene.ai/directory/v1/test/businesses/sandbox-hair-studio/bookings \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $(uuidgen)" \
  -d '{"service_id": "sandbox-cut", "start": "<a time from above>", "name": "Ana Silva", "phone": "+14165550100"}'
```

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
the body) on bookings, contacts and orders, and the same key again when you retry (see "Retrying safely" in the
Python README). An API key goes in `Authorization: Bearer pbd_...`; `GET /key` answers `{"key": "valid"}` for a
good one. `GET /tools` lists every tool with its JSON Schema, to hand to a model. Calls stand alone: no session.

## Versioning

Both packages share one version number ([CHANGELOG.md](CHANGELOG.md)). Within a major version a result field or
error code is never removed, renamed or given another type; new ones can appear, so read what you need and ignore
the rest.

## Contributing

This repository is published from Perbene's main codebase, where the packages are tested against the directory
itself. Issues are welcome here; for a change, open an issue first and we'll make it there.

Questions: hello@perbene.ai. MIT licence.
