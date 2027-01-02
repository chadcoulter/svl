"""End-to-end test of the SVL Language Server (svl/lsp_server.py).

The server speaks LSP over stdio.  These tests drive it with a minimal JSON-RPC
client so the real client workflow (initialize -> initialized -> didOpen ->
publishDiagnostics) is exercised.  A reader thread feeds a queue so a single
waiting message can never block the test forever (the server legitimately sends
nothing for some notifications).

Run:  python -m pytest tests/test_lsp_server.py -v
"""

import json
import os
import queue
import subprocess
import sys
import threading
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class MessageReader(threading.Thread):
    """Reads Content-Length-framed JSON-RPC messages from the server's stdout."""

    def __init__(self, stream, err_stream):
        super().__init__(daemon=True)
        self.stream = stream
        self.err_stream = err_stream
        self.messages = queue.Queue()
        self.eof = False

    def _err_tail(self, limit=2000):
        """Best-effort non-blocking tail of the server's stderr."""
        try:
            import fcntl
            import os as _os

            fd = self.err_stream.fileno()
            fl = fcntl.fcntl(fd, fcntl.F_GETFL)
            fcntl.fcntl(fd, fcntl.F_SETFL, fl | _os.O_NONBLOCK)
            chunks = []
            while True:
                try:
                    data = _os.read(fd, 4096)
                except BlockingIOError:
                    break
                if not data:
                    break
                chunks.append(data)
            return b"".join(chunks)[-limit:]
        except Exception:
            return b"<unavailable>"

    def run(self):
        while True:
            headers = {}
            while True:
                line = self.stream.readline()
                if not line:
                    self.eof = True
                    self.messages.put(None)
                    return
                line = line.rstrip(b"\r\n").decode("ascii", "replace")
                if line == "":
                    break
                key, _, value = line.partition(":")
                headers[key.strip().lower()] = value.strip()
            body = self.stream.read(int(headers["content-length"]))
            self.messages.put(json.loads(body))

    def get(self, timeout):
        return self.messages.get(timeout=timeout)


class TestLanguageServer(unittest.TestCase):
    def setUp(self):
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "svl.lsp_server"],
            cwd=ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self.reader = MessageReader(self.proc.stdout, self.proc.stderr)
        self.reader.start()
        self.msg_id = 0

    def tearDown(self):
        if self.proc.poll() is None:
            try:
                self._send({"jsonrpc": "2.0", "id": self._next_id(), "method": "shutdown"})
                self._send({"jsonrpc": "2.0", "method": "exit"})
            except Exception:
                pass
            try:
                self.proc.wait(timeout=5)
            except Exception:
                self.proc.kill()

    def _next_id(self):
        self.msg_id += 1
        return self.msg_id

    def _send(self, payload):
        body = json.dumps(payload).encode("utf-8")
        self.proc.stdin.write(
            b"Content-Length: " + str(len(body)).encode() + b"\r\n\r\n" + body
        )
        self.proc.stdin.flush()

    def _read_until(self, predicate, timeout=20.0):
        deadline = time.time() + timeout
        while True:
            remaining = deadline - time.time()
            if remaining <= 0:
                self.fail(
                    "timed out after %.1fs waiting for a matching message; "
                    "last stderr: %r" % (timeout, self.reader._err_tail())
                )
            try:
                msg = self.reader.get(remaining)
            except queue.Empty:
                self.fail("reader died (server exit) before sending a matching message")
            if msg is None:
                self.fail("server closed stdout; stderr: %r" % (self.reader._err_tail(),))
            if predicate(msg):
                return msg

    def _response(self, req_id, timeout=20.0):
        return self._read_until(
            lambda m: m.get("id") == req_id and "method" not in m, timeout=timeout
        )

    def _initialize(self):
        rid = self._next_id()
        self._send(
            {
                "jsonrpc": "2.0",
                "id": rid,
                "method": "initialize",
                "params": {"capabilities": {}},
            }
        )
        resp = self._response(rid)
        self.assertIn("result", resp, resp)
        self._send({"jsonrpc": "2.0", "method": "initialized", "params": {}})
        return resp["result"]

    def _did_open(self, text, name="probe.svl"):
        self._send(
            {
                "jsonrpc": "2.0",
                "method": "textDocument/didOpen",
                "params": {
                    "textDocument": {
                        "uri": "file:///tmp/" + name,
                        "languageId": "svl",
                        "version": 1,
                        "text": text,
                    }
                },
            }
        )

    def test_initialize_reports_capabilities(self):
        caps = self._initialize()
        self.assertEqual(caps["serverInfo"]["name"], "svl-lsp")
        capabilities = caps["capabilities"]
        for key in ("completionProvider", "hoverProvider", "definitionProvider"):
            self.assertIn(key, capabilities, key)
        self.assertIn("textDocumentSync", capabilities)

    def test_parse_error_is_published_as_diagnostic(self):
        self._initialize()
        self._did_open("module m { func main() type int { let x = } }")
        msg = self._read_until(
            lambda m: m.get("method") == "textDocument/publishDiagnostics",
            timeout=20.0,
        )
        diags = msg["params"]["diagnostics"]
        self.assertTrue(any("Parse error" in d["message"] for d in diags), diags)
        bad = next(d for d in diags if "Parse error" in d["message"])
        self.assertGreaterEqual(bad["range"]["start"]["line"], 0)


if __name__ == "__main__":
    unittest.main()