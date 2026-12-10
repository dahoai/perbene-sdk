"""Perbene: find local service businesses, see their real free times and book them, from your own app.

A thin client for Perbene's public directory API (https://github.com/dahoai/perbene-sdk): plain REST at
https://api.perbene.ai/directory/v1, no dependencies, a key optional. Every tool the directory has is a method here; `tools()` and `call()` hand them to
your own model's function calling. `Perbene(test=True)` talks to test mode: made-up businesses, nothing sent.
"""
from __future__ import annotations

import asyncio
import http.client
import json
import os
import socket
import urllib.error
import urllib.request
import urllib.parse
import uuid
from typing import Any, Optional

from .types import (
    Answer, Booking, BookingResult, Business, BusinessRow, Contact, FindResult, Order, OrderResult, Product, Quote,
    QuoteResult, Refusal, RefusalReason, Service, Times, TimesResult,
)

__version__ = "0.3.0"
__all__ = ["Perbene", "AsyncPerbene", "PerbeneError", "TOOL_NAMES", "DEFAULT_URL", "TEST_URL", "__version__",
           "Answer", "Booking", "BookingResult", "Business", "BusinessRow", "Contact", "FindResult", "Order",
           "OrderResult", "Product", "Quote", "QuoteResult", "Refusal", "RefusalReason", "Service", "Times",
           "TimesResult"]

DEFAULT_URL = "https://api.perbene.ai/directory/v1"
TEST_URL = "https://api.perbene.ai/directory/v1/test"
# The directory's tools, one method each, and the REST route each one is. tests/test_perbene_packages.py in the
# Perbene repo checks the names, every method's arguments and every route against the server.
ROUTES = {
    "find_businesses": ("GET", "/businesses"),
    "get_business": ("GET", "/businesses/{slug}"),
    "ask_business": ("POST", "/businesses/{slug}/ask"),
    "contact_business": ("POST", "/businesses/{slug}/contact"),
    "business_times": ("GET", "/businesses/{slug}/times"),
    "book_business": ("POST", "/businesses/{slug}/bookings"),
    "quote_order": ("POST", "/businesses/{slug}/quotes"),
    "place_order": ("POST", "/businesses/{slug}/orders"),
}
TOOL_NAMES = tuple(ROUTES)
# Calls that do something for the person. Each is sent with an idempotency key (yours, or a fresh UUID), so
# sending it again with error.idempotency_key returns the first answer instead of acting twice.
_ACTS = frozenset({"contact_business", "book_business", "place_order"})
_FORMATS = ("mcp", "openai", "anthropic")


class PerbeneError(Exception):
    """A call that didn't give a result.

    `code` is what to branch on: the directory's own code ("business_not_found", "invalid_argument",
    "rate_limited", "maybe_done"... the README lists them all), or "invalid_api_key", "unknown_tool", "timeout",
    "network" or "http_error" when the call didn't get that far. `retry_after` is seconds to wait, when known.
    `maybe_done` is True when an action (book_business, contact_business, place_order) may have gone through:
    send it again with `idempotency_key=error.idempotency_key` and you get its first answer, never a second
    booking. `kind` is the older, coarser grouping (tool, rate_limited, http, timeout, network).
    """

    def __init__(self, message: str, *, kind: str, code: Optional[str] = None, status: Optional[int] = None,
                 retry_after: Optional[int] = None, maybe_done: bool = False, idempotency_key: Optional[str] = None):
        super().__init__(message)
        self.kind, self.status, self.retry_after, self.maybe_done = kind, status, retry_after, maybe_done
        self.code = code or {"tool": "tool_error", "http": "http_error"}.get(kind, kind)
        self.idempotency_key = idempotency_key


def _seconds(value: Any) -> Optional[int]:
    try:
        return max(0, int(float(value)))
    except (TypeError, ValueError):
        return None


def _payload(text: str) -> Any:
    try:
        return json.loads(text)
    except ValueError:
        return text


def _arguments(name: str, arguments: Optional[dict]) -> dict:
    out = {k: v for k, v in (arguments or {}).items() if v is not None}
    if name in _ACTS and not out.get("idempotency_key"):
        out["idempotency_key"] = str(uuid.uuid4())
    return out


def _error(data: Any) -> dict:
    """The {"error": {...}} of an answer, or {}."""
    error = data.get("error") if isinstance(data, dict) else None
    return error if isinstance(error, dict) else {}


class Perbene:
    """A client for the Perbene directory.

    >>> pb = Perbene()                  # live; Perbene(test=True) for test mode
    >>> found = pb.find_businesses("Brampton, ON", type="plumbing")

    Results are the directory's own JSON as dicts (their shapes are in perbene.types). A refusal (a dict with
    "reason" and "refused") is a result, not an error: check "refused" in the answer. `api_key` (or the
    PERBENE_API_KEY environment variable) gives your app its own rate limits. Server-side only: the API doesn't
    accept calls from browsers.
    """

    def __init__(self, base_url: Optional[str] = None, *, test: bool = False, api_key: Optional[str] = None,
                 timeout: float = 30.0):
        base_url = (base_url or (TEST_URL if test else DEFAULT_URL)).rstrip("/")
        # 0.2 spoke JSON-RPC to /directory/mcp; the same address now means the same directory over REST.
        self.base_url = base_url.replace("/directory/mcp", "/directory/v1")
        self.api_key = api_key if api_key is not None else os.environ.get("PERBENE_API_KEY") or None
        self.timeout = timeout

    def __repr__(self) -> str:  # never the key
        return f"Perbene({self.base_url!r}, api_key={'set' if self.api_key else None})"

    # ── the raw calls ─────────────────────────────────────────────────────────────────────────────────

    def _http(self, method: str, path: str, *, query: Optional[dict] = None, body: Optional[dict] = None,
              acts: bool = False, key: Optional[str] = None) -> Any:
        url = self.base_url + path + ("?" + urllib.parse.urlencode(query) if query else "")
        headers = {"Accept": "application/json", "User-Agent": f"perbene-py/{__version__}"}
        data = None
        if body is not None:
            data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        if key:
            headers["Idempotency-Key"] = key
        request = urllib.request.Request(url, data=data, method=method, headers=headers)
        unsure = (" It may have gone through: send it again with the same idempotency_key to get its answer."
                  if acts else "")

        def fail(message: str, kind: str, **kw: Any) -> PerbeneError:
            return PerbeneError(message, kind=kind, idempotency_key=key, **kw)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            data_ = _payload(exc.read().decode("utf-8", "replace"))
            error = _error(data_)
            code, said = error.get("code"), str(error.get("message") or "")
            after = _seconds(exc.headers.get("Retry-After")) if exc.headers else None
            if after is None:
                after = _seconds(error.get("retry_after", error.get("retry-after")))
            if exc.code == 429:
                after = 60 if after is None else after
                kind = "tool" if code == "rate_limited" else "rate_limited"
                raise fail(said or f"Too many requests: wait {after} seconds.", kind, code="rate_limited",
                           status=429, retry_after=after) from None
            if exc.code == 401:
                raise fail(said or "That API key is wrong or revoked.", "http", code="invalid_api_key",
                           status=401) from None
            if code:  # the directory's own answer, with its code
                raise fail(said or "The call failed.", "tool", code=str(code), status=exc.code, retry_after=after,
                           maybe_done=code == "maybe_done") from None
            raise fail(f"Perbene answered HTTP {exc.code}{': ' + said if said else ''}.{unsure}", "http",
                       status=exc.code, maybe_done=acts and exc.code >= 500) from None
        except (TimeoutError, socket.timeout):
            raise fail(f"No answer within {self.timeout:g} seconds.{unsure}", "timeout", maybe_done=acts) from None
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, (TimeoutError, socket.timeout)):
                raise fail(f"No answer within {self.timeout:g} seconds.{unsure}", "timeout",
                           maybe_done=acts) from None
            raise fail(f"Couldn't reach Perbene: {exc.reason}.{unsure}", "network", maybe_done=acts) from None
        except (OSError, http.client.HTTPException) as exc:  # the connection dropped while reading the answer
            raise fail(f"The connection to Perbene broke: {exc!r}.{unsure}", "network", maybe_done=acts) from None
        answer = _payload(raw.decode("utf-8", "replace"))
        if not isinstance(answer, dict):
            raise fail("Perbene's answer wasn't JSON.", "http", status=200)
        return answer

    def call(self, name: str, arguments: Optional[dict] = None) -> Any:
        """Run one tool by name, as a model's function call names it."""
        if name not in ROUTES:
            raise PerbeneError(f"Unknown tool {name}.", kind="tool", code="unknown_tool")
        args = _arguments(name, arguments)
        key = args.pop("idempotency_key", None)
        method, path = ROUTES[name]
        if "{slug}" in path:
            path = path.replace("{slug}", urllib.parse.quote(str(args.pop("slug", "")), safe=""))
        if method == "GET":
            return self._http(method, path, query={k: str(v) for k, v in args.items()})
        return self._http(method, path, body=args, acts=name in _ACTS, key=key)

    def tools(self, format: str = "mcp") -> list[dict]:
        """The directory's tools, read live: "mcp" as served, or ready for "openai" or "anthropic" tool use."""
        if format not in _FORMATS:
            raise ValueError(f"format is one of {', '.join(_FORMATS)}")
        tools = self._http("GET", "/tools").get("tools") or []
        if format == "openai":
            return [{"type": "function", "function": {"name": t["name"], "description": t.get("description", ""),
                                                       "parameters": t.get("inputSchema") or {"type": "object"}}}
                    for t in tools]
        if format == "anthropic":
            return [{"name": t["name"], "description": t.get("description", ""),
                     "input_schema": t.get("inputSchema") or {"type": "object"}} for t in tools]
        return tools

    # ── one method per tool ───────────────────────────────────────────────────────────────────────────

    def find_businesses(self, address: str, *, type: Optional[str] = None, sort: Optional[str] = None) -> FindResult:
        """Who serves an address, town or postal code; bookable businesses first, by Perbene score.
        sort: best (default), soonest, nearest, cheapest, best_rated or fastest_reply."""
        return self.call("find_businesses", {"address": address, "type": type, "sort": sort})

    def get_business(self, slug: str) -> Business:
        """One business: services (with their ids), prices, hours in its own zone, contact and page link."""
        return self.call("get_business", {"slug": slug})

    def ask_business(self, slug: str, question: str, *, conversation_id: Optional[str] = None) -> Answer:
        """Ask a business a question and get its answer. Nothing is passed on for it to act on."""
        return self.call("ask_business", {"slug": slug, "question": question, "conversation_id": conversation_id})

    def contact_business(self, slug: str, message: str, name: str, phone: str, *, email: Optional[str] = None,
                         language: Optional[str] = None, code: Optional[str] = None,
                         idempotency_key: Optional[str] = None) -> Contact:
        """Pass the person's request on. The first call texts them a code; call again with `code` to send it."""
        return self.call("contact_business", {"slug": slug, "message": message, "name": name, "phone": phone,
                                              "email": email, "language": language, "code": code,
                                              "idempotency_key": idempotency_key})

    def business_times(self, slug: str, service_id: str, *, day: Optional[str] = None) -> TimesResult:
        """Free start times of one service, from the business's live calendar (day: YYYY-MM-DD, its zone)."""
        return self.call("business_times", {"slug": slug, "service_id": service_id, "day": day})

    def book_business(self, slug: str, service_id: str, start: str, name: str, phone: str, *,
                      email: Optional[str] = None, from_rank: Optional[int] = None,
                      idempotency_key: Optional[str] = None) -> BookingResult:
        """Hold a time for the person. It is confirmed when they reply YES to the text (or send the WhatsApp
        message, or pay the deposit) that the result describes; tell them so."""
        return self.call("book_business", {"slug": slug, "service_id": service_id, "start": start, "name": name,
                                           "phone": phone, "email": email, "from_rank": from_rank,
                                           "idempotency_key": idempotency_key})

    def quote_order(self, slug: str, items: list, *, delivery: Optional[dict] = None,
                    buyer: Optional[dict] = None) -> QuoteResult:
        """Price an order from the business's catalog: lines, delivery, tax and total_minor."""
        return self.call("quote_order", {"slug": slug, "items": items, "delivery": delivery, "buyer": buyer})

    def place_order(self, slug: str, items: list, expected_total_minor: int, contact: str, *,
                    delivery: Optional[dict] = None, buyer: Optional[dict] = None, name: Optional[str] = None,
                    note: Optional[str] = None, idempotency_key: Optional[str] = None) -> OrderResult:
        """Place the order the person confirmed; returns the pay link to give them exactly."""
        return self.call("place_order", {"slug": slug, "items": items, "expected_total_minor": expected_total_minor,
                                         "contact": contact, "delivery": delivery, "buyer": buyer, "name": name,
                                         "note": note, "idempotency_key": idempotency_key})


class AsyncPerbene:
    """Perbene for asyncio: the same methods, awaited. Each call runs the standard-library request in a worker
    thread (asyncio.to_thread), so there is still nothing to install.

    >>> pb = AsyncPerbene()
    >>> found = await pb.find_businesses("Brampton, ON")
    """
    # ponytail: a cancelled task stops waiting but its request finishes in its thread (up to `timeout`); an
    # httpx transport would cancel it, worth adding when someone needs thousands of calls at once.

    def __init__(self, base_url: Optional[str] = None, *, test: bool = False, api_key: Optional[str] = None,
                 timeout: float = 30.0):
        self._sync = Perbene(base_url, test=test, api_key=api_key, timeout=timeout)

    base_url = property(lambda self: self._sync.base_url)
    api_key = property(lambda self: self._sync.api_key)
    timeout = property(lambda self: self._sync.timeout)

    def __repr__(self) -> str:
        return "Async" + repr(self._sync)

    async def call(self, name: str, arguments: Optional[dict] = None) -> Any:
        """Run one tool by name, as a model's function call names it."""
        return await asyncio.to_thread(self._sync.call, name, arguments)

    async def tools(self, format: str = "mcp") -> list[dict]:
        """The directory's tools, read live: "mcp" as served, or ready for "openai" or "anthropic" tool use."""
        return await asyncio.to_thread(self._sync.tools, format)

    async def find_businesses(self, address: str, *, type: Optional[str] = None,
                              sort: Optional[str] = None) -> FindResult:
        return await self.call("find_businesses", {"address": address, "type": type, "sort": sort})

    async def get_business(self, slug: str) -> Business:
        return await self.call("get_business", {"slug": slug})

    async def ask_business(self, slug: str, question: str, *, conversation_id: Optional[str] = None) -> Answer:
        return await self.call("ask_business", {"slug": slug, "question": question,
                                                "conversation_id": conversation_id})

    async def contact_business(self, slug: str, message: str, name: str, phone: str, *,
                               email: Optional[str] = None, language: Optional[str] = None,
                               code: Optional[str] = None, idempotency_key: Optional[str] = None) -> Contact:
        return await self.call("contact_business", {"slug": slug, "message": message, "name": name, "phone": phone,
                                                    "email": email, "language": language, "code": code,
                                                    "idempotency_key": idempotency_key})

    async def business_times(self, slug: str, service_id: str, *, day: Optional[str] = None) -> TimesResult:
        return await self.call("business_times", {"slug": slug, "service_id": service_id, "day": day})

    async def book_business(self, slug: str, service_id: str, start: str, name: str, phone: str, *,
                            email: Optional[str] = None, from_rank: Optional[int] = None,
                            idempotency_key: Optional[str] = None) -> BookingResult:
        return await self.call("book_business", {"slug": slug, "service_id": service_id, "start": start,
                                                 "name": name, "phone": phone, "email": email,
                                                 "from_rank": from_rank, "idempotency_key": idempotency_key})

    async def quote_order(self, slug: str, items: list, *, delivery: Optional[dict] = None,
                          buyer: Optional[dict] = None) -> QuoteResult:
        return await self.call("quote_order", {"slug": slug, "items": items, "delivery": delivery, "buyer": buyer})

    async def place_order(self, slug: str, items: list, expected_total_minor: int, contact: str, *,
                          delivery: Optional[dict] = None, buyer: Optional[dict] = None,
                          name: Optional[str] = None, note: Optional[str] = None,
                          idempotency_key: Optional[str] = None) -> OrderResult:
        return await self.call("place_order", {"slug": slug, "items": items,
                                               "expected_total_minor": expected_total_minor, "contact": contact,
                                               "delivery": delivery, "buyer": buyer, "name": name, "note": note,
                                               "idempotency_key": idempotency_key})
