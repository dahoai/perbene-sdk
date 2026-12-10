"""perbene-py against a stub directory: what each kind of answer becomes."""
import json
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from perbene import DEFAULT_URL, TEST_URL, AsyncPerbene, Perbene, PerbeneError, __version__  # noqa: E402

TOOLS = [{"name": "find_businesses", "title": "Find local businesses", "description": "Who serves an address.",
          "annotations": {"readOnlyHint": True},
          "inputSchema": {"type": "object", "properties": {"address": {"type": "string"}}, "required": ["address"]}}]
BOOKING = ("acme", "s1", "2026-12-12T09:00:00-05:00", "Ana", "+14165550100")


class Stub:
    """One HTTP server; each test sets `reply` to (status, headers, body, delay) and reads `seen`."""

    def __init__(self):
        self.reply, self.seen = (200, {}, "{}", 0), []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def _serve(self):
                length = int(self.headers.get("Content-Length") or 0)
                url = urllib.parse.urlsplit(self.path)
                stub.seen.append({"method": self.command, "path": url.path,
                                  "query": dict(urllib.parse.parse_qsl(url.query)),
                                  "body": json.loads(self.rfile.read(length)) if length else None,
                                  "ua": self.headers.get("User-Agent"), "auth": self.headers.get("Authorization"),
                                  "key": self.headers.get("Idempotency-Key")})
                status, headers, text, delay = stub.reply
                time.sleep(delay)
                if status == "drop":  # headers promise more than is sent, then the connection closes
                    self.send_response(200)
                    self.send_header("Content-Length", "500")
                    self.end_headers()
                    self.wfile.write(b'{"status": ')
                    return
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(text.encode())

            do_GET = do_POST = _serve  # noqa: N815

            def log_message(self, *args):
                pass

        class Server(ThreadingHTTPServer):
            def handle_error(self, request, client_address):  # a client that timed out and hung up
                pass

        self.server = Server(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/directory/v1"

    def json(self, out, status=200, headers=None):
        self.reply = (status, {"Content-Type": "application/json", **(headers or {})}, json.dumps(out), 0)

    def failed(self, status, code, message, **extra):
        self.json({"error": {"code": code, "message": message, **extra}}, status)


@pytest.fixture
def stub():
    s = Stub()
    yield s
    s.server.shutdown()


def test_a_read_is_a_get_with_its_arguments_as_the_query(stub):
    stub.json({"serving": [{"slug": "acme"}]})
    out = Perbene(stub.url).find_businesses("Brampton, ON", type="plumbing")
    assert out == {"serving": [{"slug": "acme"}]}
    sent = stub.seen[0]
    assert (sent["method"], sent["path"], sent["body"]) == ("GET", "/directory/v1/businesses", None)
    assert sent["query"] == {"address": "Brampton, ON", "type": "plumbing"}  # no None sent
    assert sent["ua"] == f"perbene-py/{__version__}"


def test_the_slug_goes_in_the_path_and_the_rest_in_a_json_body(stub):
    stub.json({"business": "Acme", "answer": "Yes, on Saturdays."})
    out = Perbene(stub.url).ask_business("acme & co/2", "Saturdays?")
    assert out["answer"] == "Yes, on Saturdays."
    sent = stub.seen[0]
    assert (sent["method"], sent["path"]) == ("POST", "/directory/v1/businesses/acme%20%26%20co%2F2/ask")
    assert sent["body"] == {"question": "Saturdays?"} and sent["key"] is None  # a question is not an act


def test_a_refusal_is_a_result_not_an_error(stub):
    stub.json({"business": "Acme", "reason": "time_taken", "refused": "That time was just taken."})
    out = Perbene(stub.url).book_business(*BOOKING)
    assert out["reason"] == "time_taken" and "status" not in out
    assert stub.seen[0]["path"] == "/directory/v1/businesses/acme/bookings"


def test_an_error_carries_the_directorys_code_status_and_wait(stub):
    stub.failed(429, "rate_limited", "Too many bookings from here: try again in 3 minutes.", retry_after=125)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business(*BOOKING)
    assert (caught.value.code, caught.value.status, caught.value.retry_after) == ("rate_limited", 429, 125)
    assert len(stub.seen) == 1  # never retried
    stub.failed(404, "business_not_found", "No listed business with that slug: use find_businesses first.")
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("nope")
    assert (caught.value.code, caught.value.kind, caught.value.status) == ("business_not_found", "tool", 404)
    assert "find_businesses first" in str(caught.value) and not caught.value.maybe_done


def test_the_proxys_own_429_says_how_long_to_wait(stub):
    stub.json({"error": {"type": "RateLimitExceeded", "message": "x", "retry-after": 42}}, 429, {"Retry-After": "42"})
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("acme")
    assert (caught.value.code, caught.value.kind, caught.value.retry_after) == ("rate_limited", "rate_limited", 42)


def test_retry_after_zero_stays_zero(stub):
    stub.reply = (429, {"Retry-After": "0"}, "{}", 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("acme")
    assert caught.value.retry_after == 0


def test_an_html_502_is_an_http_error_and_a_booking_may_have_gone_through(stub):
    stub.reply = (502, {"Content-Type": "text/html"}, "<html>Bad gateway</html>", 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business(*BOOKING)
    assert (caught.value.code, caught.value.status, caught.value.maybe_done) == ("http_error", 502, True)
    assert "may have gone through" in str(caught.value)


def test_the_apps_own_json_500_without_a_code_is_http(stub):
    stub.json({"error": {"type": "InternalError", "message": "An unexpected error occurred"}}, 500)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business(*BOOKING)
    assert (caught.value.kind, caught.value.status, caught.value.maybe_done) == ("http", 500, True)
    stub.json({"detail": "Not Found"}, 404)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("acme")
    assert (caught.value.kind, caught.value.maybe_done) == ("http", False)


def test_a_timeout_on_a_read_is_plain_and_on_a_booking_says_it_may_have_gone_through(stub):
    stub.json({})
    stub.reply = (*stub.reply[:3], 0.5)
    with pytest.raises(PerbeneError) as read:
        Perbene(stub.url, timeout=0.1).get_business("acme")
    assert read.value.code == "timeout" and not read.value.maybe_done
    with pytest.raises(PerbeneError) as booking:
        Perbene(stub.url, timeout=0.1).book_business(*BOOKING)
    assert booking.value.code == "timeout" and booking.value.maybe_done
    assert "may have gone through" in str(booking.value)


def test_unreachable_is_network():
    with pytest.raises(PerbeneError) as caught:
        Perbene("http://127.0.0.1:9/directory/v1", timeout=2).get_business("acme")
    assert caught.value.code == "network"


def test_a_connection_that_drops_mid_answer_is_network_and_a_booking_may_have_gone_through(stub):
    stub.reply = ("drop", {}, "", 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business(*BOOKING)
    assert caught.value.code == "network" and caught.value.maybe_done


def test_every_action_goes_with_an_idempotency_key_that_a_retry_reuses(stub):
    stub.failed(500, "maybe_done", "That failed partway and may have gone through.")
    pb = Perbene(stub.url)
    with pytest.raises(PerbeneError) as caught:
        pb.book_business(*BOOKING)
    sent = stub.seen[0]["key"]
    assert caught.value.maybe_done and caught.value.idempotency_key == sent and len(sent) == 36
    assert "idempotency_key" not in stub.seen[0]["body"]  # the header carries it
    stub.json({"status": "held"})
    pb.book_business(*BOOKING, idempotency_key=caught.value.idempotency_key)
    assert stub.seen[1]["key"] == sent
    pb.get_business("acme")  # reads never carry one
    assert stub.seen[2]["key"] is None


def test_a_timeout_on_an_action_hands_back_its_key(stub):
    stub.json({})
    stub.reply = (*stub.reply[:3], 0.5)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url, timeout=0.1).place_order("acme", [{"title": "Bread"}], 800, "ana@example.com")
    assert caught.value.code == "timeout" and caught.value.maybe_done
    assert caught.value.idempotency_key == stub.seen[0]["key"]


def test_tools_in_three_shapes(stub):
    stub.json({"tools": TOOLS})
    pb = Perbene(stub.url)
    assert pb.tools() == TOOLS
    assert pb.tools("openai") == [{"type": "function", "function": {
        "name": "find_businesses", "description": "Who serves an address.", "parameters": TOOLS[0]["inputSchema"]}}]
    assert pb.tools("anthropic") == [{"name": "find_businesses", "description": "Who serves an address.",
                                      "input_schema": TOOLS[0]["inputSchema"]}]
    assert (stub.seen[0]["method"], stub.seen[0]["path"]) == ("GET", "/directory/v1/tools")
    with pytest.raises(ValueError):
        pb.tools("gemini")


def test_call_runs_a_models_function_call(stub):
    stub.json({"slug": "acme"})
    pb = Perbene(stub.url)
    assert pb.call("get_business", {"slug": "acme"}) == {"slug": "acme"}
    assert stub.seen[0]["path"] == "/directory/v1/businesses/acme"
    with pytest.raises(PerbeneError) as caught:
        pb.call("delete_everything", {})
    assert caught.value.code == "unknown_tool" and len(stub.seen) == 1


def test_an_api_key_is_sent_as_a_bearer_and_never_shown(stub, monkeypatch):
    stub.json({"slug": "acme"})
    pb = Perbene(stub.url, api_key="pbd_secret")
    pb.get_business("acme")
    assert stub.seen[0]["auth"] == "Bearer pbd_secret" and "pbd_secret" not in repr(pb)
    monkeypatch.setenv("PERBENE_API_KEY", "pbd_fromenv")
    Perbene(stub.url).get_business("acme")
    assert stub.seen[1]["auth"] == "Bearer pbd_fromenv"
    monkeypatch.delenv("PERBENE_API_KEY")
    Perbene(stub.url).get_business("acme")
    assert stub.seen[2]["auth"] is None


def test_a_wrong_key_is_invalid_api_key(stub):
    stub.failed(401, "invalid_api_key", "That API key is wrong or revoked.")
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url, api_key="pbd_wrong").get_business("acme")
    assert (caught.value.code, caught.value.status) == ("invalid_api_key", 401)


def test_test_mode_and_the_old_mcp_addresses():
    assert (Perbene().base_url, Perbene(test=True).base_url) == (DEFAULT_URL, TEST_URL)
    assert DEFAULT_URL.endswith("/directory/v1") and TEST_URL.endswith("/directory/v1/test")
    assert Perbene("http://x/", test=True).base_url == "http://x"
    assert Perbene("https://api.perbene.ai/directory/mcp/test").base_url == TEST_URL  # a 0.2 setting keeps working


def test_the_async_client_awaits_the_same_calls(stub):
    import asyncio
    stub.json({"serving": []})

    async def run():
        pb = AsyncPerbene(stub.url, api_key="pbd_secret")
        found = await pb.find_businesses("Brampton, ON")
        with pytest.raises(PerbeneError):
            stub.failed(400, "invalid_code", "That code is wrong.")
            await pb.contact_business("acme", "Leak", "Ana", "+14165550100", code="1")
        return found
    assert asyncio.run(run()) == {"serving": []}
    assert stub.seen[0]["auth"] == "Bearer pbd_secret"
    assert stub.seen[1]["key"] and stub.seen[1]["path"] == "/directory/v1/businesses/acme/contact"
