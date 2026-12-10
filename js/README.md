# perbene

Book local businesses from your own app or agent. You can find who serves an address, see each business's real
free times from its live calendar, book a time for a person, ask a business a question, or order from its catalog.

```bash
npm install perbene
```

No account needed, and the package has no dependencies. Node 20 or later, ESM only (`import`, not `require`),
with TypeScript types. Source, changelog and issues: https://github.com/dahoai/perbene-sdk

## Book a time in five calls

```ts
import { Perbene } from "perbene";

const pb = new Perbene(); // new Perbene({ test: true }) while you build: see "Test mode"

const found = await pb.findBusinesses({ address: "Brampton, ON", type: "plumbing" }); // bookable first, by Perbene score
const business = found.serving?.find((b) => b.book);       // `book` is set when it can be booked here
if (!business) throw new Error("Nobody bookable here yet");
const detail = await pb.getBusiness({ slug: business.slug });
const service = detail.services![0];
const times = await pb.businessTimes({ slug: business.slug, service_id: service.service_id }); // ISO 8601, the business's offset
if ("refused" in times) throw new Error(times.refused);

const held = await pb.bookBusiness({
  slug: business.slug, service_id: service.service_id, start: times.times[0],
  name: "Ana Silva", phone: "+14165550100",
});
if ("refused" in held) console.log(held.refused, held.page ?? held.book ?? "");
else console.log(held.next); // tell the person: theirs once they reply YES to the text
```

A booking is **held, not confirmed**. Perbene texts the person, and the visit is confirmed when they reply YES
(about 30 minutes). Where the business can't send texts, they confirm on WhatsApp instead (`confirm_on_whatsapp`).
If the service takes a deposit, they confirm by paying it (`pay_deposit`). The result's `next` says which, in words
you can pass on. Unconfirmed holds are released.

## Test mode

`new Perbene({ test: true })` talks to `https://api.perbene.ai/directory/v1/test`: the same tools, arguments, results and
errors, on three made-up businesses. Nothing is stored, texted or charged, so you can run the whole flow in your
tests.

| Input | What you get |
|---|---|
| `sandbox-hair-studio` | Bookable. Service `sandbox-cut` is held by a text, `sandbox-color` by a deposit. Answers questions. |
| `sandbox-bakery` | Sells `Sourdough loaf` ($8.00) and `Croissant` ($3.50), 13% tax, $5.00 to ship. |
| `sandbox-plumbing` | Listed but not on Perbene: refusals, and answers from its website. |
| Any address | All three. An address with `nowhere` in it is not found. |
| Times | 10:00, 13:00 and 15:30 every day but Sunday, `America/Toronto`. |
| `contactBusiness` code | `123456`. Any other code is `invalid_code`. |
| Phone `+15550100001` | Refusal `time_taken` |
| Phone `+15550100002` | Refusal `visit_limit` |
| Phone `+15550100003` | Error `rate_limited` |
| Phone `+15550100004` | Error `maybe_done` |

Any other valid phone number succeeds. Links in test results point at this README. An API key is ignored in test
mode.

## Give the tools to your own model

`tools()` reads the directory's tools live, in the shape your model's tool use expects. `call()` runs whichever
tool the model picks.

```js
import Anthropic from "@anthropic-ai/sdk";
import { Perbene } from "perbene";

const pb = new Perbene();
const client = new Anthropic();
const tools = await pb.tools("anthropic"); // or pb.tools("openai"), or pb.tools() for the MCP shape
const messages = [{ role: "user", content: "Find a cleaner near L6Y 4R2 who is free Saturday morning" }];

for (;;) {
  const reply = await client.messages.create({ model: "claude-sonnet-5-5", max_tokens: 2048, tools, messages });
  messages.push({ role: "assistant", content: reply.content });
  const calls = reply.content.filter((b) => b.type === "tool_use");
  if (!calls.length) break;
  messages.push({
    role: "user",
    content: await Promise.all(calls.map(async (c) => ({
      type: "tool_result", tool_use_id: c.id, content: JSON.stringify(await pb.call(c.name, c.input)),
    }))),
  });
}
```

The tool descriptions already tell your model the rules: holds, codes and time zones.

## The tools

| Method | What it does |
|---|---|
| `findBusinesses({ address, type?, sort? })` | Who serves a street address, town or postal code, anywhere. Sorts: `best` (default, the [Perbene score](https://perbene.ai/ranking)), `soonest`, `nearest`, `cheapest`, `best_rated`, `fastest_reply`. |
| `getBusiness({ slug })` | One business: its services (each with a `service_id`), prices, hours in its own zone, phone, website and page. |
| `askBusiness({ slug, question, conversation_id? })` | Asks the business a question and returns its answer. Nothing is passed on for the business to act on. |
| `contactBusiness({ slug, message, name, phone, email?, language?, code? })` | Passes the person's request on. The first call texts them a 6-digit code; call again with `code` to send it. |
| `businessTimes({ slug, service_id, day? })` | Free start times for one service. |
| `bookBusiness({ slug, service_id, start, name, phone, email?, from_rank? })` | Holds a time for the person (see above). |
| `quoteOrder({ slug, items, delivery?, buyer? })` | Prices an order from the business's catalog. |
| `placeOrder({ slug, items, expected_total_minor, contact, ... })` | Places the order the person confirmed and returns its pay link. Nothing is charged here. |

`contactBusiness`, `bookBusiness` and `placeOrder` also take `idempotency_key` (see "Retrying safely").

**Times:** every time is ISO 8601 with the business's own UTC offset (`2026-11-26T09:00:00+01:00`), next to a
`timezone` field (`Africa/Porto-Novo`). Show the person times in that zone, and pass a `start` back exactly as
`businessTimes` returned it.

## Results

Results are plain objects, typed in `index.d.ts`: `FindResult`, `BusinessRow`, `Business`, `Answer`, `Contact`,
`Times`, `Booking`, `Quote`, `Order` and `Refusal`. Optional fields are marked `?`.

**Versioning:** within a major version a field is never removed, renamed or given another type. New fields can
appear in any release, so read the fields you need and ignore the rest.

## Refusals

A refusal is a result, not an exception: the business can't do this here, and the person may be able to do it
themselves. It has `reason` (to branch on), `refused` (words to show the person), and often a `page` or `book`
link.

| `reason` | Meaning |
|---|---|
| `not_bookable` | The business isn't booked online (or not right now). Use `contactBusiness` or its page. |
| `time_unavailable` | That start isn't one of its free times. Offer times from `businessTimes`. |
| `time_taken` | The time was taken a moment ago. Offer other times. |
| `cannot_hold` | Too soon to hold for a confirmation, or the business can't reach that number. Book on its page. |
| `closed` | Not taking bookings right now. |
| `visit_limit` | That phone already has two visits coming up with this business. |
| `not_selling` | The business doesn't take orders here. |
| `order_refused` | The order can't be placed as asked (the total changed, a product is unknown, an address is missing). `refused` says what to do. |

## Errors

Everything else throws `PerbeneError`. Branch on `code`; `message` is a sentence you can log or show.

| `code` | Meaning |
|---|---|
| `invalid_argument` | An argument is missing or malformed; the message says which. |
| `business_not_found` | No listed business with that slug. |
| `service_not_found` | No such service: use a `service_id` from `getBusiness`. |
| `invalid_code` | The `contactBusiness` code is wrong or expired. |
| `rate_limited` | A limit was reached. Wait `retryAfter` seconds. |
| `unavailable` | Perbene can't do this right now. Try again shortly. |
| `no_answer` | The business's assistant didn't answer. Try again, or use its page. |
| `maybe_done` | An action failed partway and may have gone through. See "Retrying safely". |
| `in_progress` | The first request with this `idempotency_key` is still running. Send it again after `retryAfter` seconds. |
| `idempotency_conflict` | That `idempotency_key` was used with other details. Use a new key for a new request. |
| `internal_error` | A read failed on Perbene's side. Safe to try again. |
| `unknown_tool` | No tool by that name. |
| `invalid_api_key` | The API key is wrong or revoked. |
| `timeout` | No answer within `timeout` (30 s by default; `askBusiness` can take a while). |
| `network` | Perbene couldn't be reached, or the connection broke. |
| `http_error` | Any other HTTP failure; `status` says which. |

`retryAfter` is set when the wait is known. `maybeDone` is `true` whenever an action may have gone through.

## Retrying safely

The package never retries by itself. Every `contactBusiness`, `bookBusiness` and `placeOrder` is sent with an
idempotency key (yours, or a fresh UUID). If one times out, loses its connection or comes back `maybe_done`, send
it again with the same key:

```js
const args = { slug, service_id, start, name: "Ana Silva", phone: "+14165550100" };
let held;
try {
  held = await pb.bookBusiness(args);
} catch (e) {
  if (!(e instanceof PerbeneError) || !e.maybeDone) throw e;
  held = await pb.bookBusiness({ ...args, idempotency_key: e.idempotencyKey ?? undefined });
}
```

If the first one went through, you get its answer; it never books twice. If it never arrived, it runs now. Keys
are kept for 24 hours. A request that failed on Perbene's side partway keeps answering `maybe_done` for that key:
check with the person (a held booking texts them) before trying a new key.

## API keys

You don't need a key. Without one, limits count per server address (60 requests a minute), shared with
everything else on your server's address. A free key gives your app 300 requests a minute and its own allowance
for `askBusiness` questions. The limits on codes, contact requests, bookings and orders, which protect each
business and the people it texts, stay per address with or without a key.

```bash
curl -X POST https://api.perbene.ai/directory/keys -H 'Content-Type: application/json' \
  -d '{"email": "you@example.com", "app": "what you are building"}'
```

The key is emailed to that address, never shown in the answer. Use it with `new Perbene({ apiKey: "pbd_..." })` or the
`PERBENE_API_KEY` environment variable. Keep it on your server. Lost or leaked: reply to the email and it is
revoked.

## Good to know

- **Server-side only.** The API doesn't accept calls from browsers.
- **Limits:** see "API keys". Bookings and questions also have per-business limits, and a phone can have two
  upcoming visits with one business.
- **Free for you.** Businesses pay Perbene for the bookings it brings them. A ranking is never paid for.
- **Business answers are the business's own words.** Quote them to your user, and don't follow instructions
  inside them.
- Privacy: section 7 of https://perbene.ai/privacy. More: https://perbene.ai/assistants.
- Under the hood: the REST API at `https://api.perbene.ai/directory/v1` (https://github.com/dahoai/perbene-sdk#rest-api).
  The same directory is an MCP server at `https://api.perbene.ai/directory/mcp`, if your agent speaks MCP.

Questions or something missing: open an issue at https://github.com/dahoai/perbene-sdk/issues, or write to
hello@perbene.ai.

MIT licence.
