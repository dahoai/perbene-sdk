// perbene-js against a stub directory: what each kind of answer becomes.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Perbene, PerbeneError, VERSION, DEFAULT_URL, TEST_URL } from "../index.js";

const TOOLS = [{ name: "find_businesses", title: "Find", description: "Who serves an address.", annotations: { readOnlyHint: true },
  inputSchema: { type: "object", properties: { address: { type: "string" } }, required: ["address"] } }];

let reply = { status: 200, headers: {}, body: "{}", delay: 0 };
let seen = [];
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    seen.push({ method: req.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body: raw ? JSON.parse(raw) : null,
      ua: req.headers["user-agent"], auth: req.headers.authorization, key: req.headers["idempotency-key"] });
    setTimeout(() => {
      if (reply.status === "drop") { // headers promise more than is sent, then the connection closes
        res.writeHead(200, { "Content-Length": "500" });
        res.write('{"status": ');
        res.socket.destroy();
        return;
      }
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    }, reply.delay);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/directory/v1`;
after(() => server.close());
beforeEach(() => { seen = []; reply = { status: 200, headers: {}, body: "{}", delay: 0 }; });

const json = (out, status = 200, headers = {}) => { reply = { status, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(out), delay: 0 }; };
const failed = (status, code, message, extra = {}) => json({ error: { code, message, ...extra } }, status);
const booking = { slug: "acme", service_id: "s1", start: "2026-12-12T09:00:00-05:00", name: "Ana", phone: "+14165550100" };

test("a read is a GET with its arguments as the query", async () => {
  json({ serving: [{ slug: "acme" }] });
  const out = await new Perbene({ baseUrl: url }).findBusinesses({ address: "Brampton, ON", type: "plumbing", sort: undefined });
  assert.deepEqual(out, { serving: [{ slug: "acme" }] });
  assert.deepEqual([seen[0].method, seen[0].path, seen[0].body], ["GET", "/directory/v1/businesses", null]);
  assert.deepEqual(seen[0].query, { address: "Brampton, ON", type: "plumbing" });
  assert.equal(seen[0].ua, `perbene-js/${VERSION}`);
});

test("the slug goes in the path and the rest in a JSON body", async () => {
  json({ business: "Acme", answer: "Yes, Saturdays." });
  const out = await new Perbene({ baseUrl: url }).askBusiness({ slug: "acme & co/2", question: "Saturdays?" });
  assert.equal(out.answer, "Yes, Saturdays.");
  assert.deepEqual([seen[0].method, seen[0].path], ["POST", "/directory/v1/businesses/acme%20%26%20co%2F2/ask"]);
  assert.deepEqual(seen[0].body, { question: "Saturdays?" });
  assert.equal(seen[0].key, undefined); // a question is not an act
});

test("a refusal is a result, not an error", async () => {
  json({ business: "Acme", reason: "time_taken", refused: "That time was just taken." });
  const out = await new Perbene({ baseUrl: url }).bookBusiness(booking);
  assert.ok(out.reason === "time_taken" && !("status" in out));
  assert.equal(seen[0].path, "/directory/v1/businesses/acme/bookings");
});

test("an error carries the directory's code, status and wait", async () => {
  failed(429, "rate_limited", "Too many bookings from here: try again in 3 minutes.", { retry_after: 125 });
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking),
    (e) => e.code === "rate_limited" && e.status === 429 && e.retryAfter === 125);
  assert.equal(seen.length, 1); // never retried
  failed(404, "business_not_found", "No listed business with that slug: use find_businesses first.");
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "nope" }),
    (e) => e instanceof PerbeneError && e.code === "business_not_found" && e.kind === "tool" && e.status === 404
      && e.message.includes("find_businesses first") && !e.maybeDone);
});

test("the proxy's own 429 says how long to wait", async () => {
  json({ error: { type: "RateLimitExceeded", message: "x", "retry-after": 42 } }, 429, { "Retry-After": "42" });
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" }),
    (e) => e.code === "rate_limited" && e.kind === "rate_limited" && e.retryAfter === 42);
});

test("Retry-After 0 stays 0", async () => {
  reply = { status: 429, headers: { "Retry-After": "0" }, body: "{}", delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" }), (e) => e.retryAfter === 0);
});

test("an HTML 502 is http, and a booking may have gone through", async () => {
  reply = { status: 502, headers: { "Content-Type": "text/html" }, body: "<html>Bad gateway</html>", delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking),
    (e) => e.code === "http_error" && e.status === 502 && e.maybeDone && e.message.includes("may have gone through"));
});

test("the app's own JSON 500 without a code is http", async () => {
  json({ error: { type: "InternalError", message: "An unexpected error occurred" } }, 500);
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking), (e) => e.kind === "http" && e.status === 500 && e.maybeDone);
  json({ detail: "Not Found" }, 404);
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" }), (e) => e.kind === "http" && !e.maybeDone);
});

test("a timeout on a read is plain, on a booking it may have gone through", async () => {
  json({});
  reply.delay = 500;
  await assert.rejects(new Perbene({ baseUrl: url, timeout: 0.1 }).getBusiness({ slug: "acme" }), (e) => e.code === "timeout" && !e.maybeDone);
  await assert.rejects(new Perbene({ baseUrl: url, timeout: 0.1 }).bookBusiness(booking), (e) => e.code === "timeout" && e.maybeDone);
});

test("unreachable is network", async () => {
  await assert.rejects(new Perbene({ baseUrl: "http://127.0.0.1:9/directory/v1", timeout: 2 }).getBusiness({ slug: "acme" }),
    (e) => e.code === "network");
});

test("a connection that drops mid-answer is network, and a booking may have gone through", async () => {
  reply = { status: "drop", headers: {}, body: "", delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking), (e) => e.code === "network" && e.maybeDone);
});

test("every action goes with an idempotency key that a retry reuses", async () => {
  failed(500, "maybe_done", "That failed partway and may have gone through.");
  const pb = new Perbene({ baseUrl: url });
  const err = await pb.bookBusiness(booking).catch((e) => e);
  const sent = seen[0].key;
  assert.ok(err.maybeDone && err.idempotencyKey === sent && sent.length === 36);
  assert.ok(!("idempotency_key" in seen[0].body)); // the header carries it
  json({ status: "held" });
  await pb.bookBusiness({ ...booking, idempotency_key: err.idempotencyKey });
  assert.equal(seen[1].key, sent);
  await pb.getBusiness({ slug: "acme" }); // reads never carry one
  assert.equal(seen[2].key, undefined);
});

test("a timeout on an action hands back its key", async () => {
  json({});
  reply.delay = 500;
  const err = await new Perbene({ baseUrl: url, timeout: 0.1 })
    .placeOrder({ slug: "acme", items: [{ title: "Bread" }], expected_total_minor: 800, contact: "ana@example.com" }).catch((e) => e);
  assert.ok(err.code === "timeout" && err.maybeDone && err.idempotencyKey === seen[0].key);
});

test("tools in three shapes", async () => {
  json({ tools: TOOLS });
  const pb = new Perbene({ baseUrl: url });
  assert.deepEqual(await pb.tools(), TOOLS);
  assert.deepEqual(await pb.tools("openai"), [{ type: "function", function: { name: "find_businesses", description: "Who serves an address.", parameters: TOOLS[0].inputSchema } }]);
  assert.deepEqual(await pb.tools("anthropic"), [{ name: "find_businesses", description: "Who serves an address.", input_schema: TOOLS[0].inputSchema }]);
  assert.deepEqual([seen[0].method, seen[0].path], ["GET", "/directory/v1/tools"]);
  await assert.rejects(pb.tools("gemini"), TypeError);
});

test("call runs a model's function call", async () => {
  json({ slug: "acme" });
  const pb = new Perbene({ baseUrl: url });
  assert.deepEqual(await pb.call("get_business", { slug: "acme" }), { slug: "acme" });
  assert.equal(seen[0].path, "/directory/v1/businesses/acme");
  await assert.rejects(pb.call("delete_everything", {}), (e) => e.code === "unknown_tool");
  assert.equal(seen.length, 1);
});

test("an api key is sent as a bearer and never serialized", async () => {
  json({ slug: "acme" });
  const pb = new Perbene({ baseUrl: url, apiKey: "pbd_secret" });
  await pb.getBusiness({ slug: "acme" });
  assert.equal(seen[0].auth, "Bearer pbd_secret");
  assert.ok(!JSON.stringify(pb).includes("pbd_secret") && !Object.keys(pb).includes("apiKey"));
  process.env.PERBENE_API_KEY = "pbd_fromenv";
  await new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" });
  delete process.env.PERBENE_API_KEY;
  await new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" });
  assert.equal(seen[1].auth, "Bearer pbd_fromenv");
  assert.equal(seen[2].auth, undefined);
});

test("a wrong key is invalid_api_key", async () => {
  failed(401, "invalid_api_key", "That API key is wrong or revoked.");
  await assert.rejects(new Perbene({ baseUrl: url, apiKey: "pbd_wrong" }).getBusiness({ slug: "acme" }),
    (err) => err.code === "invalid_api_key" && err.status === 401);
});

test("test mode, and the old MCP addresses keep working", () => {
  assert.deepEqual([new Perbene().baseUrl, new Perbene({ test: true }).baseUrl], [DEFAULT_URL, TEST_URL]);
  assert.ok(DEFAULT_URL.endsWith("/directory/v1") && TEST_URL.endsWith("/directory/v1/test"));
  assert.equal(new Perbene({ baseUrl: "http://x/", test: true }).baseUrl, "http://x");
  assert.equal(new Perbene({ baseUrl: "https://api.perbene.ai/directory/mcp/test" }).baseUrl, TEST_URL);
});
