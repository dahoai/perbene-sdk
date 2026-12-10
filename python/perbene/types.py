"""The shapes of the directory's results, for type checkers and editors (documented in the README, "Results").

Within a major version a field is never removed, renamed or retyped; new fields can appear, so read the ones you
need and ignore the rest. All are total=False: which keys are always there is in each docstring.
"""
from __future__ import annotations

from typing import List, Literal, Optional, TypedDict, Union


class Rate(TypedDict, total=False):
    rate: Optional[float]  # 0 to 1, None until there is an answer
    of: int


class BusinessRow(TypedDict, total=False):
    """One business in a list. Always: slug, name, type, town, on_perbene, serves, price, page, score."""
    slug: str
    name: str
    type: Optional[str]
    town: Optional[str]
    on_perbene: bool
    serves: List[str]
    price: Optional[str]
    page: str
    score: Optional[int]  # 0 to 100, earned on the bookings Perbene made for it
    kept: Rate
    went_well: Rate
    based_km_away: int
    rating: float
    reviews: int
    from_price: str
    timezone: Optional[str]  # IANA zone, businesses on Perbene
    next_free: Optional[str]  # ISO 8601 with the business's offset
    reply_seconds: Optional[int]
    book: str
    sells: bool


class FindResult(TypedDict, total=False):
    """find_businesses. Always: address, plus either found=False and next, or the lists."""
    found: bool
    next: str
    address: str
    sorted_by: str
    serving: List[BusinessRow]
    based_nearby: List[BusinessRow]
    map: str
    on_perbene: int
    note_supply: str
    note_coverage: str
    note_address: str
    note_type: str


class Service(TypedDict, total=False):
    service_id: str
    name: str
    minutes: int
    price: Optional[str]
    deposit: Optional[str]
    description: str


class Variant(TypedDict, total=False):
    name: str
    sold_out: bool
    price: str


class Product(TypedDict, total=False):
    title: str
    price: str
    description: str
    sold_out: bool
    digital: bool
    variants: List[Variant]


class WebsiteFact(TypedDict, total=False):
    text: str
    source: str


class Business(BusinessRow, total=False):
    """get_business: a row plus hours, highlights and contacts; services when bookable, products when it sells."""
    hours: List[str]
    utc_offset: str
    highlights: List[str]
    phone: str
    email: str
    website: str
    services: List[Service]
    products: List[Product]
    website_facts: List[WebsiteFact]


class Answer(TypedDict, total=False):
    """ask_business. Always: business, answer (None when it only takes messages on its page), page."""
    business: str
    on_perbene: bool
    answer: Optional[str]
    conversation_id: str
    sources: List[str]
    page: str
    next: str


class Contact(TypedDict, total=False):
    """contact_business. Always: business, sent, next. code_sent_to after the first call."""
    business: str
    sent: bool
    code_sent_to: str
    page: str
    next: str


class Times(TypedDict, total=False):
    """business_times. Always: business, service, timezone, utc_offset, times."""
    business: str
    service: str
    timezone: str
    utc_offset: str
    times: List[str]
    next: str


class Booking(TypedDict, total=False):
    """book_business. Always: business, service, start, timezone, status, next. Held until the person confirms:
    confirm_until (a text), confirm_on_whatsapp and code (WhatsApp), or pay_deposit and hold_until (a deposit)."""
    business: str
    service: str
    start: str
    timezone: str
    status: Literal["held", "confirmed"]
    confirm_until: str
    confirm_on_whatsapp: str
    code: str
    pay_deposit: str
    hold_until: str
    next: str


class QuoteLine(TypedDict, total=False):
    title: str
    variant: Optional[str]
    quantity: int
    unit_price: str
    total: str


class Quote(TypedDict, total=False):
    """quote_order. Always: business, lines, subtotal, delivery, tax, total, total_minor."""
    business: str
    lines: List[QuoteLine]
    subtotal: str
    delivery: str
    tax: str
    aib: str
    total: str
    total_minor: int


class Order(Quote, total=False):
    """place_order: the quote plus order_id and pay_url, the link to give the person exactly."""
    order_id: str
    pay_url: str
    next: str


RefusalReason = Literal["not_bookable", "time_unavailable", "cannot_hold", "closed", "visit_limit", "time_taken",
                        "not_selling", "order_refused"]


class Refusal(TypedDict, total=False):
    """A result, not an error: the business can't do this here. Always: business, reason, refused (words to show
    the person). page or book is a link where they can do it themselves."""
    business: str
    reason: RefusalReason
    refused: str
    page: str
    book: str


TimesResult = Union[Times, Refusal]
BookingResult = Union[Booking, Refusal]
QuoteResult = Union[Quote, Refusal]
OrderResult = Union[Order, Refusal]
