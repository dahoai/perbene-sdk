// Perbene: find local service businesses, see their real free times and book them, from your own app.
// A thin client for Perbene's public directory API (https://github.com/dahoai/perbene-sdk): plain REST at
// https://api.perbene.ai/directory/v1, no dependencies, a key optional. Every tool is a method; tools() and call()
// hand them to your own model's tool use. new Perbene({ test: true }) talks to test mode: made-up businesses,
// nothing sent.

export const VERSION = "0.3.0";
export const DEFAULT_URL = "https://api.perbene.ai/directory/v1";
export const TEST_URL = "https://api.perbene.ai/directory/v1/test";
// The directory's tools, one method each, and the REST route each one is. tests/test_perbene_packages.py in the
// Perbene repo checks the names, each method's arguments (index.d.ts) and every route against the server.
export const ROUTES = Object.freeze({
  find_businesses: ["GET", "/businesses"],
  get_business: ["GET", "/businesses/{slug}"],
  ask_business: ["POST", "/businesses/{slug}/ask"],
  contact_business: ["POST", "/businesses/{slug}/contact"],
  business_times: ["GET", "/businesses/{slug}/times"],
  book_business: ["POST", "/businesses/{slug}/bookings"],
  quote_order: ["POST", "/businesses/{slug}/quotes"],
  place_order: ["POST", "/businesses/{slug}/orders"],
});
export const TOOL_NAMES = Object.freeze(Object.keys(ROUTES));
// Calls that do something for the person. Each is sent with an idempotency key (yours, or a fresh UUID), so
// sending it again with error.idempotencyKey returns the first answer instead of acting twice.
const ACTS = new Set(["contact_business", "book_business", "place_order"]);
const FORMATS = ["mcp", "openai", "anthropic"];

/**
 * A call that didn't give a result. code is what to branch on: the directory's own code ("business_not_found",
 * "invalid_argument", "rate_limited", "maybe_done"... the README lists them all), or "invalid_api_key",
 * "unknown_tool", "timeout", "network" or "http_error". maybeDone: an action may have gone through; send it again with
 * idempotency_key: error.idempotencyKey to get its first answer, never a second booking.
 */
export class PerbeneError extends Error {
  constructor(message, { kind, code = null, status = null, retryAfter = null, maybeDone = false, idempotencyKey = null } = {}) {
    super(message);
    this.name = "PerbeneError";
    this.kind = kind;
    this.code = code ?? ({ tool: "tool_error", http: "http_error" }[kind] ?? kind);
    this.status = status;
    this.retryAfter = retryAfter;
    this.maybeDone = maybeDone;
    this.idempotencyKey = idempotencyKey;
  }
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function seconds(value) {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
}

const defined = (args) => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== null));

export class Perbene {
  /**
   * @param {{baseUrl?: string, test?: boolean, apiKey?: string, timeout?: number}} [options]
   * timeout in seconds, 30 by default; apiKey defaults to the PERBENE_API_KEY environment variable.
   */
  constructor({ baseUrl, test = false, apiKey, timeout = 30 } = {}) {
    // 0.2 spoke JSON-RPC to /directory/mcp; the same address now means the same directory over REST.
    this.baseUrl = (baseUrl ?? (test ? TEST_URL : DEFAULT_URL)).replace(/\/+$/, "").replace("/directory/mcp", "/directory/v1");
    this.timeout = timeout;
    // Not enumerable, so logging or serializing the client never shows the key.
    Object.defineProperty(this, "apiKey", { value: apiKey ?? globalThis.process?.env?.PERBENE_API_KEY ?? null, enumerable: false });
  }

  async http(method, path, { query = null, body = null, acts = false, key = null } = {}) {
    const unsure = acts ? " It may have gone through: send it again with the same idempotency_key to get its answer." : "";
    const fail = (message, options) => new PerbeneError(message, { idempotencyKey: key, ...options });
    const headers = { Accept: "application/json", "User-Agent": `perbene-js/${VERSION}` };
    if (body !== null) headers["Content-Type"] = "application/json";
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    if (key) headers["Idempotency-Key"] = key;
    const search = query && Object.keys(query).length ? `?${new URLSearchParams(query)}` : "";
    let response;
    let text;
    try {
      response = await fetch(this.baseUrl + path + search, {
        method,
        headers,
        body: body === null ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout * 1000),
      });
      text = await response.text();
    } catch (err) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw fail(`No answer within ${this.timeout} seconds.${unsure}`, { kind: "timeout", maybeDone: acts });
      }
      throw fail(`Couldn't reach Perbene: ${err?.message ?? err}.${unsure}`, { kind: "network", maybeDone: acts });
    }
    const answer = parse(text);
    const error = answer && typeof answer === "object" && answer.error && typeof answer.error === "object" ? answer.error : {};
    const code = typeof error.code === "string" ? error.code : null;
    const said = error.message ? String(error.message) : "";
    if (response.status === 429) {
      const after = seconds(response.headers.get("Retry-After")) ?? seconds(error.retry_after ?? error["retry-after"]) ?? 60;
      throw fail(said || `Too many requests: wait ${after} seconds.`, {
        kind: code === "rate_limited" ? "tool" : "rate_limited", code: "rate_limited", status: 429, retryAfter: after,
      });
    }
    if (response.status === 401) {
      throw fail(said || "That API key is wrong or revoked.", { kind: "http", code: "invalid_api_key", status: 401 });
    }
    if (!response.ok && code) { // the directory's own answer, with its code
      throw fail(said || "The call failed.", {
        kind: "tool", code, status: response.status, retryAfter: seconds(response.headers.get("Retry-After") ?? error.retry_after),
        maybeDone: code === "maybe_done",
      });
    }
    if (!response.ok) {
      throw fail(`Perbene answered HTTP ${response.status}${said ? `: ${said}` : ""}.${unsure}`, {
        kind: "http", status: response.status, maybeDone: acts && response.status >= 500,
      });
    }
    if (!answer || typeof answer !== "object") {
      throw fail("Perbene's answer wasn't JSON.", { kind: "http", status: response.status });
    }
    return answer;
  }

  /** Run one tool by name, as a model's function call names it. */
  async call(name, args = {}) {
    if (!Object.hasOwn(ROUTES, name)) throw new PerbeneError(`Unknown tool ${name}.`, { kind: "tool", code: "unknown_tool" });
    const acts = ACTS.has(name);
    const { idempotency_key: given, slug, ...sent } = defined(args ?? {});
    const key = acts ? (given || crypto.randomUUID()) : null;
    let [method, path] = ROUTES[name];
    if (path.includes("{slug}")) path = path.replace("{slug}", encodeURIComponent(String(slug ?? "")));
    else if (slug !== undefined) sent.slug = slug;
    if (method === "GET") return this.http(method, path, { query: Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, String(v)])) });
    return this.http(method, path, { body: sent, acts, key });
  }

  /** The directory's tools, read live: "mcp" as served, or ready for "openai" or "anthropic" tool use. */
  async tools(format = "mcp") {
    if (!FORMATS.includes(format)) throw new TypeError(`format is one of ${FORMATS.join(", ")}`);
    const tools = (await this.http("GET", "/tools")).tools ?? [];
    if (format === "openai") {
      return tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description ?? "", parameters: t.inputSchema ?? { type: "object" } },
      }));
    }
    if (format === "anthropic") {
      return tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema ?? { type: "object" } }));
    }
    return tools;
  }

  findBusinesses(args) { return this.call("find_businesses", defined(args)); }
  getBusiness(args) { return this.call("get_business", defined(args)); }
  askBusiness(args) { return this.call("ask_business", defined(args)); }
  contactBusiness(args) { return this.call("contact_business", defined(args)); }
  businessTimes(args) { return this.call("business_times", defined(args)); }
  bookBusiness(args) { return this.call("book_business", defined(args)); }
  quoteOrder(args) { return this.call("quote_order", defined(args)); }
  placeOrder(args) { return this.call("place_order", defined(args)); }
}

export default Perbene;
