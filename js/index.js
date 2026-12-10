// Perbene: find local service businesses, see their real free times and book them, from your own app.
// A thin client for Perbene's public directory (https://github.com/dahoai/perbene-sdk): one JSON-RPC endpoint,
// no dependencies, a key optional. Every tool is a method; tools() and call() hand them to your own model's tool
// use. new Perbene({ test: true }) talks to test mode: made-up businesses, nothing sent.

export const VERSION = "0.2.0";
export const DEFAULT_URL = "https://api.perbene.ai/directory/mcp";
export const TEST_URL = "https://api.perbene.ai/directory/mcp/test";
// The directory's tools. tests/test_perbene_packages_contract.py in the Perbene repo checks this list and each
// method's arguments (index.d.ts) against the server.
export const TOOL_NAMES = Object.freeze([
  "find_businesses", "get_business", "ask_business", "contact_business", "business_times",
  "book_business", "quote_order", "place_order",
]);
// Calls that do something for the person. Each is sent with an idempotency key (yours, or a fresh UUID), so
// sending it again with error.idempotencyKey returns the first answer instead of acting twice.
const ACTS = new Set(["contact_business", "book_business", "place_order"]);
const FORMATS = ["mcp", "openai", "anthropic"];

/**
 * A call that didn't give a result. code is what to branch on: the directory's own code ("business_not_found",
 * "invalid_argument", "rate_limited", "maybe_done"... the README lists them all), or "invalid_api_key", "timeout",
 * "network", "http_error" or "rpc_error". maybeDone: an action may have gone through; send it again with
 * idempotency_key: error.idempotencyKey to get its first answer, never a second booking.
 */
export class PerbeneError extends Error {
  constructor(message, { kind, code = null, status = null, retryAfter = null, maybeDone = false, idempotencyKey = null } = {}) {
    super(message);
    this.name = "PerbeneError";
    this.kind = kind;
    this.code = code ?? ({ tool: "tool_error", rpc: "rpc_error", http: "http_error" }[kind] ?? kind);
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

// A JSON-RPC error from the directory itself, not an HTTP error page that happens to be JSON.
function isRpcError(body) {
  const error = body && typeof body === "object" ? body.error : null;
  return body?.jsonrpc === "2.0" && !!error && typeof error === "object" && Number.isInteger(error.code) && !!error.message;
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
    this.baseUrl = baseUrl ?? (test ? TEST_URL : DEFAULT_URL);
    this.timeout = timeout;
    this.nextId = 1;
    // Not enumerable, so logging or serializing the client never shows the key.
    Object.defineProperty(this, "apiKey", { value: apiKey ?? globalThis.process?.env?.PERBENE_API_KEY ?? null, enumerable: false });
  }

  async rpc(method, params, { acts = false, key = null } = {}) {
    const unsure = acts ? " It may have gone through: send it again with the same idempotency_key to get its answer." : "";
    const fail = (message, options) => new PerbeneError(message, { idempotencyKey: key, ...options });
    const headers = { "Content-Type": "application/json", Accept: "application/json", "User-Agent": `perbene-js/${VERSION}` };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    let response;
    let text;
    try {
      response = await fetch(this.baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
        signal: AbortSignal.timeout(this.timeout * 1000),
      });
      text = await response.text();
    } catch (err) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw fail(`No answer within ${this.timeout} seconds.${unsure}`, { kind: "timeout", maybeDone: acts });
      }
      throw fail(`Couldn't reach Perbene: ${err?.message ?? err}.${unsure}`, { kind: "network", maybeDone: acts });
    }
    const body = parse(text);
    const error = body && typeof body === "object" ? body.error : null;
    if (response.status === 429) {
      const after = seconds(response.headers.get("Retry-After")) ?? seconds(error?.["retry-after"]) ?? 60;
      const said = isRpcError(body) ? String(error.message) : `Too many requests: wait ${after} seconds.`;
      throw fail(said, { kind: "rate_limited", status: 429, retryAfter: after });
    }
    if (response.status === 401) {
      const said = isRpcError(body) ? String(error.message) : "That API key is wrong or revoked.";
      throw fail(said, { kind: "http", code: "invalid_api_key", status: 401 });
    }
    if (isRpcError(body)) {
      throw fail(String(error.message), { kind: "rpc", status: response.ok ? null : response.status });
    }
    if (!response.ok) {
      const said = error && typeof error === "object" && error.message ? `: ${error.message}` : "";
      throw fail(`Perbene answered HTTP ${response.status}${said}.${unsure}`, {
        kind: "http", status: response.status, maybeDone: acts && response.status >= 500,
      });
    }
    if (!body || typeof body !== "object") {
      throw fail("Perbene's answer wasn't JSON.", { kind: "http", status: response.status });
    }
    return body.result ?? {};
  }

  /** Run one tool by name, as a model's function call names it. */
  async call(name, args = {}) {
    const acts = ACTS.has(name);
    const sent = defined(args ?? {});
    if (acts && !sent.idempotency_key) sent.idempotency_key = crypto.randomUUID();
    const key = sent.idempotency_key ?? null;
    const result = await this.rpc("tools/call", { name, arguments: sent }, { acts, key });
    const text = (result.content ?? []).filter((b) => b?.type === "text").map((b) => b.text ?? "").join("");
    const structured = result.structuredContent;
    if (result.isError) {
      const error = structured && typeof structured.error === "object" && structured.error ? structured.error : {};
      const code = String(error.code ?? "tool_error");
      throw new PerbeneError(text || String(error.message ?? "The tool failed."), {
        kind: "tool", code, retryAfter: seconds(error.retry_after), maybeDone: code === "maybe_done", idempotencyKey: key,
      });
    }
    return structured && typeof structured === "object" ? structured : parse(text);
  }

  /** The directory's tools, read live: "mcp" as served, or ready for "openai" or "anthropic" tool use. */
  async tools(format = "mcp") {
    if (!FORMATS.includes(format)) throw new TypeError(`format is one of ${FORMATS.join(", ")}`);
    const tools = (await this.rpc("tools/list", {})).tools ?? [];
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
