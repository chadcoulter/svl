#!/usr/bin/env python3
"""Workgroup server: SSO-style login plus workgroup membership over the SVL kernel.

The SVL module ``wg_core`` owns every record, state transition and role check.
This file is the host: it verifies QMS credentials, mints opaque sessions, maps
tokens to accounts, serves JSON, and persists nothing itself.  The database is
the atomic snapshot written by ``wg_db.WorkgroupDb``.

Run:
    python3 wg_server.py --port 8765 \
        --accounts-file ~/.qms/accounts.json \
        --db ~/.qms/workgroups.db

Auth:
  * Browser: POST /api/wg/login with JSON {username,password}; the response sets
    an HttpOnly SameSite=Strict cookie.  Token auth for scripts uses
    ``X-QMS-Token`` or ``Authorization: Bearer``.
  * Token-only accounts cannot password-login; they can use their token.

CSRF: cookie-authenticated state changes must carry a same-origin Origin (or
Referer).  Token requests are not cookie-authenticated and skip that check.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import sys
import threading
import time
from collections import deque
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from wg_db import WorkgroupDb, WorkgroupDbError


COOKIE_NAME = "wg_session"
SESSION_TTL_DEFAULT = 12 * 60 * 60
MAX_BODY = 64 * 1024
MAX_LOGIN_FAILURES = 10
LOGIN_WINDOW = 60.0
MAX_SESSIONS = 10000
ROLE_IDS = {"member": 0, "admin": 1, "owner": 2}


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _json_bytes(payload: dict) -> bytes:
    return json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")


class AccountStore:
    """QMS accounts file, reloaded by mtime.  Passwords stay in the file's hashes."""

    def __init__(self, path: str | os.PathLike[str]):
        self.path = Path(path)
        self._lock = threading.RLock()
        self.accounts: list[dict] = []
        self.by_token: dict[str, dict] = {}
        self.by_id: dict[str, dict] = {}
        self._mtime_ns: int | None = None
        self.error: str | None = None
        self._load(force=True)

    def _load(self, force: bool = False) -> None:
        with self._lock:
            try:
                st = self.path.stat()
            except OSError:
                if force:
                    self.accounts, self.by_token, self.by_id = [], {}, {}
                    self._mtime_ns = None
                    self.error = f"accounts file not found: {self.path}"
                return
            if not force and st.st_mtime_ns == self._mtime_ns:
                return
            try:
                raw = self.path.read_text(encoding="utf-8")
                data = json.loads(raw)
                accounts = data.get("accounts") if isinstance(data, dict) else data
                if not isinstance(accounts, list):
                    raise ValueError("accounts must be a list")
                clean: list[dict] = []
                tokens: dict[str, dict] = {}
                ids: dict[str, dict] = {}
                for acct in accounts:
                    if not isinstance(acct, dict):
                        continue
                    aid = str(acct.get("id") or "")
                    if not aid:
                        continue
                    item = dict(acct)
                    item["id"] = aid
                    item["label"] = str(item.get("label") or aid)
                    item["enabled"] = bool(item.get("enabled", True))
                    clean.append(item)
                    ids[aid] = item
                    th = item.get("token_sha256")
                    if isinstance(th, str) and th:
                        tokens[th] = item
                self.accounts = clean
                self.by_id = ids
                self.by_token = tokens
                self._mtime_ns = st.st_mtime_ns
                self.error = None
            except Exception as exc:  # noqa: BLE001
                # Keep the last good set if one exists; a malformed file is a
                # login outage, not a reason to serve stale credentials silently.
                self.error = str(exc)
                if not self.accounts:
                    self.accounts, self.by_token, self.by_id = [], {}, {}

    def reload(self) -> None:
        self._load()

    def find_password(self, username: str) -> dict | None:
        want = username.strip().lower()
        for acct in self.accounts:
            if str(acct.get("label", "")).lower() == want:
                return acct
        return None

    def find_token(self, token: str) -> dict | None:
        return self.by_token.get(_token_hash(token))

    def get(self, account_id: str) -> dict | None:
        return self.by_id.get(str(account_id))

    @property
    def available(self) -> bool:
        return bool(self.accounts) and self.error is None


class SessionStore:
    """Opaque sessions; only SHA-256 hashes of tokens are held."""

    def __init__(self, ttl: int):
        self.ttl = max(1, int(ttl))
        self._lock = threading.Lock()
        self._sessions: dict[str, dict] = {}

    def create(self, account_id: str, label: str) -> str:
        raw = secrets.token_urlsafe(32)
        now = time.time()
        with self._lock:
            self._purge_locked(now)
            if len(self._sessions) >= MAX_SESSIONS:
                # Drop the oldest session rather than failing new logins.
                oldest = min(self._sessions, key=lambda k: self._sessions[k]["expires"])
                self._sessions.pop(oldest, None)
            self._sessions[_token_hash(raw)] = {
                "account_id": account_id,
                "label": label,
                "expires": now + self.ttl,
            }
        return raw

    def resolve(self, token: str) -> dict | None:
        if not token:
            return None
        now = time.time()
        with self._lock:
            sess = self._sessions.get(_token_hash(token))
            if sess is None:
                return None
            if sess["expires"] <= now:
                self._sessions.pop(_token_hash(token), None)
                return None
            return dict(sess)

    def destroy(self, token: str) -> None:
        if not token:
            return
        with self._lock:
            self._sessions.pop(_token_hash(token), None)

    def _purge_locked(self, now: float) -> None:
        for key in [k for k, v in self._sessions.items() if v["expires"] <= now]:
            self._sessions.pop(key, None)


class LoginLimiter:
    def __init__(self, limit: int = MAX_LOGIN_FAILURES, window: float = LOGIN_WINDOW,
                 ip_limit: int = 50):
        self.limit = limit
        self.ip_limit = ip_limit
        self.window = window
        self._lock = threading.Lock()
        self._ip: dict[str, deque[float]] = {}
        self._account: dict[str, deque[float]] = {}

    def _prune(self, dq: deque[float], now: float) -> None:
        while dq and now - dq[0] > self.window:
            dq.popleft()

    def blocked(self, ip: str, account: str) -> bool:
        now = time.monotonic()
        with self._lock:
            ip_dq = self._ip.get(ip)
            if ip_dq is not None:
                self._prune(ip_dq, now)
                if len(ip_dq) >= self.ip_limit:
                    return True
            acct_dq = self._account.get(account)
            if acct_dq is not None:
                self._prune(acct_dq, now)
                if len(acct_dq) >= self.limit:
                    return True
        return False

    def record_failure(self, ip: str, account: str) -> None:
        now = time.monotonic()
        with self._lock:
            for table, key in ((self._ip, ip), (self._account, account)):
                dq = table.setdefault(key, deque())
                dq.append(now)
                self._prune(dq, now)

    def clear_account(self, account: str) -> None:
        with self._lock:
            self._account.pop(account, None)

    def retry_after(self, ip: str, account: str) -> int:
        now = time.monotonic()
        with self._lock:
            wait = 0
            for dq, limit in ((self._ip.get(ip), self.ip_limit), (self._account.get(account), self.limit)):
                if not dq:
                    continue
                self._prune(dq, now)
                if len(dq) >= limit:
                    wait = max(wait, int(self.window - (now - dq[0])) + 1)
            return max(1, wait)


window_global = LOGIN_WINDOW


class WorkgroupHandler(BaseHTTPRequestHandler):
    server_version = "QMinSkyWorkgroups/1.0"
    protocol_version = "HTTP/1.1"

    @property
    def cfg(self) -> WorkgroupServer:
        return self.server.wg  # type: ignore[attr-defined]

    # ---- plumbing ----------------------------------------------------------
    def log_message(self, fmt: str, *args: Any) -> None:
        if not self.cfg.quiet:
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _send(self, status: int, payload: dict | bytes, *, content_type: str = "application/json",
              headers: dict[str, str] | None = None) -> None:
        if isinstance(payload, (dict, list)):
            body = _json_bytes(dict(payload) if isinstance(payload, dict) else payload)
        else:
            body = payload
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, payload: dict, headers: dict[str, str] | None = None) -> None:
        self._send(status, payload, headers=headers)

    def _error(self, status: int, message: str, headers: dict[str, str] | None = None) -> None:
        self._json(status, {"ok": False, "error": message}, headers=headers)

    def _early_error(self, status: int, message: str, headers: dict[str, str] | None = None) -> None:
        # The body was deliberately not read; close this connection so a
        # keep-alive socket cannot resync on the unread request body.
        self.close_connection = True
        self._error(status, message, {"Connection": "close", **(headers or {})})

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise WorkgroupDbError(400, "invalid Content-Length")
        if length < 0:
            raise WorkgroupDbError(400, "invalid Content-Length")
        if length > MAX_BODY:
            raise WorkgroupDbError(413, "request body too large")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            raise WorkgroupDbError(400, "request body is required")
        ctype = (self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if ctype not in ("application/json", "application/json; charset=utf-8", ""):
            # Be strict for JSON APIs: a form post is not a mutation we want.
            raise WorkgroupDbError(415, "Content-Type must be application/json")
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            raise WorkgroupDbError(400, "body must be valid JSON")
        if not isinstance(data, dict):
            raise WorkgroupDbError(400, "body must be a JSON object")
        return data

    def _cookie(self, name: str) -> str | None:
        raw = self.headers.get("Cookie")
        if not raw:
            return None
        try:
            jar = SimpleCookie()
            jar.load(raw)
        except CookieError:
            return None
        morsel = jar.get(name)
        return morsel.value if morsel else None

    def _bearer(self) -> str | None:
        auth = self.headers.get("Authorization") or ""
        if auth.lower().startswith("bearer "):
            return auth[7:].strip() or None
        return None

    def _client_ip(self) -> str:
        # Direct connections only; this server is not a general reverse proxy.
        return self.client_address[0] if self.client_address else "unknown"

    def _same_origin(self, value: str) -> bool:
        try:
            u = urlparse(value)
            if not u.scheme or not u.netloc:
                return False
            host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
            scheme = self.headers.get("X-Forwarded-Proto") or ("https" if self.cfg.secure_cookie else "http")
            return (u.scheme.lower(), u.netloc.lower()) == (scheme.lower(), host.lower())
        except Exception:
            return False

    def _csrf_ok(self, mode: str) -> bool:
        if mode != "cookie":
            return True
        origin = self.headers.get("Origin")
        if origin:
            return self._same_origin(origin)
        referer = self.headers.get("Referer")
        if referer:
            return self._same_origin(referer)
        return False

    def _authenticate(self) -> tuple[str, str, str] | None:
        """Return (mode, account_id, label) or None."""
        cookie = self._cookie(COOKIE_NAME)
        if cookie:
            sess = self.cfg.sessions.resolve(cookie)
            if sess is not None:
                acct = self.cfg.accounts.get(sess["account_id"])
                if acct is not None and acct.get("enabled", True):
                    return "cookie", acct["id"], acct.get("label") or sess["label"]
                self.cfg.sessions.destroy(cookie)
        token = self.headers.get("X-QMS-Token") or self._bearer()
        if token:
            acct = self.cfg.accounts.find_token(token)
            if acct is not None and acct.get("enabled", True):
                return "token", acct["id"], acct.get("label") or acct["id"]
        return None

    # HTTP methods -----------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch("PUT")

    def do_PATCH(self) -> None:  # noqa: N802
        self._dispatch("PATCH")

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch("DELETE")

    def _dispatch(self, method: str) -> None:
        path = urlparse(self.path).path
        try:
            if path.startswith("/api/wg/"):
                self._api(method, path)
                return
            if method == "GET" and path in ("/", "/wg"):
                self._send(302, b"", headers={"Location": "/wg.html"})
                return
            if method == "GET" and path in self.cfg.static:
                self._static(path)
                return
            if path == "/api/wg/health":
                if method != "GET":
                    self._error(405, "method not allowed", {"Allow": "GET"})
                    return
                self._json(200, {"ok": True, "service": "workgroups", "version": 1})
                return
            self._error(404, "not found")
        except WorkgroupDbError as exc:
            self._error(exc.status, exc.message)
        except BrokenPipeError:
            pass
        except Exception as exc:  # noqa: BLE001
            if self.cfg.verbose:
                import traceback
                traceback.print_exc()
            self._error(500, "internal server error")

    def _static(self, path: str) -> None:
        rel = self.cfg.static[path]
        try:
            body = Path(rel).read_bytes()
        except OSError:
            self._error(404, "static asset not found")
            return
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
        }.get(Path(rel).suffix.lower(), "application/octet-stream")
        self._send(200, body, content_type=ctype, headers={"Cache-Control": "no-cache"})

    def _api(self, method: str, path: str) -> None:
        # One lock/arena per request keeps the WASM instance safe under the
        # thread server and bounds host-memory growth between requests.
        with self.cfg.db.request_scope():
            self._api_locked(method, path)

    def _api_locked(self, method: str, path: str) -> None:
        if path == "/api/wg/health":
            if method != "GET":
                self._early_error(405, "method not allowed", {"Allow": "GET"})
                return
            self._json(200, {"ok": True, "service": "workgroups", "version": 1})
            return

        if path == "/api/wg/login":
            if method != "POST":
                self._early_error(405, "method not allowed", {"Allow": "POST"})
                return
            self._login()
            return

        if path == "/api/wg/logout":
            if method != "POST":
                self._early_error(405, "method not allowed", {"Allow": "POST"})
                return
            self._logout()
            return

        auth = self._authenticate()
        if auth is None:
            self._early_error(401, "authentication required")
            return
        mode, account_id, label = auth

        if method == "GET" and path == "/api/wg/me":
            self._me(account_id, label)
            return

        if method == "GET" and path == "/api/wg/workgroups":
            self._workgroups(account_id, label)
            return

        if method == "POST" and path == "/api/wg/workgroups":
            if mode == "cookie" and not self._csrf_ok(mode):
                self._early_error(403, "cross-origin request rejected")
                return
            data = self._read_json()
            slug = data.get("slug")
            name = data.get("name")
            if not isinstance(slug, str) or not isinstance(name, str):
                raise WorkgroupDbError(400, "slug and name are required strings")
            res = self.cfg.db.create_workgroup(account_id, label, slug, name)
            self._json(201, {"ok": True, "workgroup": res, "slug": res.get("slug"), "name": res.get("name")})
            return

        if method == "POST" and path == "/api/wg/join":
            if mode == "cookie" and not self._csrf_ok(mode):
                self._early_error(403, "cross-origin request rejected")
                return
            data = self._read_json()
            slug = data.get("slug")
            if not isinstance(slug, str):
                raise WorkgroupDbError(400, "slug is required")
            device = data.get("device", "browser")
            if not isinstance(device, str):
                raise WorkgroupDbError(400, "device must be a string")
            res = self.cfg.db.join(account_id, label, slug, device=device)
            self._json(200, {"ok": True, **res})
            return

        m = None
        if path.startswith("/api/wg/connections/"):
            parts = path.split("/")
            # /api/wg/connections/<id>/<action>
            if len(parts) == 6 and parts[5] in ("approve", "reject", "revoke", "role"):
                try:
                    conn_id = int(parts[4])
                except ValueError:
                    self._error(400, "connection id must be an integer")
                    return
                action = parts[5]
                if method == "GET":
                    self._error(405, "method not allowed", {"Allow": "POST"})
                    return
                if mode == "cookie" and not self._csrf_ok(mode):
                    self._early_error(403, "cross-origin request rejected")
                    return
                if action == "role":
                    data = self._read_json()
                    role_raw = data.get("role")
                    if isinstance(role_raw, str):
                        role = ROLE_IDS.get(role_raw.lower())
                        if role is None:
                            raise WorkgroupDbError(400, "role must be member, admin or owner")
                    elif isinstance(role_raw, int) and not isinstance(role_raw, bool):
                        role = role_raw
                        if role not in (0, 1, 2):
                            raise WorkgroupDbError(400, "role must be member, admin or owner")
                    else:
                        raise WorkgroupDbError(400, "role is required")
                    res = self.cfg.db.set_role(account_id, label, conn_id, role)
                else:
                    if action == "approve":
                        res = self.cfg.db.approve(account_id, label, conn_id)
                    elif action == "reject":
                        res = self.cfg.db.reject(account_id, label, conn_id)
                    else:
                        res = self.cfg.db.revoke(account_id, label, conn_id)
                self._json(200, {"ok": True, **res})
                return

        if method == "GET" and path.startswith("/api/wg/workgroups/"):
            parts = path.split("/")
            # /api/wg/workgroups/<id>/members
            if len(parts) == 6 and parts[5] == "members":
                try:
                    wg_id = int(parts[4])
                except ValueError:
                    self._error(400, "workgroup id must be an integer")
                    return
                qs = parse_qs(urlparse(self.path).query)
                include_pending = qs.get("pending", ["0"])[0].lower() in ("1", "true", "yes")
                res = self.cfg.db.members(account_id, label, wg_id, include_pending=include_pending)
                self._json(200, {"ok": True, **res})
                return

        self._early_error(404, "not found")

    # ---- actions ------------------------------------------------------------
    def _login(self) -> None:
        data = self._read_json()
        username = data.get("username")
        password = data.get("password")
        if not isinstance(username, str) or not isinstance(password, str):
            raise WorkgroupDbError(400, "username and password are required strings")
        username = username.strip()
        if not username or not password:
            raise WorkgroupDbError(400, "username and password are required")
        if len(username) > 128 or len(password) > 1024:
            raise WorkgroupDbError(400, "username or password is too long")
        key = username.lower()
        ip = self._client_ip()
        if self.cfg.limiter.blocked(ip, key):
            self._error(429, "too many failed login attempts", {"Retry-After": str(self.cfg.limiter.retry_after(ip, key))})
            return
        self.cfg.accounts.reload()
        if not self.cfg.accounts.available:
            self._error(503, "no accounts are configured")
            return
        acct = self.cfg.accounts.find_password(username)
        from qms_password import verify_password

        if (acct is None or not acct.get("enabled", True)
                or not verify_password(password, acct.get("password_hash"))):
            self.cfg.limiter.record_failure(ip, key)
            self._error(401, "invalid username or password")
            return
        self.cfg.limiter.clear_account(key)
        account_id = str(acct["id"])
        label = str(acct.get("label") or account_id)
        try:
            self.cfg.db.ensure_user(account_id, label)
        except WorkgroupDbError as exc:
            if exc.status >= 500:
                raise
            self._error(exc.status, exc.message)
            return
        token = self.cfg.sessions.create(account_id, label)
        max_age = self.cfg.session_ttl
        self._json(
            200,
            {"ok": True, "authenticated": True, "account": {"id": account_id, "label": label}},
            {"Set-Cookie": f"{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}"},
        )

    def _logout(self) -> None:
        cookie = self._cookie(COOKIE_NAME)
        if cookie:
            self.cfg.sessions.destroy(cookie)
        self._json(200, {"ok": True}, {"Set-Cookie": f"{COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"})

    def _me(self, account_id: str, label: str) -> None:
        res = self.cfg.db.mine(account_id, label)
        self._json(200, res)

    def _workgroups(self, account_id: str, label: str) -> None:
        self._json(200, {"ok": True, "workgroups": self.cfg.db.workgroups()["workgroups"]})


class WorkgroupServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr, handler, db: WorkgroupDb, accounts: AccountStore,
                 sessions: SessionStore, limiter: LoginLimiter, static: dict[str, str],
                 session_ttl: int, secure_cookie: bool, verbose: bool, quiet: bool):
        super().__init__(addr, handler)
        self.wg = self
        self.db = db
        self.accounts = accounts
        self.sessions = sessions
        self.limiter = limiter
        self.static = static
        self.session_ttl = session_ttl
        self.secure_cookie = secure_cookie
        self.verbose = verbose
        self.quiet = quiet


def build_static(site_dir: Path) -> dict[str, str]:
    mapping = {
        "/wg.html": site_dir / "wg.html",
        "/wg_app.js": site_dir / "wg_app.js",
        "/wg.css": site_dir / "wg.css",
    }
    return {path: str(path_obj) for path, path_obj in mapping.items() if path_obj.exists()}


def main(argv: list[str] | None = None) -> int:
    here = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description="QMinSky workgroup server (SVL-backed)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--accounts-file",
                        default=os.environ.get("QMS_ACCOUNTS_FILE", str(Path.home() / ".qms/accounts.json")))
    parser.add_argument("--db", default=os.environ.get("QMS_WORKGROUP_DB", str(Path.home() / ".qms/workgroups.db")))
    parser.add_argument("--wasm", default=str(here / "site/wg_core.wasm"))
    parser.add_argument("--cap", type=int, default=512, help="SVL slot capacity (1-2048)")
    parser.add_argument("--session-ttl", type=int, default=SESSION_TTL_DEFAULT)
    parser.add_argument("--secure-cookie", action="store_true",
                        help="add Secure to the session cookie (use behind HTTPS)")
    parser.add_argument("--verbose", action="store_true")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args(argv)

    wasm = Path(args.wasm)
    if not wasm.exists():
        print(f"missing SVL kernel: {wasm}", file=sys.stderr)
        return 2
    try:
        db = WorkgroupDb(wasm, args.db, cap=args.cap, create=True)
    except Exception as exc:  # noqa: BLE001
        print(f"cannot open workgroup database: {exc}", file=sys.stderr)
        return 2

    accounts = AccountStore(args.accounts_file)
    sessions = SessionStore(args.session_ttl)
    limiter = LoginLimiter()
    static = build_static(here / "site")
    if not static:
        print("warning: no workgroup UI assets found in site/", file=sys.stderr)

    httpd = WorkgroupServer(
        (args.host, args.port), WorkgroupHandler, db, accounts, sessions, limiter,
        static, args.session_ttl, args.secure_cookie, args.verbose, args.quiet,
    )
    print(f"workgroups listening on http://{args.host}:{args.port}/wg.html "
          f"(db={args.db}, accounts={args.accounts_file})", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
