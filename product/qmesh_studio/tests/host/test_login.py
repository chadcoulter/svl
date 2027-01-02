#!/usr/bin/env python3
"""Username/password login, session cookies, logout, and rate limits.

Exercises the real CLI and the real proxy server: /login with a scrypt password
hash, the HttpOnly session cookie, protected host services behind that cookie,
logout, token-only accounts, disabled accounts, and repeated-failure throttling.

Run:  python3 tests/host/test_login.py
"""
from __future__ import annotations

import json
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from test_accounts import FAILS, call, check, cli, start, stop  # noqa: E402


def jbody(body):
    return body if isinstance(body, dict) else {}


def main():
    with tempfile.TemporaryDirectory() as td:
        accounts = Path(td) / "accounts.json"
        usage = Path(td) / "usage.jsonl"
        anchors = Path(td) / "anchors.jsonl"

        cli("--file", str(accounts), "init")
        out = cli("--file", str(accounts), "add", "--label", "alice",
                  "--password", "alice pass 123")
        alice_tok = next(line.split("token: ", 1)[1].strip()
                         for line in out.splitlines() if line.startswith("token: "))
        cli("--file", str(accounts), "add", "--label", "bob", "--token", "bob-token-123")
        cli("--file", str(accounts), "add", "--label", "carol",
            "--token", "carol-token-123", "--password", "carol pass 123")

        server_args = ["--accounts-file", str(accounts),
                       "--usage-file", str(usage), "--anchor-file", str(anchors)]
        proc, base = start(server_args)
        try:
            code, body, _ = call(base + "/whoami")
            check("whoami without a session is unauthenticated in accounts mode",
                  code == 200 and jbody(body).get("authenticated") is False
                  and jbody(body).get("mode") == "accounts", body)

            code, body, _ = call(base + "/qminsky_os.html")
            check("html without a cookie serves the in-OS login gate",
                  code == 200 and 'id="loginGate"' in body, code)

            code, body, _ = call(base + "/login")
            check("GET /login is refused with 405", code == 405, code)

            code, body, _ = call(base + "/login", "POST",
                                 body={"username": "alice", "password": "wrong password"})
            check("login rejects a wrong password", code == 401 and jbody(body).get("ok") is False, body)

            code, body, headers = call(base + "/login", "POST",
                                      body={"username": "alice", "password": "alice pass 123"})
            setc = headers.get("Set-Cookie", "")
            check("login accepts the account password",
                  code == 200 and jbody(body).get("authenticated") is True, body)
            check("login sets an HttpOnly qms_token cookie",
                  "HttpOnly" in setc and "qms_token=" in setc, setc)
            check("login response does not leak the session token",
                  "qms_token" not in json.dumps(body), body)
            cookie = setc.split(";")[0]

            code, body, _ = call(base + "/whoami", cookie=cookie)
            check("session cookie authenticates /whoami",
                  code == 200 and jbody(body).get("authenticated") is True
                  and jbody(body).get("label") == "alice", body)

            code, _, _ = call(base + "/anchors", cookie=cookie)
            check("session cookie reaches a gated host service", code == 200, code)

            code, body, _ = call(base + "/login", "POST",
                                 body={"username": "bob", "password": "whatever"})
            check("token-only account rejects password login", code == 401, body)

            code, body, _ = call(base + "/whoami", token="bob-token-123")
            check("token-only account still works with its token",
                  code == 200 and jbody(body).get("label") == "bob", body)

            cli("--file", str(accounts), "disable", "--label", "carol")
            time.sleep(0.05)
            code, body, _ = call(base + "/login", "POST",
                                 body={"username": "carol", "password": "carol pass 123"})
            check("disabled account cannot log in", code == 401, body)

            cli("--file", str(accounts), "enable", "--label", "carol")
            time.sleep(0.05)
            code, body, _ = call(base + "/login", "POST",
                                 body={"username": "carol", "password": "carol pass 123"})
            check("enabled account can log in", code == 200 and jbody(body).get("authenticated") is True, body)

            # Fresh alice session for logout.
            code, body, headers = call(base + "/login", "POST",
                                      body={"username": "alice", "password": "alice pass 123"})
            cookie = headers.get("Set-Cookie", "").split(";")[0]
            code, body, _ = call(base + "/logout", "POST", cookie=cookie)
            check("logout returns ok", code == 200 and jbody(body).get("ok") is True, body)
            code, body, _ = call(base + "/whoami", cookie=cookie)
            check("whoami after logout is unauthenticated",
                  code == 200 and jbody(body).get("authenticated") is False, body)

            # Rate limiting last: ten failures, then 429.
            codes = []
            for _ in range(11):
                c, _, _ = call(base + "/login", "POST",
                               body={"username": "alice", "password": "wrong password"})
                codes.append(c)
            check("login rate limiting returns 429 after repeated failures",
                  codes[:10] == [401] * 10 and codes[10] == 429, codes)

            stored = json.loads(accounts.read_text())["accounts"]
            alice = next(a for a in stored if a["label"] == "alice")
            check("password is stored only as a scrypt hash",
                  alice.get("password_hash", "").startswith("scrypt$")
                  and "alice pass 123" not in json.dumps(stored),
                  alice.get("password_hash", "")[:24])
            check("token is still stored only as a sha256",
                  len(alice.get("token_sha256", "")) == 64
                  and alice_tok not in json.dumps(stored),
                  len(alice.get("token_sha256", "")))
        finally:
            stop(proc)

    if FAILS:
        print(f"RESULT FAIL ({len(FAILS)}): {', '.join(FAILS)}")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())