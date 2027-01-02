#!/usr/bin/env python3
"""End-to-end workgroup server tests: accounts, join/approve, roles, revoke,
rejoin, CSRF, rate limits, and snapshot persistence across a restart.

Run:  python3 tests/host/test_workgroups.py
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
    except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as e:
        return 0, {"ok": False, "error": str(e)}, {}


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


def port_open(port):
    s = socket.socket()
    s.settimeout(0.5)
    try:
        s.connect(("127.0.0.1", port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def test_serve_stack(td):
    """`make serve` must run the proxy and the workgroup server together."""
    wg_port, proxy_port = free_port(), free_port()
    accounts = td / "stack_accounts.json"
    db = td / "stack.db"
    cli("--file", str(accounts), "init")
    env = os.environ.copy()
    env["QMS_ACCOUNTS_FILE"] = str(accounts)
    env["QMS_WORKGROUP_DB"] = str(db)
    log = tempfile.TemporaryFile(mode="w+")
    proc = subprocess.Popen(
        [PY, str(PRODUCT / "tools" / "serve_stack.py"),
         "--wg-port", str(wg_port), "--proxy-port", str(proxy_port)],
        cwd=str(PRODUCT), env=env, stdout=log, stderr=subprocess.STDOUT, text=True,
    )
    try:
        deadline = time.time() + 10
        wg_up = proxy_up = False
        while time.time() < deadline and not (wg_up and proxy_up):
            if proc.poll() is not None:
                break
            if not wg_up:
                code, _, _ = call(f"http://127.0.0.1:{wg_port}/wg.html", timeout=1)
                wg_up = code == 200
            if not proxy_up:
                code, _, _ = call(f"http://127.0.0.1:{proxy_port}/qminsky_os.html", timeout=1)
                proxy_up = code == 200
            time.sleep(0.1)
        check("serve stack: workgroup server listens", wg_up)
        check("serve stack: proxy serves the OS", proxy_up)
        if wg_up and proxy_up:
            code, raw, _ = call(f"http://127.0.0.1:{proxy_port}/api/wg/workgroups", timeout=5)
            try:
                body = json.loads(raw) if isinstance(raw, str) else raw
            except Exception:
                body = {}
            check("serve stack: proxy reaches the workgroup API",
                  code == 401 and isinstance(body, dict) and body.get("ok") is False, body)
    finally:
        stop(proc)
        log.seek(0)
        text = log.read()
        if FAILS:
            print("--- serve stack log ---")
            print(text[-2000:])
        time.sleep(0.5)
        check("serve stack: workgroup port closed after shutdown", not port_open(wg_port))
        check("serve stack: proxy port closed after shutdown", not port_open(proxy_port))


def login_full(base, username, password):
    code, body, headers = call(
        base + "/api/wg/login", "POST",
        body={"username": username, "password": password}, origin=base,
    )
    return code, body, headers.get("Set-Cookie", "")


def login(base, username, password):
    code, body, set_cookie = login_full(base, username, password)
    return code, body, set_cookie.split(";")[0]


def test_multi_owner_owner_field(td):
    """When ownership moves, the API's owner field follows the live owner,
    and the last-owner guard still allows the previous owner to step down."""
    accounts = td / "multi_accounts.json"
    db = td / "multi.db"
    log = td / "multi_server.log"
    cli("--file", str(accounts), "init")
    cli("--file", str(accounts), "add", "--label", "alice",
        "--password", "alice pass 123")
    cli("--file", str(accounts), "add", "--label", "bob",
        "--password", "bob pass 123")
    proc, base = start_wg(accounts, db, log)
    try:
        code, body, ac = login(base, "alice", "alice pass 123")
        check("multi: alice login", code == 200, body)
        code, body, _ = call(base + "/api/wg/workgroups", "POST",
                            {"slug": "multi", "name": "Multi"},
                            cookie=ac, origin=base)
        check("multi: alice creates a group", code == 201, body)
        gid = body["workgroup"]["id"]
        code, body, _ = call(base + "/api/wg/me", cookie=ac)
        alice_conn = next(w["my_conn"] for w in body["workgroups"] if w["slug"] == "multi")

        code, body, bc = login(base, "bob", "bob pass 123")
        check("multi: bob login", code == 200, body)
        code, body, _ = call(base + "/api/wg/join", "POST", {"slug": "multi"},
                            cookie=bc, origin=base)
        check("multi: bob joins", code == 200 and body.get("state") == "pending", body)
        bob_conn = body["connection"]["id"]
        code, body, _ = call(base + "/api/wg/me", cookie=ac)
        pconn = body["approvals"][0]["connection"]["id"]
        code, body, _ = call(base + f"/api/wg/connections/{pconn}/approve", "POST",
                            cookie=ac, origin=base)
        check("multi: alice approves bob", code == 200, body)

        # Two owners now; Alice can step down to admin.
        code, body, _ = call(base + f"/api/wg/connections/{bob_conn}/role", "POST",
                            {"role": "owner"}, cookie=ac, origin=base)
        check("multi: alice promotes bob to owner",
              code == 200 and body["connection"]["role"] == 2, body)
        code, body, _ = call(base + f"/api/wg/connections/{alice_conn}/role", "POST",
                            {"role": "admin"}, cookie=ac, origin=base)
        check("multi: alice demotes self while bob is owner",
              code == 200 and body["connection"]["role"] == 1, body)

        code, body, _ = call(base + "/api/wg/me", cookie=ac)
        wg = next(w for w in body["workgroups"] if w["id"] == gid)
        check("multi: alice is admin after stepping down",
              wg["my_role"] == "admin", wg)
        members = call(base + f"/api/wg/workgroups/{gid}/members", cookie=ac)[1]
        bob_user = next(c["user"] for c in members.get("connections", [])
                        if c["user_label"] == "bob" and c["role"] == 2)
        check("multi: API owner follows bob after alice steps down",
              wg["owner"] == bob_user, {"owner": wg["owner"], "bob_user": bob_user})
        check("multi: roster shows bob owner and alice admin",
              any(c["user_label"] == "bob" and c["role"] == 2
                  and c["state_name"] == "active" for c in members.get("connections", []))
              and any(c["user_label"] == "alice" and c["role"] == 1
                      and c["state_name"] == "active" for c in members.get("connections", [])),
              members)

        # Restart: the live owner and roles must survive.
        stop(proc)
        proc, base = start_wg(accounts, db, log)
        code, body, ac2 = login(base, "alice", "alice pass 123")
        check("multi: alice login after restart", code == 200, body)
        code, body, _ = call(base + "/api/wg/me", cookie=ac2)
        wg2 = next(w for w in body["workgroups"] if w["id"] == gid)
        check("multi: alice still admin after restart",
              wg2["my_role"] == "admin", wg2)
        check("multi: owner field still bob after restart",
              wg2["owner"] == bob_user, wg2)
        code, body, bc2 = login(base, "bob", "bob pass 123")
        check("multi: bob login after restart", code == 200, body)
        code, body, _ = call(base + "/api/wg/me", cookie=bc2)
        wg3 = next(w for w in body["workgroups"] if w["id"] == gid)
        check("multi: bob is owner after restart",
              wg3["my_role"] == "owner" and wg3["owner"] == bob_user, wg3)
    finally:
        stop(proc)


def test_last_owner_guard(td):
    """A group must always keep an active owner; the last owner cannot be
    demoted or revoked, and an admin cannot revoke the owner to seize control."""
    accounts = td / "guard_accounts.json"
    db = td / "guard.db"
    log = td / "guard_server.log"
    cli("--file", str(accounts), "init")
    cli("--file", str(accounts), "add", "--label", "alice",
        "--password", "alice pass 123")
    cli("--file", str(accounts), "add", "--label", "bob",
        "--password", "bob pass 123")
    cli("--file", str(accounts), "add", "--label", "erin",
        "--password", "erin pass 123")
    proc, base = start_wg(accounts, db, log)
    try:
        code, body, ac = login(base, "alice", "alice pass 123")
        check("guard: alice login", code == 200 and body.get("authenticated") is True, body)
        code, body, _ = call(base + "/api/wg/workgroups", "POST",
                            {"slug": "guard", "name": "Guard"},
                            cookie=ac, origin=base)
        check("guard: alice creates a group", code == 201, body)
        gid = body["workgroup"]["id"]
        code, body, _ = call(base + "/api/wg/me", cookie=ac)
        alice_conn = next(w["my_conn"] for w in body["workgroups"] if w["slug"] == "guard")
        check("guard: alice is the owner", code == 200 and any(
            w["slug"] == "guard" and w["my_role"] == "owner" for w in body["workgroups"]), body)

        # The sole owner cannot demote themselves.
        code, body, _ = call(base + f"/api/wg/connections/{alice_conn}/role", "POST",
                            {"role": "member"}, cookie=ac, origin=base)
        check("guard: sole owner cannot demote self",
              code == 409 and "last owner" in body.get("error", "").lower(), body)
        code, body, _ = call(base + "/api/wg/me", cookie=ac)
        check("guard: blocked demote leaves alice owner",
              code == 200 and any(w["slug"] == "guard" and w["my_role"] == "owner"
                                  for w in body["workgroups"]), body)

        # Bob joins, Alice approves and promotes Bob to admin.
        code, body, bc = login(base, "bob", "bob pass 123")
        check("guard: bob login", code == 200, body)
        code, body, _ = call(base + "/api/wg/join", "POST", {"slug": "guard"},
                            cookie=bc, origin=base)
        check("guard: bob joins as pending", code == 200 and body.get("state") == "pending", body)
        bob_conn = body["connection"]["id"]
        code, body, _ = call(base + "/api/wg/me", cookie=ac)
        approvals = body.get("approvals", [])
        check("guard: alice sees bob's request", code == 200 and len(approvals) == 1, body)
        pconn = approvals[0]["connection"]["id"]
        code, body, _ = call(base + f"/api/wg/connections/{pconn}/approve", "POST",
                            cookie=ac, origin=base)
        check("guard: alice approves bob", code == 200 and body["connection"]["state"] == 1, body)
        code, body, _ = call(base + f"/api/wg/connections/{bob_conn}/role", "POST",
                            {"role": "admin"}, cookie=ac, origin=base)
        check("guard: alice promotes bob to admin", code == 200 and body["connection"]["role"] == 1, body)

        # The admin must not be able to revoke the last owner.
        code, body, _ = call(base + f"/api/wg/connections/{alice_conn}/revoke", "POST",
                            cookie=bc, origin=base)
        check("guard: admin cannot revoke last owner",
              code == 409 and "last owner" in body.get("error", "").lower(), body)
        code, body, _ = call(base + "/api/wg/me", cookie=ac)
        check("guard: blocked revoke leaves alice owner",
              code == 200 and any(w["slug"] == "guard" and w["my_role"] == "owner"
                                  for w in body["workgroups"]), body)
        code, body, _ = call(base + f"/api/wg/workgroups/{gid}/members", cookie=bc)
        check("guard: bob still sees alice as owner",
              code == 200 and any(c["id"] == alice_conn and c["role"] == 2
                                  and c["state_name"] == "active"
                                  for c in body.get("connections", [])), body)

        # The admin still works after the blocked revocation: Erin joins and
        # Bob approves her.
        code, body, ec = login(base, "erin", "erin pass 123")
        check("guard: erin login", code == 200, body)
        code, body, _ = call(base + "/api/wg/join", "POST", {"slug": "guard"},
                            cookie=ec, origin=base)
        check("guard: erin joins as pending", code == 200 and body.get("state") == "pending", body)
        erin_conn = body["connection"]["id"]
        code, body, _ = call(base + f"/api/wg/connections/{erin_conn}/approve", "POST",
                            cookie=bc, origin=base)
        check("guard: admin still approves requests",
              code == 200 and body["connection"]["state"] == 1, body)

        # A non-owner revocation must still work; the last-owner guard must
        # not overblock normal admin actions.
        code, body, _ = call(base + f"/api/wg/connections/{erin_conn}/revoke", "POST",
                            cookie=bc, origin=base)
        check("guard: admin can revoke a non-owner",
              code == 200 and body["connection"]["state"] == 2, body)
        code, body, _ = call(base + "/api/wg/join", "POST", {"slug": "guard"},
                            cookie=ec, origin=base)
        check("guard: erin can rejoin after revoke",
              code == 200 and body.get("state") == "pending", body)
        erin_conn2 = body["connection"]["id"]
        code, body, _ = call(base + f"/api/wg/connections/{erin_conn2}/approve", "POST",
                            cookie=bc, origin=base)
        check("guard: admin can re-approve erin",
              code == 200 and body["connection"]["state"] == 1, body)

        # Restart: the owner must survive and the roster must be intact.
        stop(proc)
        proc, base = start_wg(accounts, db, log)
        code, body, ac2 = login(base, "alice", "alice pass 123")
        check("guard: alice login after restart", code == 200, body)
        code, body, _ = call(base + "/api/wg/me", cookie=ac2)
        check("guard: owner survives restart",
              code == 200 and any(w["slug"] == "guard" and w["my_role"] == "owner"
                                  for w in body["workgroups"]), body)
        code, body, _ = call(base + f"/api/wg/workgroups/{gid}/members", cookie=ac2)
        check("guard: owner survives restart in roster",
              code == 200 and any(c["id"] == alice_conn and c["role"] == 2
                                  and c["state_name"] == "active"
                                  for c in body.get("connections", [])), body)
        code, body, bc2 = login(base, "bob", "bob pass 123")
        check("guard: bob login after restart", code == 200, body)
        code, body, _ = call(base + f"/api/wg/workgroups/{gid}/members", cookie=bc2)
        check("guard: admin role survives restart",
              code == 200 and any(c["id"] == bob_conn and c["role"] == 1
                                  and c["state_name"] == "active"
                                  for c in body.get("connections", [])), body)
        code, body, ec2 = login(base, "erin", "erin pass 123")
        check("guard: erin login after restart", code == 200, body)
        code, body, _ = call(base + "/api/wg/me", cookie=ec2)
        check("guard: erin remains a member",
              code == 200 and any(w["slug"] == "guard" and w["my_role"] == "member"
                                  for w in body["workgroups"]), body)
    finally:
        stop(proc)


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

        test_serve_stack(td)
        test_last_owner_guard(td)
        test_multi_owner_owner_field(td)

    if FAILS:
        print(f"RESULT FAIL ({len(FAILS)}): {', '.join(FAILS)}")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
