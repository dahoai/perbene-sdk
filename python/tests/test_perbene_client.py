"""perbene-py against a stub directory: what each kind of answer becomes."""
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from perbene import TEST_URL, AsyncPerbene, Perbene, PerbeneError, __version__  # noqa: E402

TOOLS = [{"name": "find_businesses", "title": "Find local businesses", "description": "Who serves an address.",
          "annotations": {"readOnlyHint": True},
          "inputSchema": {"type": "object", "properties": {"address": {"type": "string"}}, "required": ["address"]}}]


class Stub:
    """One HTTP server; each test sets `reply` to (status, headers, body, delay) and reads `seen`."""

    def __init__(self):
        self.reply, self.seen = (200, {}, "{}", 0), []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                stub.seen.append({"body": body, "ua": self.headers.get("User-Agent"),
                                  "auth": self.headers.get("Authorization")})
                status, headers, text, delay = stub.reply
                time.sleep(delay)
                if status == "drop":  # headers promise more than is sent, then the connection closes
                    self.send_response(200)
                    self.send_header("Content-Length", "500")
                    self.end_headers()
                    self.wfile.write(b'{"jsonrpc": "2.0"')
                    return
                self.send_response(status)
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(text.encode())

            def log_message(self, *args):
                pass

        class Server(ThreadingHTTPServer):
            def handle_error(self, request, client_address):  # a client that timed out and hung up
                pass

        self.server = Server(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/directory/mcp"

    def result(self, result):
        self.reply = (200, {"Content-Type": "application/json"},
                      json.dumps({"jsonrpc": "2.0", "id": 1, "result": result}), 0)

    def text(self, text, error=False):
        self.result({"content": [{"type": "text", "text": text}], "isError": error})

    def structured(self, out):
        self.result({"content": [{"type": "text", "text": json.dumps(out)}], "isError": False,
                     "structuredContent": out})

    def failed(self, code, message, **extra):
        self.result({"content": [{"type": "text", "text": message}], "isError": True,
                     "structuredContent": {"error": {"code": code, "message": message, **extra}}})


@pytest.fixture
def stub():
    s = Stub()
    yield s
    s.server.shutdown()


def test_a_tool_sends_one_json_rpc_call_and_returns_the_parsed_json(stub):
    stub.text(json.dumps({"serving": [{"slug": "acme"}]}))
    out = Perbene(stub.url).find_businesses("Brampton, ON", type="plumbing")
    assert out == {"serving": [{"slug": "acme"}]}
    sent = stub.seen[0]
    assert sent["ua"] == f"perbene-py/{__version__}"
    assert sent["body"]["method"] == "tools/call" and sent["body"]["jsonrpc"] == "2.0"
    assert sent["body"]["params"] == {"name": "find_businesses",
                                      "arguments": {"address": "Brampton, ON", "type": "plumbing"}}  # no None sent


def test_words_come_back_as_text(stub):
    stub.text("Yes, we fix leaks on Saturdays.")
    assert Perbene(stub.url).ask_business("acme", "Saturdays?") == "Yes, we fix leaks on Saturdays."


def test_a_refusal_is_a_result_not_an_error(stub):
    stub.text(json.dumps({"business": "Acme", "refused": "Not taking bookings right now.", "book": "https://x"}))
    out = Perbene(stub.url).book_business("acme", "s1", "2026-12-12T09:00:00-05:00", "Ana", "+14165550100")
    assert out["refused"] and "status" not in out


def test_a_tool_error_raises_in_the_servers_words(stub):
    stub.text("No listed business with that slug: use find_businesses first.", error=True)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("nope")
    assert caught.value.kind == "tool" and "find_businesses first" in str(caught.value)


def test_429_says_how_long_to_wait(stub):
    stub.reply = (429, {"Retry-After": "42"}, json.dumps({"error": {"type": "RateLimitExceeded", "message": "x",
                                                                    "retry-after": 42}}), 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("acme")
    assert (caught.value.kind, caught.value.status, caught.value.retry_after) == ("rate_limited", 429, 42)
    assert len(stub.seen) == 1  # never retried


def test_an_html_502_is_an_http_error_and_a_booking_may_have_gone_through(stub):
    stub.reply = (502, {"Content-Type": "text/html"}, "<html>Bad gateway</html>", 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business("acme", "s1", "2026-12-12T09:00:00-05:00", "Ana", "+14165550100")
    assert (caught.value.kind, caught.value.status, caught.value.maybe_done) == ("http", 502, True)
    assert "may have gone through" in str(caught.value)


def test_a_json_rpc_error_is_rpc(stub):
    stub.reply = (400, {}, json.dumps({"jsonrpc": "2.0", "id": None,
                                       "error": {"code": -32700, "message": "Parse error"}}), 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("acme")
    assert (caught.value.kind, str(caught.value)) == ("rpc", "Parse error")


def test_a_timeout_on_a_read_is_plain_and_on_a_booking_says_it_may_have_gone_through(stub):
    stub.text("{}")
    stub.reply = (*stub.reply[:3], 0.5)
    with pytest.raises(PerbeneError) as read:
        Perbene(stub.url, timeout=0.1).get_business("acme")
    assert read.value.kind == "timeout" and not read.value.maybe_done
    with pytest.raises(PerbeneError) as booking:
        Perbene(stub.url, timeout=0.1).book_business("acme", "s1", "2026-12-12T09:00:00-05:00", "Ana", "+1416")
    assert booking.value.kind == "timeout" and booking.value.maybe_done
    assert "may have gone through" in str(booking.value)


def test_unreachable_is_network():
    with pytest.raises(PerbeneError) as caught:
        Perbene("http://127.0.0.1:9/directory/mcp", timeout=2).get_business("acme")
    assert caught.value.kind == "network"


def test_tools_in_three_shapes(stub):
    stub.result({"tools": TOOLS})
    pb = Perbene(stub.url)
    assert pb.tools() == TOOLS
    assert pb.tools("openai") == [{"type": "function", "function": {
        "name": "find_businesses", "description": "Who serves an address.", "parameters": TOOLS[0]["inputSchema"]}}]
    assert pb.tools("anthropic") == [{"name": "find_businesses", "description": "Who serves an address.",
                                      "input_schema": TOOLS[0]["inputSchema"]}]
    assert stub.seen[0]["body"]["method"] == "tools/list"
    with pytest.raises(ValueError):
        pb.tools("gemini")


def test_call_runs_a_models_function_call(stub):
    stub.text(json.dumps({"slug": "acme"}))
    assert Perbene(stub.url).call("get_business", {"slug": "acme"}) == {"slug": "acme"}
    assert stub.seen[0]["body"]["params"] == {"name": "get_business", "arguments": {"slug": "acme"}}


def test_a_connection_that_drops_mid_answer_is_network_and_a_booking_may_have_gone_through(stub):
    stub.reply = ("drop", {}, "", 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business("acme", "s1", "2026-12-12T09:00:00-05:00", "Ana", "+14165550100")
    assert caught.value.kind == "network" and caught.value.maybe_done


def test_the_apps_own_json_500_is_http_not_rpc_and_a_booking_may_have_gone_through(stub):
    stub.reply = (500, {"Content-Type": "application/json"},
                  json.dumps({"error": {"type": "InternalError", "message": "An unexpected error occurred"}}), 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business("acme", "s1", "2026-12-12T09:00:00-05:00", "Ana", "+14165550100")
    assert (caught.value.kind, caught.value.status, caught.value.maybe_done) == ("http", 500, True)
    stub.reply = (404, {}, json.dumps({"error": {"message": "Not found"}}), 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("acme")
    assert (caught.value.kind, caught.value.maybe_done) == ("http", False)


def test_retry_after_zero_stays_zero(stub):
    stub.reply = (429, {"Retry-After": "0"}, "{}", 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("acme")
    assert caught.value.retry_after == 0


BOOKING = ("acme", "s1", "2026-12-12T09:00:00-05:00", "Ana", "+14165550100")


def test_a_structured_result_is_returned_as_is(stub):
    stub.structured({"business": "Acme", "reason": "time_taken", "refused": "That time was just taken."})
    out = Perbene(stub.url).book_business(*BOOKING)
    assert out["reason"] == "time_taken"


def test_an_error_carries_the_directorys_code_and_wait(stub):
    stub.failed("rate_limited", "Too many bookings from here: try again in 3 minutes.", retry_after=125)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).book_business(*BOOKING)
    assert (caught.value.code, caught.value.retry_after, caught.value.kind) == ("rate_limited", 125, "tool")
    stub.failed("business_not_found", "No listed business with that slug.")
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url).get_business("nope")
    assert caught.value.code == "business_not_found" and not caught.value.maybe_done


def test_every_action_goes_with_an_idempotency_key_that_a_retry_reuses(stub):
    stub.failed("maybe_done", "That failed partway and may have gone through.")
    pb = Perbene(stub.url)
    with pytest.raises(PerbeneError) as caught:
        pb.book_business(*BOOKING)
    sent = stub.seen[0]["body"]["params"]["arguments"]["idempotency_key"]
    assert caught.value.maybe_done and caught.value.idempotency_key == sent and len(sent) == 36
    stub.structured({"status": "held"})
    pb.book_business(*BOOKING, idempotency_key=caught.value.idempotency_key)
    assert stub.seen[1]["body"]["params"]["arguments"]["idempotency_key"] == sent
    pb.get_business("acme")  # reads never carry one
    assert "idempotency_key" not in stub.seen[2]["body"]["params"]["arguments"]


def test_a_timeout_on_an_action_hands_back_its_key(stub):
    stub.text("{}")
    stub.reply = (*stub.reply[:3], 0.5)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url, timeout=0.1).place_order("acme", [{"title": "Bread"}], 800, "ana@example.com")
    assert caught.value.code == "timeout" and caught.value.maybe_done
    assert caught.value.idempotency_key == stub.seen[0]["body"]["params"]["arguments"]["idempotency_key"]


def test_an_api_key_is_sent_as_a_bearer_and_never_shown(stub, monkeypatch):
    stub.structured({"slug": "acme"})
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
    stub.reply = (401, {}, json.dumps({"jsonrpc": "2.0", "id": None,
                                       "error": {"code": -32001, "message": "That API key is wrong or revoked."}}), 0)
    with pytest.raises(PerbeneError) as caught:
        Perbene(stub.url, api_key="pbd_wrong").get_business("acme")
    assert (caught.value.code, caught.value.status) == ("invalid_api_key", 401)


def test_test_mode_is_its_own_endpoint():
    assert Perbene(test=True).base_url == TEST_URL and Perbene().base_url != TEST_URL
    assert Perbene("http://x", test=True).base_url == "http://x"


def test_the_async_client_awaits_the_same_calls(stub):
    import asyncio
    stub.structured({"serving": []})

    async def run():
        pb = AsyncPerbene(stub.url, api_key="pbd_secret")
        found = await pb.find_businesses("Brampton, ON")
        with pytest.raises(PerbeneError):
            stub.failed("invalid_code", "That code is wrong.")
            await pb.contact_business("acme", "Leak", "Ana", "+14165550100", code="1")
        return found
    assert asyncio.run(run()) == {"serving": []}
    assert stub.seen[0]["auth"] == "Bearer pbd_secret"
    assert stub.seen[1]["body"]["params"]["arguments"]["idempotency_key"]
