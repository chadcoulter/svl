#!/usr/bin/env python3
"""Host-service guard tests for proxy_server.py.

Starts the real server on an ephemeral port and checks the pilot controls:
token auth (single token and a tokens file), private-target refusal, the
external audit anchor log, request caps and the anchor rate limit.

Run:  python3 tests/host/test_proxy_guard.py
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
PRODUCT = HERE.parent.parent
PY = sys.executable or "python3"

FAILS = []


def check(name, cond, detail=None):
    if cond:
        print(f"PASS {name}")
    else:
        print(f"FAIL {name}: {detail}")
        FAILS.append(name)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def call(url, method="GET", token=None, body=None, timeout=10):
    req = urllib.request.Request(url, method=method)
    if token:
        req.add_header("X-QMS-Token", token)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, data=data, timeout=timeout) as r:
            raw = r.read()
            try:
                return r.status, json.loads(raw)
            except Exception:
                return r.status, raw.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw.decode("utf-8", "replace")


def start(args, env_extra=None):
    port = free_port()
    env = os.environ.copy()
    env.update(env_extra or {})
    proc = subprocess.Popen(
        [PY, "proxy_server.py", "--port", str(port)] + args,
        cwd=str(PRODUCT), env=env,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    base = f"http://127.0.0.1:{port}"
    for _ in range(100):
        if proc.poll() is not None:
            out = proc.stdout.read() if proc.stdout else ""
            raise RuntimeError(f"server exited: {out}")
        try:
            with urllib.request.urlopen(base + "/qminsky_os.html", timeout=1) as r:
                if r.status in (200, 401):
                    return proc, base
        except urllib.error.HTTPError as e:
            if e.code in (200, 401):
                return proc, base
        except Exception:
            pass
        time.sleep(0.05)
    proc.kill()
    raise RuntimeError("server did not start")


def stop(proc):
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()


def main():
    with tempfile.TemporaryDirectory() as td:
        anchors = Path(td) / "anchors.jsonl"
        tokens = Path(td) / "tokens.txt"
        tokens.write_text("# pilot users\nalice:tok-a\nbob:tok-b\n", encoding="utf-8")

        # --- single-token server, private targets refused -------------------
        proc, base = start(["--token", "secret", "--anchor-file", str(anchors)])
        try:
            code, _ = call(base + "/qminsky_os.html")
            check("html without token is 401", code == 401, code)

            req = urllib.request.Request(base + "/qminsky_os.html?token=secret")
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            opener = urllib.request.build_opener(NoRedirect)
            try:
                r = opener.open(req, timeout=5)
                check("bootstrap redirects", False, f"no redirect: {r.status}")
            except urllib.error.HTTPError as e:
                cookie = e.headers.get("Set-Cookie", "")
                check("bootstrap redirects", e.code == 302 and "qms_token=secret" in cookie, f"{e.code} {cookie}")

            code, _ = call(base + "/proxy?url=http%3A%2F%2F127.0.0.1%3A9%2F")
            check("proxy without token is 403", code == 403, code)
            code, _ = call(base + "/proxy?url=http%3A%2F%2F127.0.0.1%3A9%2F", token="secret")
            check("proxy to private target is refused", code == 403, code)
            code, _ = call(base + "/anchors")
            check("anchors without token is 403", code == 403, code)

            head = "a" * 64
            code, body = call(base + "/anchors", "POST", token="secret", body={"count": 3, "head": head, "key": "k"})
            check("anchor post is accepted", code == 200 and body.get("ok"), f"{code} {body}")
            check("anchor file has one record", anchors.exists() and len(anchors.read_text().splitlines()) == 1)
            rec = json.loads(anchors.read_text().splitlines()[-1])
            check("anchor record echoes count/head", rec["count"] == 3 and rec["head"] == head, rec)
            check("anchor records the token label", rec.get("by") == "default", rec.get("by"))

            code, body = call(base + "/anchors", token="secret")
            check("anchor get returns the pin", code == 200 and body.get("exists") and body["anchor"]["head"] == head, body)

            code, _ = call(base + "/anchors", "POST", token="secret", body={"count": 3, "head": "xyz"})
            check("invalid head is 400", code == 400, code)
            code, _ = call(base + "/anchors", "POST", token="secret", body={"count": -1, "head": head})
            check("negative count is 400", code == 400, code)
        finally:
            stop(proc)

        # --- tokens file: multiple pilot users -----------------------------
        anchors2 = Path(td) / "anchors2.jsonl"
        proc, base = start(["--tokens-file", str(tokens), "--anchor-file", str(anchors2)])
        try:
            code, _ = call(base + "/qminsky_os.html")
            check("tokens-file html without token is 401", code == 401, code)
            code, body = call(base + "/anchors", "POST", token="tok-a", body={"count": 1, "head": "b" * 64})
            check("alice token accepted", code == 200, code)
            code, body = call(base + "/anchors", "POST", token="tok-b", body={"count": 2, "head": "c" * 64})
            check("bob token accepted", code == 200, code)
            code, _ = call(base + "/anchors", "POST", token="nope", body={"count": 3, "head": "d" * 64})
            check("unknown token is 403", code == 403, code)

            lines = [json.loads(x) for x in anchors2.read_text().splitlines()]
            check("labels recorded per token", [x["by"] for x in lines] == ["alice", "bob"], [x["by"] for x in lines])

            # rate limit: 10/min for /anchors; the two above already count.
            codes = []
            for i in range(12):
                c, _ = call(base + "/anchors", "POST", token="tok-a", body={"count": 10 + i, "head": "e" * 64})
                codes.append(c)
            check("anchor rate limit returns 429", 429 in codes and codes.count(200) <= 8, codes)
        finally:
            stop(proc)

    if FAILS:
        print(f"RESULT FAIL ({len(FAILS)}): {', '.join(FAILS)}")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
