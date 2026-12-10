# n8n-nodes-perbene

An [n8n](https://n8n.io) community node for [Perbene](https://perbene.ai): find the local service businesses that
serve an address, ask one a question, see its real free times and book a time for a person, or order from its
catalog, from a workflow or as a tool for n8n's AI Agent.

## Installation

In n8n: **Settings > Community Nodes > Install**, then enter `n8n-nodes-perbene`. See n8n's
[community nodes guide](https://docs.n8n.io/integrations/community-nodes/installation/).

## Operations

| Resource | Operation | What it does |
|---|---|---|
| Business | Find | The businesses that serve an address, town or postal code, then those based within 30 km. Sort by best (the Perbene score), soonest, nearest, cheapest, best rated or fastest reply. |
| Business | Get | One business: services (with their IDs), prices, hours, phone, website and page. |
| Business | Ask | Ask a business a question and get its answer (about a minute at most). Nothing is booked or passed on. |
| Business | Get Times | The free start times of one service, from the business's live calendar. |
| Business | Book | Hold a start time for a person. It is confirmed when they reply YES to the text it sends (or pay the deposit). |
| Business | Contact | Pass a person's request to a business. The first run texts them a code; run it again with **Code** to send it. |
| Order | Quote | Price an order from a business that sells: lines, delivery, tax and total. |
| Order | Place | Place the order the person confirmed. Nothing is charged: it returns the pay link. |

A refusal (the time was just taken, the business isn't bookable) is a normal result with `reason` and `refused`.
An error stops the run with its code (`business_not_found`, `rate_limited`, `maybe_done`...), or becomes an item
with `error` and `code` when **Continue On Fail** is on.

## Credentials

None needed. Without a key, limits count per server address (60 requests a minute). A free developer key gives
your n8n its own limits (300 requests a minute) and its own allowance for questions. Ask for one:

```bash
curl -X POST https://api.perbene.ai/directory/keys -H 'Content-Type: application/json' \
  -d '{"email": "you@example.com", "app": "my n8n workflows"}'
```

The key is emailed to you. In n8n, create a **Perbene API** credential with it and select it on the node.

## Test mode

Turn on **Test Mode** while you build: the same operations on three made-up businesses (`sandbox-hair-studio`,
`sandbox-bakery`, `sandbox-plumbing`), with nothing stored, texted or charged. The contact code is `123456`; the
phone numbers that trigger each refusal and error are listed in the
[SDK README](https://github.com/dahoai/perbene-sdk#test-mode).

## Retries

Book, Contact and Place send an idempotency key. Left empty, it is made from the workflow run, the node, the item
and the details, so **Retry On Fail** gets the first answer instead of booking or texting twice. A `maybe_done`
error means the action may have gone through: run it again with the key from the message to get its answer.

## Example: book the soonest plumber

1. **Perbene**, Business > Find, Address `Toronto`, Type `plumber`, Sort `Soonest`.
2. **Perbene**, Business > Get, Business Slug `{{ $json.serving[0].slug }}`.
3. **Perbene**, Business > Get Times, Service ID `{{ $json.services[0].service_id }}`.
4. **Perbene**, Business > Book, Start `{{ $json.times[0] }}`, with the person's name and mobile number.

With the **AI Agent** node, add Perbene as a tool and let the model fill the fields: it can find, ask and book in
one conversation.

## API

The node calls Perbene's REST API at `https://api.perbene.ai/directory/v1` (test mode:
`https://api.perbene.ai/directory/v1/test`). Packages for Python and Node, and the MCP server for assistants, are
in [dahoai/perbene-sdk](https://github.com/dahoai/perbene-sdk).

## Compatibility

Built with `@n8n/node-cli` 1.5.4, n8n nodes API version 1.

## License

MIT
