export declare const VERSION: string;
export declare const DEFAULT_URL: string;
export declare const TEST_URL: string;
export declare const TOOL_NAMES: readonly ToolName[];
/** Each tool's REST route under baseUrl: [method, path], {slug} filled from the slug argument */
export declare const ROUTES: Readonly<Record<ToolName, readonly ["GET" | "POST", string]>>;

export type ToolName =
  | "find_businesses" | "get_business" | "ask_business" | "contact_business"
  | "business_times" | "book_business" | "quote_order" | "place_order";

export type Sort = "best" | "soonest" | "nearest" | "cheapest" | "best_rated" | "fastest_reply";

export interface FindBusinessesArgs {
  /** Street address, town or postal code, e.g. "Brampton, ON" or "L6Y 4R2" */
  address: string;
  /** property_management, home_services, professional_services, health_wellness, service_business, or plain words */
  type?: string;
  sort?: Sort;
}
export interface GetBusinessArgs { slug: string }
export interface AskBusinessArgs { slug: string; question: string; conversation_id?: string }
export interface ContactBusinessArgs {
  slug: string;
  message: string;
  name: string;
  /** The person's mobile number, which gets the code */
  phone: string;
  email?: string;
  language?: "en" | "fr" | "es";
  /** The code they received, on the second call */
  code?: string;
  /** A unique string (a UUID) for this request; one is made for you. Send it again to get the first answer */
  idempotency_key?: string;
}
export interface BusinessTimesArgs {
  slug: string;
  service_id: string;
  /** YYYY-MM-DD, in the business's time zone */
  day?: string;
}
export interface BookBusinessArgs {
  slug: string;
  service_id: string;
  /** A start exactly as businessTimes returned it */
  start: string;
  name: string;
  /** The person's mobile number, which gets the YES text */
  phone: string;
  email?: string;
  /** The business's position in the findBusinesses list the person chose from, 1 for the first */
  from_rank?: number;
  /** A unique string (a UUID) for this request; one is made for you. Send it again to get the first answer */
  idempotency_key?: string;
}
export interface OrderItem { title: string; quantity?: number; variant?: string }
export interface Delivery { mode?: "ship" | "pickup"; zone?: string; address?: string }
export interface Buyer { company?: string; tax_id?: string }
export interface QuoteOrderArgs { slug: string; items: OrderItem[]; delivery?: Delivery; buyer?: Buyer }
export interface PlaceOrderArgs {
  slug: string;
  items: OrderItem[];
  delivery?: Delivery;
  buyer?: Buyer;
  /** total_minor from the quote the person confirmed */
  expected_total_minor: number;
  /** The person's phone number or email */
  contact: string;
  name?: string;
  note?: string;
  /** A unique string (a UUID) for this request; one is made for you. Send it again to get the first answer */
  idempotency_key?: string;
}

// ── results ───────────────────────────────────────────────────────────────────────────────────────────────
// Within a major version a field is never removed, renamed or retyped; new fields can appear.

/** @deprecated since 0.2.0: each method now returns its own type (FindResult, Booking | Refusal...). */
export type Result = any;

export interface Rate { rate: number | null; of: number }

/** One business in a list */
export interface BusinessRow {
  slug: string;
  name: string;
  type: string | null;
  town: string | null;
  on_perbene: boolean;
  serves: string[];
  price: string | null;
  page: string;
  /** 0 to 100, earned on the bookings Perbene made for it; null until it has some */
  score: number | null;
  kept?: Rate;
  went_well?: Rate;
  based_km_away?: number;
  rating?: number;
  reviews?: number;
  from_price?: string;
  /** IANA zone, for businesses on Perbene */
  timezone?: string | null;
  /** ISO 8601 with the business's own offset */
  next_free?: string | null;
  reply_seconds?: number | null;
  book?: string;
  sells?: boolean;
}

export interface FindResult {
  /** false when the address wasn't found; then only address and next are set */
  found?: false;
  next?: string;
  address: string;
  sorted_by?: Sort;
  serving?: BusinessRow[];
  based_nearby?: BusinessRow[];
  map?: string;
  on_perbene?: number;
  note_supply?: string;
  note_coverage?: string;
  note_address?: string;
  note_type?: string;
}

export interface Service { service_id: string; name: string; minutes: number; price: string | null; deposit: string | null; description: string }
export interface Variant { name: string; sold_out: boolean; price?: string }
export interface Product { title: string; price: string; description: string; sold_out: boolean; digital: boolean; variants?: Variant[] }
export interface WebsiteFact { text: string; source: string }

export interface Business extends BusinessRow {
  hours: string[];
  utc_offset?: string;
  highlights: string[];
  phone?: string;
  email?: string;
  website?: string;
  services?: Service[];
  products?: Product[];
  website_facts?: WebsiteFact[];
}

export interface Answer {
  business: string;
  on_perbene?: boolean;
  /** null when the business takes messages on its page only */
  answer: string | null;
  conversation_id?: string;
  sources?: string[];
  page: string;
  next?: string;
}

export interface Contact { business: string; sent: boolean; code_sent_to?: string; page?: string; next: string }

export interface Times { business: string; service: string; timezone: string; utc_offset: string; times: string[]; next?: string }

export interface Booking {
  business: string;
  service: string;
  start: string;
  timezone: string;
  status: "held" | "confirmed";
  /** held by a text: confirmed when they reply YES before this */
  confirm_until?: string;
  /** held by WhatsApp: the link that sends "YES code" */
  confirm_on_whatsapp?: string;
  code?: string;
  /** held by a deposit: the pay link, and until when it holds */
  pay_deposit?: string;
  hold_until?: string;
  next: string;
}

export interface QuoteLine { title: string; variant: string | null; quantity: number; unit_price: string; total: string }
export interface Quote {
  business: string;
  lines: QuoteLine[];
  subtotal: string;
  delivery: string;
  tax: string;
  aib?: string;
  total: string;
  total_minor: number;
}
export interface Order extends Quote { order_id: string; pay_url: string; next: string }

export type RefusalReason =
  | "not_bookable" | "time_unavailable" | "cannot_hold" | "closed" | "visit_limit" | "time_taken"
  | "not_selling" | "order_refused";

/** A result, not an error: the business can't do this here. refused is words to show the person. */
export interface Refusal { business: string; reason: RefusalReason; refused: string; page?: string; book?: string }

/** "rpc_error" and kind "rpc" came from 0.2's JSON-RPC transport; 0.3 never raises them (kept so 0.2 code compiles). */
export type ErrorCode =
  | "invalid_argument" | "business_not_found" | "service_not_found" | "rate_limited" | "unavailable"
  | "no_answer" | "invalid_code" | "unknown_tool" | "maybe_done" | "internal_error" | "idempotency_conflict"
  | "in_progress" | "invalid_api_key" | "timeout" | "network" | "http_error" | "rpc_error" | "tool_error";

export type ErrorKind = "tool" | "rate_limited" | "rpc" | "http" | "timeout" | "network";

export declare class PerbeneError extends Error {
  constructor(message: string, options: {
    kind: ErrorKind; code?: ErrorCode | null; status?: number | null; retryAfter?: number | null;
    maybeDone?: boolean; idempotencyKey?: string | null;
  });
  /** What to branch on */
  code: ErrorCode;
  kind: ErrorKind;
  status: number | null;
  /** Seconds to wait, when known */
  retryAfter: number | null;
  /** A booking, contact or order may have gone through: send it again with idempotency_key: idempotencyKey */
  maybeDone: boolean;
  idempotencyKey: string | null;
}

export interface McpTool { name: string; title?: string; description?: string; inputSchema: Record<string, any>; annotations?: Record<string, any> }
export interface OpenAITool { type: "function"; function: { name: string; description: string; parameters: Record<string, any> } }
export interface AnthropicTool { name: string; description: string; input_schema: Record<string, any> }

export interface PerbeneOptions {
  baseUrl?: string;
  /** Test mode: made-up businesses, nothing sent or charged */
  test?: boolean;
  /** A free developer key: your app's own rate limits. Defaults to process.env.PERBENE_API_KEY */
  apiKey?: string;
  /** Seconds, 30 by default */
  timeout?: number;
}

export declare class Perbene {
  constructor(options?: PerbeneOptions);
  baseUrl: string;
  timeout: number;
  readonly apiKey: string | null;
  call(name: ToolName | string, args?: Record<string, unknown>): Promise<any>;
  tools(format?: "mcp"): Promise<McpTool[]>;
  tools(format: "openai"): Promise<OpenAITool[]>;
  tools(format: "anthropic"): Promise<AnthropicTool[]>;
  findBusinesses(args: FindBusinessesArgs): Promise<FindResult>;
  getBusiness(args: GetBusinessArgs): Promise<Business>;
  askBusiness(args: AskBusinessArgs): Promise<Answer>;
  contactBusiness(args: ContactBusinessArgs): Promise<Contact>;
  businessTimes(args: BusinessTimesArgs): Promise<Times | Refusal>;
  bookBusiness(args: BookBusinessArgs): Promise<Booking | Refusal>;
  quoteOrder(args: QuoteOrderArgs): Promise<Quote | Refusal>;
  placeOrder(args: PlaceOrderArgs): Promise<Order | Refusal>;
}

export default Perbene;
