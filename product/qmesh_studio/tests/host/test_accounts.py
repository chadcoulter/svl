#!/usr/bin/env python3
"""Per-user accounts and quotas for the QMinSky host services.

Exercises the real CLI (tools/qms_accounts.py) and the real server:
whoami, per-account endpoint quotas, the requests-per-minute quota, disable,
token rotation, and usage rebuilding after a restart.

Run:  python3 tests/host/test_accounts.py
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
CLI = PRODUCT / "tools" / "qms_accounts.py"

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


def call(url, method="GET", token=None, body=None, timeout=10, cookie=None):
    req = urllib.request.Request(url, method=method)
    if token:
        req.add_header("X-QMS-Token", token)
    if cookie:
        req.add_header("Cookie", cookie)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, data=data, timeout=timeout) as r:
            raw = r.read()
            try:
                return r.status, json.loads(raw), dict(r.headers)
            except Exception:
                return r.status, raw.decode("utf-8", "replace"), dict(r.headers)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            payload = json.loads(raw)
        except Exception:
            payload = raw.decode("utf-8", "replace")
        return e.code, payload, dict(e.headers)


def cli(*args):
    r = subprocess.run([PY, str(CLI)] + list(args), capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"cli failed: {r.stdout} {r.stderr}")
    return r.stdout


def start(args):
    port = free_port()
    proc = subprocess.Popen(
        [PY, "proxy_server.py", "--port", str(port)] + args,
        cwd=str(PRODUCT), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    base = f"http://127.0.0.1:{port}"
    for _ in range(120):
        if proc.poll() is not None:
            raise RuntimeError("server exited: " + (proc.stdout.read() if proc.stdout else ""))
        try:
            with urllib.request.urlopen(base + "/whoami", timeout=1) as r:
                if r.status == 200:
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
        accounts = Path(td) / "accounts.json"
        usage = Path(td) / "usage.jsonl"
        anchors = Path(td) / "anchors.jsonl"

        cli("--file", str(accounts), "init")
        out = cli("--file", str(accounts), "add", "--label", "alice",
                  "--requests-per-min", "4", "--anchors-per-hour", "2",
                  "--scans-per-hour", "1", "--proxy-mb-per-day", "1")
        alice_tok = next(line.split("token: ", 1)[1].strip()
                         for line in out.splitlines() if line.startswith("token: "))
        check("cli add prints a token", len(alice_tok) > 20, alice_tok[:8])
        stored = json.loads(accounts.read_text())["accounts"][0]
        check("accounts file stores only the hash",
              stored["token_sha256"] != alice_tok and len(stored["token_sha256"]) == 64, stored.get("token_sha256"))
        check("accounts file is 0600", (accounts.stat().st_mode & 0o777) == 0o600, oct(accounts.stat().st_mode))

        server_args = ["--accounts-file", str(accounts), "--usage-file", str(usage),
                       "--anchor-file", str(anchors)]
        proc, base = start(server_args)
        try:
            code, body, _ = call(base + "/whoami")
            check("whoami without a token is unauthenticated", code == 200 and body.get("authenticated") is False, body)

            code, body, _ = call(base + "/whoami", token=alice_tok)
            check("whoami identifies the account", code == 200 and body.get("account", {}).get("label") == "alice", body)
            check("whoami reports quotas", body.get("account", {}).get("quotas", {}).get("requests_per_min") == 4, body.get("account"))

            code, body, _ = call(base + "/qminsky_os.html")
            check("html without a token is served for the in-OS gate",
                  code == 200 and 'id="loginGate"' in body, code)

            code, _, _ = call(base + "/anchors", token=alice_tok)
            check("anchors GET counts as a request", code == 200, code)
            for i in range(2):
                code, _, _ = call(base + "/anchors", "POST", token=alice_tok,
                                  body={"count": i, "head": "a" * 64})
                check(f"anchor post {i + 1} within quota", code == 200, code)
            code, body, headers = call(base + "/anchors", "POST", token=alice_tok,
                                       body={"count": 9, "head": "b" * 64})
            check("anchors over quota is 429", code == 429, code)
            check("quota response names the scope", body.get("error") == "quota" and body.get("scope") == "anchors_per_hour", body)
            check("quota response carries Retry-After", headers.get("Retry-After") is not None, headers)

            # 3 requests used (GET + 2 POST) of 4/min; two more proxy attempts are fine, the third is not.
            codes = []
            for _ in range(3):
                c, body, _ = call(base + "/proxy?url=http%3A%2F%2F127.0.0.1%3A9%2F", token=alice_tok)
                codes.append((c, body.get("scope") if isinstance(body, dict) else None))
            check("requests-per-minute quota fires", any(c == 429 and s == "requests_per_min" for c, s in codes), codes)

            # disable -> 403, no reset needed (mtime reload)
            cli("--file", str(accounts), "disable", "--label", "alice")
            time.sleep(0.05)
            code, _, _ = call(base + "/anchors", token=alice_tok)
            check("disabled account is rejected", code == 403, code)
            code, body, _ = call(base + "/whoami", token=alice_tok)
            check("whoami reports a disabled account as unauthenticated",
                  code == 200 and body.get("authenticated") is False, body)
            cli("--file", str(accounts), "enable", "--label", "alice")
            time.sleep(0.05)
            code, body, _ = call(base + "/whoami", token=alice_tok)
            check("re-enabled account works again", code == 200 and body.get("authenticated"), code)

            # rotation: old token dies, new token works
            out = cli("--file", str(accounts), "rotate", "--label", "alice")
            new_tok = next(line.split("token: ", 1)[1].strip()
                           for line in out.splitlines() if line.startswith("token: "))
            code, _, _ = call(base + "/anchors", token=alice_tok)
            check("rotated-out token is rejected", code == 403, code)
            code, body, _ = call(base + "/whoami", token=alice_tok)
            check("whoami treats the rotated-out token as unauthenticated",
                  code == 200 and body.get("authenticated") is False, body)
            code, body, _ = call(base + "/whoami", token=new_tok)
            check("rotated-in token works", code == 200 and body.get("account", {}).get("label") == "alice", code)
        finally:
            stop(proc)

        # restart: usage log rebuilds the rolling counters
        proc, base = start(server_args)
        try:
            code, body, _ = call(base + "/whoami", token=new_tok)
            usage_info = body.get("usage", {})
            check("usage survives a restart", code == 200 and usage_info.get("anchors_last_hour") == 2,
                  f"{code} {usage_info}")
        finally:
            stop(proc)

        listing = cli("--file", str(accounts), "list")
        check("cli list shows the account", "alice" in listing and "u_" in listing, listing)

    if FAILS:
        print(f"RESULT FAIL ({len(FAILS)}): {', '.join(FAILS)}")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
