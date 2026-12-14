#!/usr/bin/env python3
"""End-to-end workgroup server tests: accounts, join/approve, roles, revoke,
rejoin, CSRF, rate limits, and snapshot persistence across a restart.

Run:  python3 tests/host/test_workgroups.py
"""
from __future__ import annotations

import json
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
SERVER = PRODUCT / "wg_server.py"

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


def call(url, method="GET", body=None, cookie=None, token=None, origin=None,
         timeout=10):
    req = urllib.request.Request(url, method=method)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        req.add_header("Content-Type", "application/json")
    if cookie:
        req.add_header("Cookie", cookie)
    if token:
        req.add_header("X-QMS-Token", token)
    if origin:
        req.add_header("Origin", origin)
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


def start_wg(accounts, db, log):
    port = free_port()
    proc = subprocess.Popen(
        [PY, str(SERVER), "--port", str(port),
         "--accounts-file", str(accounts), "--db", str(db),
         "--verbose"],
        cwd=str(PRODUCT), stdout=log.open("w"), stderr=subprocess.STDOUT, text=True,
    )
    base = f"http://127.0.0.1:{port}"
    for _ in range(120):
        if proc.poll() is not None:
            raise RuntimeError("workgroup server exited: " + log.read_text())
        try:
            code, body, _ = call(base + "/api/wg/health", timeout=1)
            if code == 200 and body.get("ok") is True:
                return proc, base
        except Exception:
            pass
        time.sleep(0.05)
    proc.kill()
    raise RuntimeError("workgroup server did not start: " + log.read_text())


def stop(proc):
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()


def login_full(base, username, password):
    code, body, headers = call(
        base + "/api/wg/login", "POST",
        body={"username": username, "password": password}, origin=base,
    )
    return code, body, headers.get("Set-Cookie", "")


def login(base, username, password):
    code, body, set_cookie = login_full(base, username, password)
    return code, body, set_cookie.split(";")[0]


def main():
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        accounts = td / "accounts.json"
        db = td / "wg.db"
        log = td / "server.log"

        cli("--file", str(accounts), "init")
        cli("--file", str(accounts), "add", "--label", "alice",
            "--password", "alice pass 123")
        cli("--file", str(accounts), "add", "--label", "bob",
            "--password", "bob pass 123")
        cli("--file", str(accounts), "add", "--label", "erin",
            "--password", "erin pass 123", "--token", "erin-token-123")
        cli("--file", str(accounts), "add", "--label", "dave",
            "--token", "dave-token-123")

        proc, base = start_wg(accounts, db, log)
        try:
            code, body, _ = call(base + "/api/wg/health")
            check("health endpoint works", code == 200 and body.get("ok") is True, body)

            code, body, set_cookie = login_full(base, "alice", "alice pass 123")
            cookie = set_cookie.split(";")[0]
            check("alice login works", code == 200 and body.get("authenticated") is True, body)
            check("session cookie is HttpOnly", "HttpOnly" in set_cookie and "wg_session=" in set_cookie, set_cookie)
            ac = cookie

            code, body, _ = login(base, "alice", "wrong password")
            check("wrong password is rejected", code == 401 and body.get("ok") is False, body)

            # Token-only account cannot password-login but works with its token.
            code, body, _ = login(base, "dave", "anything")
            check("token-only account rejects password login", code == 401, body)
            code, body, _ = call(base + "/api/wg/me", token="dave-token-123")
            check("token authentication works", code == 200 and body.get("me", {}).get("label") == "dave", body)

            code, body, _ = call(base + "/api/wg/workgroups", "POST",
                                 {"slug": "alpha", "name": "Alpha"},
                                 cookie=cookie, origin=base)
            check("owner creates a workgroup", code == 201 and body.get("slug") == "alpha", body)
            code, body, _ = call(base + "/api/wg/workgroups", "POST",
                                 {"slug": "alpha", "name": "Duplicate"},
                                 cookie=cookie, origin=base)
            check("duplicate slug is rejected", code == 409, body)
            code, body, _ = call(base + "/api/wg/workgroups", "POST",
                                 {"slug": "Bad_Slug", "name": "Bad"},
                                 cookie=cookie, origin=base)
            check("invalid slug is rejected", code == 400, body)

            code, body, bc = login(base, "bob", "bob pass 123")
            check("bob login works", code == 200 and body.get("authenticated") is True, body)
            code, body, _ = call(base + "/api/wg/join", "POST",
                                 {"slug": "alpha"}, cookie=bc, origin=base)
            check("bob join creates a pending request", code == 200 and body.get("state") == "pending", body)
            bob_conn = body["connection"]["id"]

            code, body, _ = call(base + "/api/wg/workgroups/1/members", cookie=bc)
            check("pending user cannot enumerate the roster", code == 403, body)

            code, body, _ = call(base + "/api/wg/me", cookie=cookie)
            check("owner sees the pending approval", code == 200 and len(body.get("approvals", [])) == 1, body)
            code, body, _ = call(base + "/api/wg/workgroups/1/members", cookie=ac, origin=base)
            check("owner can list active members", code == 200 and len(body.get("connections", [])) == 1, body)
            code, body, _ = call(base + "/api/wg/workgroups/1/members?pending=1", cookie=ac, origin=base)
            check("owner can list pending requests", code == 200 and len(body.get("connections", [])) == 2, body)

            code, body, _ = call(base + f"/api/wg/connections/{bob_conn}/approve", "POST",
                                 cookie=ac, origin=base)
            check("admin/owner approves the request", code == 200 and body.get("connection", {}).get("state") == 1, body)

            code, body, _ = call(base + "/api/wg/me", cookie=bc)
            check("bob is now a member", code == 200 and any(
                w.get("slug") == "alpha" and w.get("my_role") == "member"
                for w in body.get("workgroups", [])), body)
            code, body, _ = call(base + "/api/wg/workgroups/1/members", cookie=bc, origin=base)
            check("member can list the roster", code == 200 and len(body.get("connections", [])) == 2, body)

            # Role changes: only an owner can grant owner, admins cannot.
            code, body, _ = call(base + f"/api/wg/connections/{bob_conn}/role", "POST",
                                 {"role": "owner"}, cookie=bc, origin=base)
            check("member cannot promote to owner", code == 403, body)
            code, body, _ = call(base + f"/api/wg/connections/{bob_conn}/role", "POST",
                                 {"role": "admin"}, cookie=ac, origin=base)
            check("owner promotes bob to admin", code == 200 and body.get("connection", {}).get("role") == 1, body)
            code, body, _ = call(base + f"/api/wg/connections/{bob_conn}/role", "POST",
                                 {"role": "owner"}, cookie=bc, origin=base)
            check("admin cannot promote to owner", code == 403, body)

            # The owner must not be able to remove their own connection: doing so
            # would leave the workgroup without an owner and unapprovable.
            code, body, _ = call(base + "/api/wg/me", cookie=ac)
            check("owner has an active connection", code == 200 and any(
                w.get("slug") == "alpha" and isinstance(w.get("my_conn"), int) for w in body.get("workgroups", [])), body)
            alice_conn = next(w["my_conn"] for w in body["workgroups"] if w["slug"] == "alpha")
            code, body, _ = call(base + f"/api/wg/connections/{alice_conn}/revoke", "POST",
                                 cookie=ac, origin=base)
            check("owner cannot revoke their own connection", code == 409 and "owner" in body.get("error", "").lower(), body)
            code, body, _ = call(base + f"/api/wg/workgroups/1/members", cookie=ac)
            check("blocked owner self-revoke leaves the owner active",
                  code == 200 and any(c["id"] == alice_conn and c["state_name"] == "active"
                                     for c in body.get("connections", [])), body)

            # Self-revoke, then rejoin; the old row must become pending again.
            code, body, _ = call(base + f"/api/wg/connections/{bob_conn}/revoke", "POST",
                                 cookie=bc, origin=base)
            check("member can revoke their own connection", code == 200 and body.get("connection", {}).get("state") == 2, body)
            code, body, _ = call(base + "/api/wg/workgroups/1/members?pending=1", cookie=ac, origin=base)
            check("roster hides revoked connections", code == 200 and len(body.get("connections", [])) == 1, body)
            code, body, _ = call(base + "/api/wg/me", cookie=bc)
            check("revoked member drops out of their workgroups",
                  code == 200 and not any(w.get("slug") == "alpha" for w in body.get("workgroups", [])), body)
            code, body, _ = call(base + "/api/wg/join", "POST",
                                 {"slug": "alpha"}, cookie=bc, origin=base)
            check("revoked member can rejoin as a new pending request",
                  code == 200 and body.get("state") == "pending", body)
            bob_conn2 = body["connection"]["id"]
            code, body, _ = call(base + f"/api/wg/connections/{bob_conn2}/approve", "POST",
                                 cookie=ac, origin=base)
            check("owner approves the rejoin", code == 200 and body.get("connection", {}).get("state") == 1, body)

            # Cross-site cookie mutation is rejected; same-origin is allowed.
            code, body, _ = call(base + "/api/wg/workgroups", "POST",
                                 {"slug": "evil", "name": "Evil"},
                                 cookie=ac, origin="http://evil.example")
            check("cross-origin cookie mutation is rejected", code == 403, body)
            code, body, _ = call(base + "/api/wg/workgroups", "POST",
                                 {"slug": "ok-same-origin", "name": "OK"},
                                 cookie=ac, origin=base)
            check("same-origin cookie mutation is allowed", code == 201, body)

            # Logout invalidates the session.
            code, body, _ = call(base + "/api/wg/logout", "POST", cookie=ac, origin=base)
            check("logout returns ok", code == 200 and body.get("ok") is True, body)
            code, body, _ = call(base + "/api/wg/me", cookie=cookie)
            check("logout invalidates the session", code == 401, body)
        finally:
            stop(proc)

        # Restart: the snapshot must load and preserve membership.
        proc, base = start_wg(accounts, db, log)
        try:
            code, body, ac2 = login(base, "alice", "alice pass 123")
            check("alice login after restart", code == 200, body)
            code, body, _ = call(base + "/api/wg/me", cookie=ac2)
            groups = {w.get("slug"): w for w in body.get("workgroups", [])}
            check("workgroup survives restart", "alpha" in groups, body)
            check("owner role survives restart", groups.get("alpha", {}).get("my_role") == "owner", groups.get("alpha"))
            code, body, _ = call(base + "/api/wg/workgroups/1/members", cookie=ac2)
            check("members survive restart", code == 200 and len(body.get("connections", [])) == 2, body)
        finally:
            stop(proc)

        # Rate limiting is per username+IP and must not block token auth.
        proc, base = start_wg(accounts, db, log)
        try:
            codes = []
            for _ in range(11):
                c, _, _ = login(base, "erin", "wrong password")
                codes.append(c)
            check("repeated password failures get 429",
                  codes[:10] == [401] * 10 and codes[10] == 429, codes)
            code, body, _ = login(base, "erin", "erin pass 123")
            check("password login is blocked during the window", code == 429, body)
            code, body, _ = call(base + "/api/wg/me", token="erin-token-123")
            check("token auth survives the password lockout", code == 200 and body.get("me", {}).get("label") == "erin", body)
        finally:
            stop(proc)

    if FAILS:
        print(f"RESULT FAIL ({len(FAILS)}): {', '.join(FAILS)}")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
