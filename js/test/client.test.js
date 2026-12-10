// perbene-js against a stub directory: what each kind of answer becomes.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Perbene, PerbeneError, VERSION, TEST_URL } from "../index.js";

const TOOLS = [{ name: "find_businesses", title: "Find", description: "Who serves an address.", annotations: { readOnlyHint: true },
  inputSchema: { type: "object", properties: { address: { type: "string" } }, required: ["address"] } }];

let reply = { status: 200, headers: {}, body: "{}", delay: 0 };
let seen = [];
const server = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    seen.push({ body: JSON.parse(raw), ua: req.headers["user-agent"], auth: req.headers.authorization });
    setTimeout(() => {
      if (reply.status === "drop") { // headers promise more than is sent, then the connection closes
        res.writeHead(200, { "Content-Length": "500" });
        res.write('{"jsonrpc": "2.0"');
        res.socket.destroy();
        return;
      }
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    }, reply.delay);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/directory/mcp`;
after(() => server.close());
beforeEach(() => { seen = []; reply = { status: 200, headers: {}, body: "{}", delay: 0 }; });

const result = (r) => { reply = { status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: r }), delay: 0 }; };
const text = (t, isError = false) => result({ content: [{ type: "text", text: t }], isError });
const structured = (out) => result({ content: [{ type: "text", text: JSON.stringify(out) }], isError: false, structuredContent: out });
const failed = (code, message, extra = {}) => result({ content: [{ type: "text", text: message }], isError: true,
  structuredContent: { error: { code, message, ...extra } } });
const booking = { slug: "acme", service_id: "s1", start: "2026-12-12T09:00:00-05:00", name: "Ana", phone: "+14165550100" };

test("a tool sends one JSON-RPC call and returns the parsed JSON", async () => {
  text(JSON.stringify({ serving: [{ slug: "acme" }] }));
  const out = await new Perbene({ baseUrl: url }).findBusinesses({ address: "Brampton, ON", type: "plumbing", sort: undefined });
  assert.deepEqual(out, { serving: [{ slug: "acme" }] });
  assert.equal(seen[0].ua, `perbene-js/${VERSION}`);
  assert.equal(seen[0].body.method, "tools/call");
  assert.deepEqual(seen[0].body.params, { name: "find_businesses", arguments: { address: "Brampton, ON", type: "plumbing" } });
});

test("words come back as text", async () => {
  text("Yes, Saturdays.");
  assert.equal(await new Perbene({ baseUrl: url }).askBusiness({ slug: "acme", question: "Saturdays?" }), "Yes, Saturdays.");
});

test("a refusal is a result, not an error", async () => {
  text(JSON.stringify({ business: "Acme", refused: "Not taking bookings right now.", book: "https://x" }));
  const out = await new Perbene({ baseUrl: url }).bookBusiness(booking);
  assert.ok(out.refused && !("status" in out));
});

test("a tool error throws in the server's words", async () => {
  text("No listed business with that slug: use find_businesses first.", true);
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "nope" }),
    (e) => e instanceof PerbeneError && e.kind === "tool" && e.message.includes("find_businesses first"));
});

test("429 says how long to wait and is not retried", async () => {
  reply = { status: 429, headers: { "Retry-After": "42" }, body: JSON.stringify({ error: { message: "x", "retry-after": 42 } }), delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" }),
    (e) => e.kind === "rate_limited" && e.status === 429 && e.retryAfter === 42);
  assert.equal(seen.length, 1);
});

test("an HTML 502 is http, and a booking may have gone through", async () => {
  reply = { status: 502, headers: { "Content-Type": "text/html" }, body: "<html>Bad gateway</html>", delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking),
    (e) => e.kind === "http" && e.status === 502 && e.maybeDone && e.message.includes("may have gone through"));
});

test("a JSON-RPC error is rpc", async () => {
  reply = { status: 400, headers: {}, body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }), delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" }), (e) => e.kind === "rpc" && e.message === "Parse error");
});

test("a timeout on a read is plain, on a booking it may have gone through", async () => {
  text("{}");
  reply.delay = 500;
  await assert.rejects(new Perbene({ baseUrl: url, timeout: 0.1 }).getBusiness({ slug: "acme" }), (e) => e.kind === "timeout" && !e.maybeDone);
  await assert.rejects(new Perbene({ baseUrl: url, timeout: 0.1 }).bookBusiness(booking), (e) => e.kind === "timeout" && e.maybeDone);
});

test("unreachable is network", async () => {
  await assert.rejects(new Perbene({ baseUrl: "http://127.0.0.1:9/directory/mcp", timeout: 2 }).getBusiness({ slug: "acme" }),
    (e) => e.kind === "network");
});

test("tools in three shapes", async () => {
  result({ tools: TOOLS });
  const pb = new Perbene({ baseUrl: url });
  assert.deepEqual(await pb.tools(), TOOLS);
  assert.deepEqual(await pb.tools("openai"), [{ type: "function", function: { name: "find_businesses", description: "Who serves an address.", parameters: TOOLS[0].inputSchema } }]);
  assert.deepEqual(await pb.tools("anthropic"), [{ name: "find_businesses", description: "Who serves an address.", input_schema: TOOLS[0].inputSchema }]);
  assert.equal(seen[0].body.method, "tools/list");
  await assert.rejects(pb.tools("gemini"), TypeError);
});

test("call runs a model's function call", async () => {
  text(JSON.stringify({ slug: "acme" }));
  assert.deepEqual(await new Perbene({ baseUrl: url }).call("get_business", { slug: "acme" }), { slug: "acme" });
});

test("a connection that drops mid-answer is network, and a booking may have gone through", async () => {
  reply = { status: "drop", headers: {}, body: "", delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking), (e) => e.kind === "network" && e.maybeDone);
});

test("the app's own JSON 500 is http, not rpc, and a booking may have gone through", async () => {
  reply = { status: 500, headers: {}, body: JSON.stringify({ error: { type: "InternalError", message: "An unexpected error occurred" } }), delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking), (e) => e.kind === "http" && e.status === 500 && e.maybeDone);
  reply = { status: 404, headers: {}, body: JSON.stringify({ error: { message: "Not found" } }), delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" }), (e) => e.kind === "http" && !e.maybeDone);
});

test("Retry-After 0 stays 0", async () => {
  reply = { status: 429, headers: { "Retry-After": "0" }, body: "{}", delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url }).getBusiness({ slug: "acme" }), (e) => e.retryAfter === 0);
});

test("a structured result is returned as is", async () => {
  structured({ business: "Acme", reason: "time_taken", refused: "That time was just taken." });
  assert.equal((await new Perbene({ baseUrl: url }).bookBusiness(booking)).reason, "time_taken");
});

test("an error carries the directory's code and wait", async () => {
  failed("rate_limited", "Too many bookings from here: try again in 3 minutes.", { retry_after: 125 });
  await assert.rejects(new Perbene({ baseUrl: url }).bookBusiness(booking),
    (err) => err.code === "rate_limited" && err.retryAfter === 125 && err.kind === "tool");
});

test("every action goes with an idempotency key that a retry reuses", async () => {
  failed("maybe_done", "That failed partway and may have gone through.");
  const pb = new Perbene({ baseUrl: url });
  const err = await pb.bookBusiness(booking).catch((e) => e);
  const sent = seen[0].body.params.arguments.idempotency_key;
  assert.ok(err.maybeDone && err.idempotencyKey === sent && sent.length === 36);
  structured({ status: "held" });
  await pb.bookBusiness({ ...booking, idempotency_key: err.idempotencyKey });
  assert.equal(seen[1].body.params.arguments.idempotency_key, sent);
  await pb.getBusiness({ slug: "acme" });
  assert.ok(!("idempotency_key" in seen[2].body.params.arguments));
});

test("an api key is sent as a bearer and never serialized", async () => {
  structured({ slug: "acme" });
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
  reply = { status: 401, headers: {}, body: JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "That API key is wrong or revoked." } }), delay: 0 };
  await assert.rejects(new Perbene({ baseUrl: url, apiKey: "pbd_wrong" }).getBusiness({ slug: "acme" }),
    (err) => err.code === "invalid_api_key" && err.status === 401);
});

test("test mode is its own endpoint", () => {
  assert.equal(new Perbene({ test: true }).baseUrl, TEST_URL);
  assert.notEqual(new Perbene().baseUrl, TEST_URL);
  assert.equal(new Perbene({ baseUrl: "http://x", test: true }).baseUrl, "http://x");
});
