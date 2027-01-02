#!/usr/bin/env python3
"""Serve QMinSky OS and expose /proxy?url=... for the SVL HTTP client.

qminsky_os is a browser page and has no sockets, so it cannot fetch the web
itself.  This host owns the parts a browser must not: DNS, TCP, TLS and the
upstream HTTP exchange.  The SVL module owns HTTP/1.1 (request line, headers,
Content-Length / chunked framing, body parsing).

The page calls SvlFetch.runFetch(url), which does

    fetch('/proxy?url=' + encodeURIComponent(url))

and feeds the response body to the wasm.  This handler returns the raw
upstream response bytes (status line + headers + body) as that body, so the
SVL client sees exactly what a real server would have sent.  Same-origin, so
no CORS is involved.

Usage:
    python3 proxy_server.py --port 8000
    cd product/qmesh_studio && make serve
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import http.client
import json
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
from email.utils import parsedate_to_datetime
from functools import partial
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit

try:
    import websockets
except ImportError:  # pragma: no cover - HTTP mode still works without the bridge
    websockets = None

HERE = Path(__file__).resolve().parent
SITE = HERE / "site"

# Password verification lives in qms_password.py next to this server.
sys.path.insert(0, str(HERE))
from qms_password import verify_password  # noqa: E402
from qms_vnc_auth import VNCError, vnc_server_init  # noqa: E402

# ---- host-service guardrails -----------------------------------------------
# The page talks to /proxy, /img, /scan and /api/hop with same-origin fetches,
# so a same-site cookie set on first load is enough to authorize them without
# touching app code. Without QMS_PROXY_TOKEN the server stays open (local dev);
# with it, host services require the token and the page must be opened once as
# /qminsky_os.html?token=<token>.
import collections
import hashlib
import hmac
import ipaddress
import os
import queue
import socket

# 8001 is the SSH/VNC bridge (SSH_BRIDGE_PORT); the workgroup server
# listens on 8765 by default.  Keep the upstream separate from the bridge.
WG_UPSTREAM = os.environ.get("WG_UPSTREAM", "http://127.0.0.1:8765")

PROXY_TOKEN = ""            # set from --token / QMS_PROXY_TOKEN
ALLOW_PRIVATE = False       # set from --allow-private / QMS_ALLOW_PRIVATE
PROTECTED_PATHS = ("/proxy", "/img", "/scan", "/api/hop", "/anchors",
                   "/collab/stream", "/collab/publish", "/attest")
ANCHOR_FILE = os.environ.get("QMS_ANCHOR_FILE", os.path.expanduser("~/.qms/anchors.jsonl"))
MAX_ANCHOR_BYTES = 8192

# ---- session proof: witness signatures + asset manifest ---------------------
# /attest signs a browser-side audit head with an Ed25519 key that lives on the
# host, outside the page, and appends the signed statement to an append-only,
# prev-hash-chained log.  /manifest hashes what this server actually serves, so
# a downloaded proof can pin the exact code that produced the receipts.
WITNESS_KEY = Path(os.environ.get("QMS_WITNESS_KEY", os.path.expanduser("~/.qms/witness_ed25519.pem")))
WITNESS_LOG = Path(os.environ.get("QMS_WITNESS_LOG", os.path.expanduser("~/.qms/attest.jsonl")))
WITNESS_GENESIS = "0" * 64
MANIFEST_EXTS = (".html", ".js", ".css", ".wasm", ".json", ".png", ".svg")
MAX_ATTEST_BYTES = 16384
HEX64 = re.compile(r"[0-9a-f]{64}")
STATEMENT_KEYS = {"format", "site", "created", "audit_count", "audit_head",
              "receipts_digest", "artifacts_digest"}


def _canonical(v) -> str:
    """Mirror of QMSAudit.canonical(): sorted keys, compact, raw UTF-8."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, (int, float)):
        return json.dumps(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(_canonical(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + _canonical(v[k])
                              for k in sorted(v)) + "}"
    raise TypeError(f"not canonical-json: {type(v).__name__}")


def _statement_error(stmt) -> str | None:
    if not isinstance(stmt, dict):
        return "statement must be an object"
    extra = set(stmt) - STATEMENT_KEYS
    if extra:
        return f"unexpected statement keys: {sorted(extra)}"
    if stmt.get("format") != "QMS-ATTEST/1":
        return "statement format must be QMS-ATTEST/1"
    if not isinstance(stmt.get("site"), str) or not 1 <= len(stmt["site"]) <= 512:
        return "statement site must be a short string"
    if not isinstance(stmt.get("created"), str) or not 1 <= len(stmt["created"]) <= 64:
        return "statement created must be an ISO string"
    n = stmt.get("audit_count")
    if not isinstance(n, int) or isinstance(n, bool) or not 0 <= n <= 10**9:
        return "statement audit_count must be a non-negative integer"
    for k in ("audit_head", "receipts_digest", "artifacts_digest"):
        v = stmt.get(k)
        if not isinstance(v, str) or not HEX64.fullmatch(v):
            return f"statement {k} must be 64 lowercase hex characters"
    return None
TOKENS = {}                 # token -> label, loaded from --tokens-file

# ---- pilot identity: accounts, quotas, usage -------------------------------
ACCOUNTS_FILE = ""          # set from --accounts-file / QMS_ACCOUNTS_FILE
USAGE_FILE = os.environ.get("QMS_USAGE_FILE", os.path.expanduser("~/.qms/usage.jsonl"))
DEFAULT_QUOTAS = {
    "requests_per_min": 120,
    "proxy_mb_per_day": 100,
    "scans_per_hour": 6,
    "anchors_per_hour": 10,
    "collab_per_min": 900,
}
ACCOUNTS = []               # list of account dicts from the accounts file
ACCOUNT_INDEX = {}          # token sha256 -> account
ACCOUNTS_MTIME = None
USAGE = {}                  # account id -> {req: deque, scan: deque, anchor: deque, collab: deque, bytes: {day: n}}

# ---- username/password login ------------------------------------------------
# /login verifies a scrypt password hash from the accounts file and mints an
# HttpOnly session cookie. Sessions are in memory (a restart logs out) so a
# leaked accounts file cannot be used to forge them; the account token remains
# the bearer credential for automation. Failed logins are rate-limited per IP.
LOGIN_COOKIE = "qms_token"
LOGIN_SESSION_TTL = 30 * 24 * 3600
LOGIN_MAX_ATTEMPTS = 10
LOGIN_WINDOW = 60.0
SESSIONS = {}               # token sha256 -> {account id, label, expires}
SESSIONS_LOCK = threading.Lock()
LOGIN_FAILURES = {}         # client ip -> deque of monotonic failure times
LOGIN_LOCK = threading.Lock()

# ---- collaboration relay ---------------------------------------------------
# Real-time rooms for the multiplayer apps. SSE carries events down (one
# long-lived GET per client), POST publishes them up. A room keeps a bounded
# replay log and the latest document snapshot, so a second session joining
# later still converges instead of waiting for the next keystroke.
COLLAB_ROOMS = {}           # name -> {seq, events: deque, subs: set, doc: dict|None, last: float}
COLLAB_LOCK = threading.RLock()
COLLAB_EVENTS_KEPT = 300
COLLAB_MAX_ROOMS = 64
COLLAB_MAX_SUBS = 16        # per room
COLLAB_MAX_EVENT = 96 * 1024
COLLAB_MAX_TEXT = 256 * 1024
COLLAB_STREAM_SECONDS = 600  # then the client's EventSource reconnects
COLLAB_DIR = os.environ.get("QMS_COLLAB_DIR", os.path.expanduser("~/.qms/collab"))


def token_sha256(tok: str) -> str:
    return hashlib.sha256(tok.encode("utf-8")).hexdigest()


def load_accounts(force: bool = False) -> None:
    """Reload the accounts file when its mtime changes (no restart needed)."""
    global ACCOUNTS, ACCOUNT_INDEX, ACCOUNTS_MTIME
    if not ACCOUNTS_FILE:
        ACCOUNTS, ACCOUNT_INDEX, ACCOUNTS_MTIME = [], {}, None
        return
    try:
        mtime = os.stat(ACCOUNTS_FILE).st_mtime
    except OSError:
        ACCOUNTS, ACCOUNT_INDEX, ACCOUNTS_MTIME = [], {}, None
        return
    if not force and mtime == ACCOUNTS_MTIME:
        return
    try:
        with open(ACCOUNTS_FILE, encoding="utf-8") as f:
            data = json.load(f)
        accounts = data.get("accounts") if isinstance(data, dict) else None
        if not isinstance(accounts, list):
            raise ValueError("accounts must be a list")
    except Exception as exc:  # noqa: BLE001
        print(f"accounts file: {exc}", file=sys.stderr, flush=True)
        return
    ACCOUNTS = accounts
    ACCOUNT_INDEX = {a["token_sha256"]: a for a in accounts if a.get("token_sha256")}
    ACCOUNTS_MTIME = mtime


def _usage_bucket(account_id: str) -> dict:
    st = USAGE.get(account_id)
    if st is None:
        st = {"req": collections.deque(), "scan": collections.deque(),
              "anchor": collections.deque(), "collab": collections.deque(),
              "bytes": {}}
        USAGE[account_id] = st
    return st


def load_usage() -> None:
    """Rebuild the rolling quota counters from the append-only usage log."""
    try:
        with open(USAGE_FILE, encoding="utf-8") as f:
            rows = f.readlines()
    except OSError:
        return
    now_wall, now_mono = time.time(), time.monotonic()
    for line in rows:
        try:
            rec = json.loads(line)
            acct = rec.get("account")
            ts = float(rec.get("ts", 0))
            if not acct or not ts:
                continue
            age = now_wall - ts
            if age < 0 or age > 2 * 86400:
                continue
            mono = now_mono - age
            st = _usage_bucket(acct)
            if rec.get("bytes"):
                day = time.strftime("%Y-%m-%d", time.localtime(ts))
                st["bytes"][day] = st["bytes"].get(day, 0) + int(rec["bytes"])
            else:
                ep = rec.get("ep")
                if ep == "/collab/publish":
                    st["collab"].append(mono)
                elif ep == "/collab/stream":
                    pass
                else:
                    st["req"].append(mono)
                    if ep == "/scan":
                        st["scan"].append(mono)
                    elif ep == "/anchors" and rec.get("m") == "POST":
                        st["anchor"].append(mono)
        except Exception:  # noqa: BLE001
            continue
    cutoff = now_mono - 2 * 86400
    for st in USAGE.values():
        for key in ("req", "scan", "anchor"):
            while st[key] and st[key][0] < cutoff:
                st[key].popleft()


def append_usage(rec: dict) -> None:
    try:
        d = os.path.dirname(USAGE_FILE)
        if d:
            os.makedirs(d, exist_ok=True)
        with open(USAGE_FILE, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, separators=(",", ":")) + "\n")
    except Exception:  # noqa: BLE001
        pass


# ---- collaboration rooms ---------------------------------------------------

def _collab_room_name(raw) -> bool:
    return isinstance(raw, str) and bool(re.fullmatch(r"[A-Za-z0-9._-]{1,64}", raw))


def _collab_room(name: str) -> dict:
    """Get or create a room; evict the least-recently-used one at capacity."""
    now = time.time()
    with COLLAB_LOCK:
        rm = COLLAB_ROOMS.get(name)
        if rm is None:
            if len(COLLAB_ROOMS) >= COLLAB_MAX_ROOMS:
                oldest = min(COLLAB_ROOMS.items(), key=lambda kv: kv[1].get("last", 0))[0]
                COLLAB_ROOMS.pop(oldest, None)
            rm = {"seq": 0, "events": collections.deque(maxlen=COLLAB_EVENTS_KEPT),
                  "subs": [], "doc": None, "last": now}
            _collab_load(name, rm)
            COLLAB_ROOMS[name] = rm
        rm["last"] = now
        return rm


def _collab_frame(rec: dict) -> bytes:
    return ("id: %d\ndata: %s\n\n" % (rec["seq"], json.dumps(rec, separators=(",", ":")))).encode()


def _collab_broadcast(rm: dict, frame: bytes) -> None:
    for sub in list(rm["subs"]):
        try:
            sub["q"].put_nowait(frame)
        except queue.Full:
            sub["drop"] = True


def _collab_path(name: str) -> str:
    return os.path.join(COLLAB_DIR, name + ".jsonl")


def _collab_load(name: str, rm: dict) -> None:
    """Rehydrate a room (events + document snapshot) after a server restart."""
    try:
        with open(_collab_path(name), encoding="utf-8") as f:
            lines = f.readlines()[-COLLAB_EVENTS_KEPT * 3:]
    except OSError:
        return
    for line in lines:
        try:
            rec = json.loads(line)
        except Exception:  # noqa: BLE001
            continue
        if isinstance(rec.get("snapshot"), dict):
            rm["doc"] = rec["snapshot"]
            continue
        if isinstance(rec.get("seq"), int) and isinstance(rec.get("event"), dict):
            rm["events"].append(rec)
            rm["seq"] = max(rm["seq"], rec["seq"])
            ev = rec["event"]
            if isinstance(ev.get("text"), str) and ev.get("type") in ("state", "sync", "hello"):
                rm["doc"] = {"text": ev["text"], "version": ev.get("version") or 0,
                             "ts": ev.get("ts") or rec.get("ts"), "by": rec.get("by"),
                             "sid": ev.get("sid")}


def _collab_append(name: str, rec: dict) -> None:
    path = _collab_path(name)
    try:
        d = os.path.dirname(path)
        if d:
            os.makedirs(d, mode=0o700, exist_ok=True)
        fresh = not os.path.exists(path)
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, separators=(",", ":")) + "\n")
            f.flush()
            os.fsync(f.fileno())
        if fresh:
            os.chmod(path, 0o600)
    except Exception:  # noqa: BLE001
        pass


def _collab_compact(name: str, rm: dict) -> None:
    """Keep the room file bounded: last N events plus one snapshot record."""
    path = _collab_path(name)
    tmp = path + ".tmp"
    try:
        d = os.path.dirname(path)
        if d:
            os.makedirs(d, mode=0o700, exist_ok=True)
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            for rec in list(rm["events"])[-COLLAB_EVENTS_KEPT:]:
                f.write(json.dumps(rec, separators=(",", ":")) + "\n")
            if rm.get("doc"):
                f.write(json.dumps({"snapshot": rm["doc"]}, separators=(",", ":")) + "\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except Exception:  # noqa: BLE001
        try:
            os.unlink(tmp)
        except OSError:
            pass



def is_private_host(host: str) -> bool:
    """True when any resolved address is loopback/private/link-local/etc."""
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False  # unresolvable host: let the fetch fail on its own
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            return True
        if (ip.is_private or ip.is_loopback or ip.is_link_local or
                ip.is_reserved or ip.is_multicast or ip.is_unspecified):
            return True
    return False


class RateLimiter:
    """Tiny per-client token bucket for the host-service endpoints."""

    def __init__(self):
        self._hits = collections.defaultdict(collections.deque)
        self._lock = threading.Lock()

    def allow(self, key: str, limit: int, window_s: float) -> bool:
        now = time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > window_s:
                q.popleft()
            if len(q) >= limit:
                return False
            q.append(now)
            return True


RATE = RateLimiter()


# ---- /scan: real nmap -> SVL core (prebuilt wasm) -> devices JSON ----------
# The qmesh_os page has no sockets, so the host runs nmap (dynamic, real
# results) and feeds its text to the precompiled SVL core (tools/nmap_core.wasm)
# to return the devices array.  If nmap isn't installed it falls back to the
# stub (demo/fixed data) so the app still works; with nmap present the results
# are real and target-specific.
REPO_ROOT = HERE.parent.parent            # .../svl
SCAN_TOOLS = REPO_ROOT / "tools"
SCAN_SVL = SCAN_TOOLS / "nmap_core.svl"
SCAN_WASM = SCAN_TOOLS / "nmap_core.wasm"
STUB_NMAP = SCAN_TOOLS / "nmap_stub.py"
_nmh = None


def _nmap_host_mod():
    global _nmh
    if _nmh is None:
        import importlib.util
        sys.path.insert(0, str(REPO_ROOT))
        spec = importlib.util.spec_from_file_location(
            "nmap_host_bridge", SCAN_TOOLS / "nmap_host.py")
        if spec is None:
            raise RuntimeError("cannot load nmap_host.py")
        _nmh = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_nmh)
    return _nmh


def _scan_json(nmap_text):
    """Run the precompiled SVL core on nmap text (JSON mode); return JSON array string."""
    mod = _nmap_host_mod()
    h = mod.Host(str(SCAN_SVL), "JSON\n" + nmap_text, wasm_path=str(SCAN_WASM))
    h.build()
    h.run()
    return h.out_bytes.decode("utf-8", "replace")

HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}

SSH_BRIDGE_HOST = "127.0.0.1"
SSH_BRIDGE_PORT = 8001
# The bridge runs as the host user and lets the OS page pick a private key.
# Keep it to the user's ~/.ssh and the local test key so the page cannot ask
# the host to use arbitrary files.
KEY_ROOTS = (Path.home() / ".ssh", Path("/tmp/ssh_test_key"))

_TARGET_RE = re.compile(r"^(?:(?P<user>[^/@\s]+)@)?(?P<rest>[^/@\s]+)$")


def _check_key(key: str) -> str:
    p = Path(key).expanduser()
    if not p.is_absolute():
        raise ValueError("key path must be absolute")
    if not p.is_file():
        raise ValueError("key not found")
    s = str(p)
    if not any(s == str(r) or s.startswith(str(r) + "/") for r in KEY_ROOTS):
        raise ValueError("key not allowed (use ~/.ssh/<key>)")
    return s


def _ssh_argv(target: str, key: str) -> list[str]:
    t = (target or "").strip()
    if not t:
        raise ValueError("missing target")
    m = _TARGET_RE.match(t)
    if not m:
        raise ValueError("bad target (expected [user@]host[:port])")
    user = m.group("user")
    rest = m.group("rest")
    host = rest
    port = 22
    if rest.startswith("["):
        hm = re.fullmatch(r"\[([^\]]+)\](?::(\d{1,5}))?", rest)
        if not hm:
            raise ValueError("bad target")
        host = hm.group(1)
        port = int(hm.group(2) or 22)
    elif ":" in rest:
        host, _, ps = rest.rpartition(":")
        if not ps.isdigit():
            raise ValueError("bad target")
        port = int(ps)
    if not host:
        raise ValueError("bad target")
    if not (1 <= port <= 65535):
        raise ValueError("bad port")
    argv = [
        "ssh", "-tt",
        "-o", "StrictHostKeyChecking=no",
        "-o", "UserKnownHostsFile=/dev/null",
        "-o", "LogLevel=ERROR",
        "-o", "ConnectTimeout=10",
        "-o", "ServerAliveInterval=30",
        "-o", "ServerAliveCountMax=3",
    ]
    if port != 22:
        argv += ["-p", str(port)]
    if key:
        argv += ["-i", _check_key(key)]
    argv.append(f"{user}@{host}" if user else host)
    return argv


def _stdin_write(proc, data: bytes) -> None:
    proc.stdin.write(data)
    proc.stdin.flush()


async def _ssh_reader(proc, ws, loop) -> None:
    try:
        while True:
            data = await loop.run_in_executor(None, proc.stdout.read, 4096)
            if not data:
                return
            await ws.send(data)
    except Exception as exc:
        print("ssh reader error:", exc, flush=True)


async def _ssh_writer(proc, ws, loop, state) -> None:
    try:
        while True:
            msg = await ws.recv()
            if isinstance(msg, bytes):
                await loop.run_in_executor(None, _stdin_write, proc, msg)
            else:
                try:
                    obj = json.loads(msg)
                except Exception:
                    continue
                if obj.get("t") == "close":
                    state["close"] = True
                    return
    except Exception:
        pass
    finally:
        try:
            proc.stdin.close()
        except Exception:
            pass


async def _ssh_handler(ws) -> None:
    try:
        qs = parse_qs(urlsplit(ws.request.path).query)
        target = (qs.get("target") or [""])[0]
        key = (qs.get("key") or [""])[0]
        argv = _ssh_argv(target, key)
    except ValueError as exc:
        await ws.send(json.dumps({"t": "error", "msg": str(exc)}))
        return
    proc = subprocess.Popen(
        argv,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        bufsize=0,
    )
    loop = asyncio.get_running_loop()
    state = {"close": False}
    rt = asyncio.create_task(_ssh_reader(proc, ws, loop))
    wt = asyncio.create_task(_ssh_writer(proc, ws, loop, state))
    done, pending = await asyncio.wait({rt, wt}, return_when=asyncio.FIRST_COMPLETED)
    for t in pending:
        t.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)
    if state["close"]:
        try:
            proc.terminate()
        except Exception:
            pass
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            await asyncio.to_thread(proc.wait)
        code = 0
    else:
        if proc.poll() is None:
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                await asyncio.to_thread(proc.wait)
        code = proc.returncode if proc.returncode is not None else -1
    try:
        await ws.send(json.dumps({"t": "exit", "code": code}))
    except Exception:
        pass
    try:
        await ws.close()
    except Exception:
        pass


async def _vnc_handler(ws) -> None:
    """Host-side VNC bridge, including optional type-2 password auth.

    The browser sees a no-auth type-1 handshake; the bridge authenticates to
    the real server (type 2 when the app sent a password) and relays the real
    ServerInit and framebuffer traffic.  The SVL wasm client has no VNC auth
    crypto, so it must never see the type-2 challenge/SecurityResult.
    """
    try:
        qs = parse_qs(urlsplit(ws.request.path).query)
        host = (qs.get("host") or ["127.0.0.1"])[0]
        port = int((qs.get("port") or ["5900"])[0])
    except Exception:
        await ws.send(json.dumps({"t": "error", "msg": "bad VNC target"}))
        return

    password = None
    try:
        first = await ws.recv()
        if isinstance(first, str):
            try:
                obj = json.loads(first)
            except Exception:
                obj = None
            if obj and obj.get("t") == "auth":
                raw_pw = obj.get("password") or None
                if isinstance(raw_pw, str):
                    password = raw_pw.encode() or None
                elif isinstance(raw_pw, (bytes, bytearray)):
                    password = bytes(raw_pw) or None
                else:
                    password = None
                first = await ws.recv()
            else:
                await ws.send(json.dumps({"t": "error", "msg": "unexpected VNC control frame"}))
                return
        # The client's RFB version is consumed here; the bridge performs its
        # own handshake and never forwards it to the real server.
        if not isinstance(first, (bytes, bytearray)):
            await ws.send(json.dumps({"t": "error", "msg": "expected RFB version"}))
            return
    except Exception:
        return

    try:
        reader, writer = await asyncio.open_connection(host, port)
    except Exception as exc:
        await ws.send(json.dumps({"t": "error", "msg": f"VNC connect failed: {exc}"}))
        return

    try:
        server_init = await vnc_server_init(reader, writer, password)
    except Exception as exc:
        try:
            writer.close()
        except Exception:
            pass
        await ws.send(json.dumps({"t": "error", "msg": f"VNC auth failed: {exc}"}))
        return

    # The wasm client only knows type 1; present a synthetic no-auth
    # handshake whose ServerInit is the real one.
    await ws.send(b"RFB 003.008\n" + bytes([1, 1]) + server_init)

    state = {"close": False, "reader": None}
    discard = 2  # browser's chosen + ClientInit; the bridge sent its own
    ready = asyncio.Event()
    buffered = bytearray()

    async def _vnc_reader():
        try:
            while True:
                data = await reader.read(65536)
                if not data:
                    break
                if not ready.is_set():
                    buffered.extend(data)
                    continue
                await ws.send(data)
        except Exception as exc:
            print("vnc reader error:", exc, flush=True)
        finally:
            try:
                await ws.send(json.dumps({"t": "exit", "code": 0}))
            except Exception:
                pass

    async def _vnc_writer():
        nonlocal discard
        try:
            while True:
                msg = await ws.recv()
                if isinstance(msg, (bytes, bytearray)):
                    if discard > 0:
                        n = min(discard, len(msg))
                        discard -= n
                        msg = msg[n:]
                        if discard > 0:
                            continue
                        # The browser's chosen/ClientInit are consumed; the
                        # real session is ready.  Flush any server data that
                        # arrived early, then tell the browser it can send.
                        ready.set()
                        if buffered:
                            await ws.send(bytes(buffered))
                            buffered.clear()
                        await ws.send(json.dumps({"t": "ready"}))
                        if msg:
                            writer.write(msg)
                            await writer.drain()
                        continue
                    writer.write(msg)
                    await writer.drain()
                else:
                    try:
                        obj = json.loads(msg)
                    except Exception:
                        continue
                    if obj.get("t") == "close":
                        state["close"] = True
                        return
        except Exception:
            pass
        finally:
            try:
                writer.close()
            except Exception:
                pass

    rt = asyncio.create_task(_vnc_reader())
    state["reader"] = rt
    wt = asyncio.create_task(_vnc_writer())
    done, pending = await asyncio.wait({rt, wt}, return_when=asyncio.FIRST_COMPLETED)
    for t in pending:
        t.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)
    try:
        writer.close()
    except Exception:
        pass
    try:
        await ws.close()
    except Exception:
        pass


async def _bridge_handler(ws) -> None:
    path = urlsplit(ws.request.path).path
    if path == "/vnc":
        await _vnc_handler(ws)
    else:
        await _ssh_handler(ws)


def _start_ssh_bridge() -> None:
    if websockets is None:
        print("ssh bridge: websockets not installed; SSH app disabled", flush=True)
        return

    async def _main() -> None:
        async with websockets.serve(_bridge_handler, SSH_BRIDGE_HOST, SSH_BRIDGE_PORT, max_size=None):
            await asyncio.Future()

    threading.Thread(target=lambda: asyncio.run(_main()), daemon=True).start()
    print(f"ssh bridge: ws://{SSH_BRIDGE_HOST}:{SSH_BRIDGE_PORT}/ssh?target=<user@host:port>&key=<key>", flush=True)
    print(f"vnc bridge: ws://{SSH_BRIDGE_HOST}:{SSH_BRIDGE_PORT}/vnc?host=<host>&port=<port>", flush=True)


COOKIE_JAR = {}  # domain -> list of cookie dicts (single-user local proxy)
MAX_COOKIES = 2000


def _delete_cookie(dom, name, path):
    lst = COOKIE_JAR.get(dom)
    if not lst:
        return
    COOKIE_JAR[dom] = [c for c in lst if not (c['name'] == name and c['path'] == path)]
    if not COOKIE_JAR[dom]:
        COOKIE_JAR.pop(dom, None)


def _cookie_matches(c, host, path, scheme):
    if c.get('secure') and scheme != 'https':
        return False
    dom = c['domain'].lstrip('.').lower()
    if host != dom and not host.endswith('.' + dom):
        return False
    cpath = (c.get('path') or '/').rstrip('/') or '/'
    if cpath == '/':
        return True
    return path == cpath or path.startswith(cpath + '/')


def _cookie_header(url):
    u = urlsplit(url)
    host = (u.hostname or '').lower()
    path = u.path or '/'
    scheme = u.scheme
    now = time.time()
    seen = set()
    parts = []
    for dom in list(COOKIE_JAR.keys()):
        for c in COOKIE_JAR[dom]:
            if c.get('expires') and c['expires'] <= now:
                continue
            if not _cookie_matches(c, host, path, scheme):
                continue
            if c['name'] in seen:
                continue
            seen.add(c['name'])
            parts.append(f"{c['name']}={c['value']}")
    return '; '.join(parts)


def _store_cookies(url, headers):
    u = urlsplit(url)
    host = (u.hostname or '').lower()
    now = time.time()
    for k, v in headers:
        if k.lower() != 'set-cookie':
            continue
        c = SimpleCookie()
        try:
            c.load(v)
        except Exception:
            continue
        for morsel in c.values():
            dom = (morsel['domain'] or host).lstrip('.').lower()
            path = (morsel['path'] or '/').rstrip('/') or '/'
            expires = None
            if morsel['max-age']:
                try:
                    age = int(morsel['max-age'])
                    if age <= 0:
                        _delete_cookie(dom, morsel.key, path)
                        continue
                    expires = now + age
                except ValueError:
                    pass
            if not expires and morsel['expires']:
                try:
                    expires = parsedate_to_datetime(morsel['expires']).timestamp()
                except Exception:
                    expires = None
            cookie = {
                'name': morsel.key,
                'value': morsel.value,
                'domain': dom,
                'path': path,
                'secure': bool(morsel['secure']),
                'expires': expires,
            }
            lst = COOKIE_JAR.setdefault(dom, [])
            for i, old in enumerate(lst):
                if old['name'] == cookie['name'] and old['path'] == path:
                    lst[i] = cookie
                    break
            else:
                lst.append(cookie)
    total = sum(len(v) for v in COOKIE_JAR.values())
    if total > MAX_COOKIES:
        for dom in list(COOKIE_JAR):
            COOKIE_JAR[dom] = COOKIE_JAR[dom][-500:]
            if not COOKIE_JAR[dom]:
                COOKIE_JAR.pop(dom, None)


class ProxyHandler(SimpleHTTPRequestHandler):
    """Static files for the site, plus /proxy?url=<absolute http(s) url>."""

    # ---- host-service guardrails -----------------------------------------
    def _client_key(self):
        return self.client_address[0] if self.client_address else "?"

    def _supplied_token(self):
        supplied = self.headers.get("X-QMS-Token") or ""
        if not supplied:
            for part in (self.headers.get("Cookie") or "").split(";"):
                name, sep, value = part.strip().partition("=")
                if sep and name == "qms_token":
                    supplied = value.strip().strip('"')
                    break
        return supplied

    def _identify(self, supplied=None):
        """Resolve a request to {kind, account, label} or None.

        kinds: open (no auth configured), account (accounts file), token
        (legacy shared token / tokens file), disabled (account turned off).
        """
        if not PROXY_TOKEN and not TOKENS and not ACCOUNTS_FILE:
            return {"kind": "open", "account": None, "label": "open"}
        if supplied is None:
            supplied = self._supplied_token()
        if not supplied:
            return None
        load_accounts()
        sess = self._session_for(supplied)
        if sess is not None:
            acct = next((a for a in ACCOUNTS if a.get("id") == sess.get("account")), None)
            if acct is not None:
                if not acct.get("enabled", True):
                    return {"kind": "disabled", "account": acct, "label": acct.get("label")}
                return {"kind": "account", "account": acct, "label": acct.get("label")}
        acct = ACCOUNT_INDEX.get(token_sha256(supplied))
        if acct is not None:
            if not acct.get("enabled", True):
                return {"kind": "disabled", "account": acct, "label": acct.get("label")}
            return {"kind": "account", "account": acct, "label": acct.get("label")}
        if PROXY_TOKEN and hmac.compare_digest(supplied, PROXY_TOKEN):
            return {"kind": "token", "account": None, "label": "default"}
        for tok, label in TOKENS.items():
            if hmac.compare_digest(supplied, tok):
                return {"kind": "token", "account": None, "label": label}
        return None

    def _authorized(self) -> bool:
        return self._identify() is not None

    def _quota_check(self, acct, endpoint):
        q = dict(DEFAULT_QUOTAS)
        q.update(acct.get("quotas") or {})
        now = time.monotonic()
        st = _usage_bucket(acct["id"])
        while st["req"] and now - st["req"][0] > 60:
            st["req"].popleft()
        if len(st["req"]) >= q["requests_per_min"]:
            retry = 1 if not st["req"] else max(1, int(61 - (now - st["req"][0])))
            return False, {"scope": "requests_per_min", "limit": q["requests_per_min"],
                           "used": len(st["req"]), "retry_after": retry}
        if endpoint == "/collab/publish":
            qmax = int(q.get("collab_per_min") or 0)
            while st["collab"] and now - st["collab"][0] > 60:
                st["collab"].popleft()
            if qmax and len(st["collab"]) >= qmax:
                retry = 1 if not st["collab"] else max(1, int(61 - (now - st["collab"][0])))
                return False, {"scope": "collab_per_min", "limit": qmax,
                               "used": len(st["collab"]), "retry_after": retry}
        if endpoint == "/scan":
            while st["scan"] and now - st["scan"][0] > 3600:
                st["scan"].popleft()
            if len(st["scan"]) >= q["scans_per_hour"]:
                retry = 1 if not st["scan"] else max(1, int(3601 - (now - st["scan"][0])))
                return False, {"scope": "scans_per_hour", "limit": q["scans_per_hour"],
                               "used": len(st["scan"]), "retry_after": retry}
        if endpoint == "/anchors" and self.command == "POST":
            while st["anchor"] and now - st["anchor"][0] > 3600:
                st["anchor"].popleft()
            if len(st["anchor"]) >= q["anchors_per_hour"]:
                retry = 1 if not st["anchor"] else max(1, int(3601 - (now - st["anchor"][0])))
                return False, {"scope": "anchors_per_hour", "limit": q["anchors_per_hour"],
                               "used": len(st["anchor"]), "retry_after": retry}
        day = time.strftime("%Y-%m-%d")
        cap = int(q.get("proxy_mb_per_day") or 0) * 1024 * 1024
        if cap and st["bytes"].get(day, 0) >= cap:
            return False, {"scope": "proxy_mb_per_day", "limit": q["proxy_mb_per_day"],
                           "used": st["bytes"].get(day, 0) // (1024 * 1024), "retry_after": 3600}
        return True, None

    def _quota_fail(self, acct, detail) -> None:
        body = json.dumps({"ok": False, "error": "quota", "account": acct.get("id"),
                           "label": acct.get("label"), **detail}).encode()
        self.send_response(429)
        self.send_header("Content-Type", "application/json")
        self.send_header("Retry-After", str(detail.get("retry_after", 60)))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _record_request(self, acct, endpoint: str) -> None:
        if not acct:
            return
        st = _usage_bucket(acct["id"])
        now = time.monotonic()
        if endpoint == "/collab/stream":
            return  # one long-lived connection, not a request burst
        if endpoint == "/collab/publish":
            st["collab"].append(now)
            append_usage({"ts": time.time(), "account": acct["id"], "ep": endpoint, "m": "POST"})
            return
        st["req"].append(now)
        if endpoint == "/scan":
            st["scan"].append(now)
        elif endpoint == "/anchors" and self.command == "POST":
            st["anchor"].append(now)
        append_usage({"ts": time.time(), "account": acct["id"], "ep": endpoint, "m": self.command})

    def _add_bytes(self, n: int) -> None:
        if n <= 0:
            return
        ident = getattr(self, "identity", None)
        acct = ident.get("account") if ident else None
        if not acct:
            return
        st = _usage_bucket(acct["id"])
        day = time.strftime("%Y-%m-%d")
        st["bytes"][day] = st["bytes"].get(day, 0) + int(n)
        append_usage({"ts": time.time(), "account": acct["id"], "bytes": int(n)})

    def _session_for(self, supplied: str | None) -> dict | None:
        if not supplied:
            return None
        th = token_sha256(supplied)
        now = time.time()
        with SESSIONS_LOCK:
            sess = SESSIONS.get(th)
            if sess is None:
                return None
            if sess["expires"] <= now:
                SESSIONS.pop(th, None)
                return None
            return dict(sess)

    def _login_allowed(self) -> bool:
        now = time.monotonic()
        with LOGIN_LOCK:
            dq = LOGIN_FAILURES.setdefault(self._client_key(), collections.deque())
            while dq and now - dq[0] > LOGIN_WINDOW:
                dq.popleft()
            return len(dq) < LOGIN_MAX_ATTEMPTS

    def _record_login_failure(self) -> None:
        now = time.monotonic()
        with LOGIN_LOCK:
            dq = LOGIN_FAILURES.setdefault(self._client_key(), collections.deque())
            dq.append(now)
            while dq and now - dq[0] > LOGIN_WINDOW:
                dq.popleft()

    def _clear_login_failures(self) -> None:
        with LOGIN_LOCK:
            LOGIN_FAILURES.pop(self._client_key(), None)

    def _login_post(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 4096:
            self._fail(413, "login body too large")
            return
        raw = self.rfile.read(length) if length else b""
        try:
            req = json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            self._fail(400, "body must be JSON")
            return
        if not isinstance(req, dict):
            self._fail(400, "body must be a JSON object")
            return
        username = str(req.get("username") or req.get("label") or "").strip()
        password = str(req.get("password") or "")
        if not username or not password:
            self._fail(400, "username and password are required")
            return
        if not self._login_allowed():
            body = json.dumps({"ok": False, "error": "too many attempts"}).encode()
            self.send_response(429)
            self.send_header("Content-Type", "application/json")
            self.send_header("Retry-After", "60")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        load_accounts()
        acct = next((a for a in ACCOUNTS if str(a.get("label") or "").lower() == username.lower()), None)
        if acct is None or not acct.get("enabled", True) or not verify_password(password, acct.get("password_hash")):
            self._record_login_failure()
            time.sleep(0.25)
            self._json(401, json.dumps({"ok": False, "error": "invalid username or password"}).encode())
            return
        assert acct is not None
        token = secrets.token_urlsafe(32)
        with SESSIONS_LOCK:
            SESSIONS[token_sha256(token)] = {
                "account": acct.get("id"),
                "label": acct.get("label"),
                "expires": time.time() + LOGIN_SESSION_TTL,
            }
        self._clear_login_failures()
        body = json.dumps({
            "ok": True,
            "authenticated": True,
            "mode": "password",
            "account": {"id": acct.get("id"), "label": acct.get("label")},
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header(
            "Set-Cookie",
            f"{LOGIN_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={LOGIN_SESSION_TTL}",
        )
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _logout_post(self) -> None:
        supplied = self._supplied_token()
        if supplied:
            with SESSIONS_LOCK:
                SESSIONS.pop(token_sha256(supplied), None)
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Set-Cookie", f"{LOGIN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _whoami(self) -> None:
        ident = self._identify()
        if not ident:
            mode = "accounts" if ACCOUNTS_FILE else "token"
            self._json(200, json.dumps({"authenticated": False, "mode": mode}).encode())
            return
        acct = ident.get("account")
        payload = {"authenticated": ident["kind"] in ("account", "token", "open"),
                   "mode": ident["kind"], "label": ident.get("label")}
        if acct:
            q = dict(DEFAULT_QUOTAS)
            q.update(acct.get("quotas") or {})
            st = _usage_bucket(acct["id"])
            now = time.monotonic()
            day = time.strftime("%Y-%m-%d")
            payload.update({
                "account": {"id": acct.get("id"), "label": acct.get("label"),
                            "enabled": acct.get("enabled", True), "quotas": q},
                "usage": {
                    "requests_last_min": sum(1 for t in st["req"] if now - t <= 60),
                    "scans_last_hour": sum(1 for t in st["scan"] if now - t <= 3600),
                    "anchors_last_hour": sum(1 for t in st["anchor"] if now - t <= 3600),
                    "collab_last_min": sum(1 for t in st["collab"] if now - t <= 60),
                    "bytes_today": st["bytes"].get(day, 0),
                },
            })
        self._json(200, json.dumps(payload).encode())

    def _gate(self, endpoint: str) -> bool:
        """Auth + per-account quotas + per-client rate limit."""
        ident = self._identify()
        if not ident:
            self._fail(403, "host service requires a valid token")
            return False
        if ident["kind"] == "disabled":
            self._fail(403, "account disabled")
            return False
        self.identity = ident
        self.token_label = ident.get("label")
        acct = ident.get("account")
        if acct:
            ok, detail = self._quota_check(acct, endpoint)
            if not ok:
                self._quota_fail(acct, detail)
                return False
        limits = {"/proxy": (120, 10.0), "/img": (120, 10.0),
                  "/api/hop": (240, 10.0), "/scan": (6, 60.0),
                  "/anchors": (10, 60.0), "/attest": (10, 60.0),
                  "/collab/publish": (900, 60.0), "/collab/stream": (30, 60.0)}
        limit, window = limits.get(endpoint, (60, 10.0))
        if not RATE.allow(self._client_key() + endpoint, limit, window):
            self._fail(429, "rate limited")
            return False
        self._record_request(acct, endpoint)
        return True

    def _target_allowed(self, target: str) -> bool:
        if ALLOW_PRIVATE:
            return True
        try:
            host = urlsplit(target).hostname or ""
        except ValueError:
            return False
        if not host:
            return False
        if is_private_host(host):
            self._fail(403, "private/loopback targets are blocked "
                            "(start with --allow-private for local development)")
            return False
        return True

    def log_message(self, format, *args):  # noqa: A002,A003
        """Access log with credentials redacted: the bootstrap URL carries a token."""
        try:
            text = str(format) % args
        except Exception:  # noqa: BLE001
            text = str(format)
        text = re.sub(r"(token=)[^&\s\"]+", r"\1[REDACTED]", text)
        sys.stderr.write("%s - - [%s] %s\n" % (self.address_string(), self.log_date_time_string(), text))

    def end_headers(self):
        try:
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
        except Exception:  # noqa: BLE001
            pass
        super().end_headers()

    def _scan_text(self, targets, ports, flag_args):
        """Run real nmap (dynamic results); fall back to the stub only if nmap is absent."""
        nmap = shutil.which("nmap")
        if nmap:
            try:
                r = subprocess.run([nmap] + list(flag_args) + [targets],
                                   capture_output=True, timeout=180)
                if r.returncode == 0 and r.stdout.strip():
                    return r.stdout.decode("utf-8", "replace")
                self.send_error(500, "nmap scan produced no output")
                return None
            except subprocess.TimeoutExpired:
                self.send_error(504, "nmap scan timed out")
                return None
            except Exception as e:  # noqa: BLE001
                self.send_error(500, f"nmap failed: {e}")
                return None
        # No nmap installed -> stub (demo/fixed data) so the app still works.
        try:
            stub = subprocess.run(
                [sys.executable, str(STUB_NMAP), targets, "--ports", ports],
                capture_output=True, timeout=60, check=True)
            return stub.stdout.decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001
            self.send_error(500, f"stub nmap failed: {e}")
            return None

    def _scan_get(self):
        qs = parse_qs(urlsplit(self.path).query)
        targets = (qs.get("targets") or [""])[0]
        ports = (qs.get("ports") or ["22,80,443"])[0]
        if not targets:
            self.send_error(400, "missing targets parameter")
            return
        if not ports.strip():
            ports = "22,80,443"
        flags = (qs.get("flags") or [""])[0].strip()
        if flags:
            flag_args = flags.split()  # caller supplied the full flag string
        else:
            flag_args = ["-Pn", "-sT"]
            if ports.strip():
                flag_args += ["-p", ports]
        # Non-root hosts cannot do OS/SYN/UDP/ACK/FIN/XMAS detection: nmap QUITs
        # with no output for -O/-A/-sS/-sU/-sA/-sN/-sF/-sX without privileges
        # (the proxy would 500). Degrade those flags so the scan still returns
        # ports. Root hosts get the full, unmodified flags.
        import os as _os
        if _os.geteuid() != 0:
            _san = []
            for _a in flag_args:
                if _a in ("-O", "--osscan", "--osscan-guess", "--osscan-limit", "--osscan-feedback"):
                    continue
                if _a == "-A":
                    _san += ["-sV", "-sC"]
                elif _a in ("-sS", "-sU", "-sA", "-sN", "-sF", "-sX"):
                    _san.append("-sT")
                else:
                    _san.append(_a)
            flag_args = _san
        # Sensible speed/robustness defaults; never override what the caller asked for.
        # A 5s per-host cap is great for fast port scans but truncates version/OS
        # detection (-sV/-O/-A), which legitimately takes longer per host — skip it then.
        slow_detect = any(a in ("-sV", "-O", "-A", "--version-all") or a.startswith("--osscan") for a in flag_args)
        # Size the per-host cap to the work: version/OS detection (-sV/-O/-A) and
        # large port lists (e.g. 1-1024) need more than 5s, or the host gets
        # skipped/truncated early and shows no open ports.
        _p = None
        for _i, _a in enumerate(flag_args):
            if _a == "-p" and _i + 1 < len(flag_args):
                _p = flag_args[_i + 1]; break
        _n = 0
        for _tok in (_p or "").split(","):
            _tok = _tok.strip()
            if not _tok:
                continue
            if "-" in _tok:
                try:
                    _a2, _b2 = _tok.split("-", 1); _n += max(0, int(_b2) - int(_a2) + 1)
                except Exception:
                    _n += 1
            else:
                _n += 1
        _ht = "30s" if (slow_detect or _n > 256) else "5s"
        if not any(a == "--host-timeout" or a.startswith("--host-timeout=") for a in flag_args):
            flag_args += ["--host-timeout", _ht]
        if not any(a == "--max-retries" or a.startswith("--max-retries=") for a in flag_args):
            flag_args += ["--max-retries", "1"]
        if not any(a == "--min-rate" or a.startswith("--min-rate=") for a in flag_args):
            flag_args += ["--min-rate", "1000"]
        if not any(re.fullmatch(r"-T[0-5]", a) for a in flag_args):
            flag_args += ["-T4"]
        nmap_text = self._scan_text(targets, ports, flag_args)
        if nmap_text is None:
            return
        try:
            body = _scan_json(nmap_text)
            json.loads(body)  # validate it is a JSON array
        except Exception as e:  # noqa: BLE001
            self.send_error(500, f"svl scan failed: {e}")
            return
        data = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _scan_post(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        nmap_text = body.decode("utf-8", "replace")
        if not nmap_text.strip():
            self.send_error(400, "empty request body (expected nmap text)")
            return
        try:
            out = _scan_json(nmap_text)
            json.loads(out)
        except Exception as e:  # noqa: BLE001
            self.send_error(500, f"svl scan failed: {e}")
            return
        data = out.encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # ---- collaboration relay ---------------------------------------------
    def _collab_stream(self):
        """SSE: replay missed events, then stream the room until the client goes."""
        qs = parse_qs(urlsplit(self.path).query)
        room = (qs.get("room") or [""])[0]
        if not _collab_room_name(room):
            self._fail(400, "room must match [A-Za-z0-9._-]{1,64}")
            return
        room = str(room)
        sid = ((qs.get("sid") or [""])[0] or "")[:64]
        since = 0
        for raw in [(qs.get("since") or ["0"])[0], self.headers.get("Last-Event-ID") or "0"]:
            try:
                since = max(since, int(raw))
            except (TypeError, ValueError):
                pass
        ident = getattr(self, "identity", None) or self._identify() or {}
        acct = ident.get("account") or {}
        author = {"id": acct.get("id") or (ident.get("label") or "guest"),
                  "label": ident.get("label") or "guest"}
        sub = {"q": queue.Queue(maxsize=128), "author": author, "sid": sid,
               "joined": time.time()}
        with COLLAB_LOCK:
            rm = _collab_room(room)
            if len(rm["subs"]) >= COLLAB_MAX_SUBS:
                self._fail(429, "room is full (%d clients)" % COLLAB_MAX_SUBS)
                return
            rm["subs"].append(sub)
            replay = [r for r in list(rm["events"]) if r["seq"] > since]
            hello = {"seq": rm["seq"], "ts": time.time(), "by": author,
                     "event": {"type": "hello", "sid": sid, "doc": rm["doc"],
                               "peers": [{"label": s["author"]["label"], "sid": s["sid"]}
                                         for s in rm["subs"]]}}
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(_collab_frame(hello))
            for rec in replay:
                self.wfile.write(_collab_frame(rec))
            self.wfile.flush()
            deadline = time.time() + COLLAB_STREAM_SECONDS
            while time.time() < deadline:
                try:
                    frame = sub["q"].get(timeout=15)
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    continue
                if frame is None:
                    break
                self.wfile.write(frame)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            with COLLAB_LOCK:
                if sub in rm["subs"]:
                    rm["subs"].remove(sub)
                rm["seq"] += 1
                rec = {"seq": rm["seq"], "ts": time.time(), "by": author,
                       "event": {"type": "leave", "sid": sid}}
                rm["events"].append(rec)
                _collab_broadcast(rm, _collab_frame(rec))
            self.close_connection = True

    def _collab_post(self):
        """Publish one event; the server stamps seq and the author identity."""
        length = int(self.headers.get("Content-Length") or 0)
        if length > COLLAB_MAX_EVENT:
            self._fail(413, "collab event too large")
            return
        raw = self.rfile.read(length) if length else b""
        try:
            req = json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            self._fail(400, "body must be JSON")
            return
        if not isinstance(req, dict):
            self._fail(400, "body must be a JSON object")
            return
        room, event = req.get("room"), req.get("event")
        sid = (req.get("sid") or "")[:64]
        if not _collab_room_name(room) or not isinstance(event, dict):
            self._fail(400, "need {room, event}")
            return
        room = str(room)
        etype = event.get("type")
        if not isinstance(etype, str) or not etype or len(etype) > 32:
            self._fail(400, "event.type must be a short string")
            return
        if isinstance(event.get("text"), str) and len(event["text"]) > COLLAB_MAX_TEXT:
            self._fail(413, "document text too large")
            return
        ident = getattr(self, "identity", None) or self._identify() or {}
        acct = ident.get("account") or {}
        author = {"id": acct.get("id") or (ident.get("label") or "guest"),
                  "label": ident.get("label") or "guest"}
        event["by"] = author
        event["sid"] = sid
        ts = time.time()
        with COLLAB_LOCK:
            rm = _collab_room(room)
            rm["seq"] += 1
            rec = {"seq": rm["seq"], "ts": ts, "by": author, "event": event}
            rm["events"].append(rec)
            if isinstance(event.get("text"), str) and etype in ("state", "sync", "hello"):
                rm["doc"] = {"text": event["text"], "version": event.get("version") or 0,
                             "ts": event.get("ts") or ts, "by": author, "sid": sid}
            _collab_append(room, rec)
            if rm["seq"] % 200 == 0:
                _collab_compact(room, rm)
            _collab_broadcast(rm, _collab_frame(rec))
            seq, peers = rm["seq"], len(rm["subs"])
        self._json(200, json.dumps({"ok": True, "seq": seq, "peers": peers}).encode())

    def _qdozer(self, method, body=None):
        """Forward /qdz/* to the qdozer cluster service (host-side fork pool)."""
        import urllib.request
        import urllib.error

        base = os.environ.get("QMS_QDOZER_URL", "http://127.0.0.1:8791").rstrip("/")
        sub = self.path.split("?", 1)[0][len("/qdz"):] or "/status"
        url = base + (self.path[len("/qdz"):] or "/status")
        req = urllib.request.Request(base + (self.path[len("/qdz"):]), data=body, method=method)
        if body is not None:
            ctype = self.headers.get("Content-Type") or "application/json"
            req.add_header("Content-Type", ctype)
        try:
            with urllib.request.urlopen(req, timeout=240) as r:
                payload = r.read()
                code = r.status
                ctype = r.headers.get("Content-Type", "application/json")
        except urllib.error.HTTPError as e:
            payload = e.read()
            code = e.code
            ctype = e.headers.get("Content-Type", "application/json")
        except Exception as e:
            payload = json.dumps({"ok": False, "error": "qdozer cluster offline: " + str(e)}).encode()
            code = 503
            ctype = "application/json"
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def _is_wg_path(self, path: str) -> bool:
        return (path == "/wg.html"
                or path in ("/wg_app.js", "/wg.css")
                or path.startswith("/api/wg/"))

    def _wg_proxy(self, method: str = "GET", body: bytes | None = None) -> None:
        """Proxy the workgroup app/API to its own server, preserving cookies.

        The browser sees the workgroup app on port 8000; the workgroup server
        listens on WG_UPSTREAM (8765 by default; 8001 is the SSH bridge).  Forwarding the original Host
        and X-Forwarded-* headers keeps its same-origin CSRF check happy.
        """
        upstream = urlsplit(WG_UPSTREAM)
        if not upstream.hostname:
            self._fail(502, "workgroup upstream is not configured")
            return
        conn_cls = http.client.HTTPSConnection if upstream.scheme == "https" else http.client.HTTPConnection
        conn = conn_cls(upstream.hostname, upstream.port or (443 if upstream.scheme == "https" else 80), timeout=20)
        headers = {
            "Host": self.headers.get("Host") or f"{upstream.hostname}:{conn.port}",
            "Accept": self.headers.get("Accept") or "*/*",
            "Connection": "close",
            "X-Forwarded-Host": self.headers.get("Host") or "",
            "X-Forwarded-Proto": self.headers.get("X-Forwarded-Proto") or ("https" if upstream.scheme == "https" else "http"),
        }
        for h in ("Cookie", "Content-Type", "Origin", "Referer", "Authorization", "Accept-Language"):
            v = self.headers.get(h)
            if v:
                headers[h] = v
        if body is not None:
            headers["Content-Length"] = str(len(body))
            headers.setdefault("Content-Type", "application/json")
        try:
            conn.request(method, self.path, body=body, headers=headers)
            resp = conn.getresponse()
            resp_body = resp.read()
            out_headers = resp.getheaders()
            status = resp.status
        except Exception as exc:  # connection refused, timeout, bad upstream
            self._fail(502, f"workgroup proxy error: {exc}")
            return
        finally:
            conn.close()
        self.send_response(status)
        for k, v in out_headers:
            lk = k.lower()
            if lk in HOP_BY_HOP or lk in ("content-length", "transfer-encoding"):
                continue
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(resp_body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if method != "HEAD":
            self.wfile.write(resp_body)

    def do_GET(self):  # noqa: N802 (http.server naming)
        path = self.path.split("?", 1)[0]
        if self._is_wg_path(path):
            self._wg_proxy("GET")
            return
        if path == "/logout":
            self._logout_post()
            return
        if path == "/login":
            self._fail(405, "POST /login is required")
            return
        if path in PROTECTED_PATHS:
            if not self._gate(path):
                return
        elif path in ("/", "/qminsky_os.html"):
            qs = parse_qs(urlsplit(self.path).query)
            supplied = (qs.get("token") or [""])[0]
            ident = self._identify(supplied) if supplied else None
            if ident and ident["kind"] in ("account", "token", "open"):
                self.send_response(302)
                self.send_header("Set-Cookie",
                                 "qms_token=" + supplied +
                                 "; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000")
                self.send_header("Location", path)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if ACCOUNTS_FILE:
                # No credential yet: serve the desktop shell so its boot gate
                # can show the username/password form and call /login (which
                # sets the same HttpOnly cookie). Host services stay gated.
                pass
            elif PROXY_TOKEN or TOKENS:
                self._fail(401, "open /qminsky_os.html?token=<QMS_PROXY_TOKEN> once")
                return
        if path == "/whoami":
            self._whoami()
            return
        if path == "/anchors":
            self._anchor_get()
            return
        if path == "/manifest":
            self._manifest_get()
            return
        if path == "/attest":
            self._attest_get()
            return
        if path == "/collab/stream":
            self._collab_stream()
            return
        if path == "/scan":
            self._scan_get()
            return
        if path.startswith("/qdz/"):
            self._qdozer("GET")
            return
        if path == "/proxy":
            self._proxy("GET")
            return
        if path == "/img":
            self._img()
            return
        super().do_GET()

    def do_POST(self):  # noqa: N802
        path = self.path.split("?", 1)[0]
        if self._is_wg_path(path):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else None
            self._wg_proxy("POST", body)
            return
        if path == "/login":
            self._login_post()
            return
        if path == "/logout":
            self._logout_post()
            return
        if path in PROTECTED_PATHS and not self._gate(path):
            return
        length = int(self.headers.get("Content-Length") or 0)
        cap = 1_000_000 if path == "/proxy" else 2_000_000
        if length > cap:
            self._fail(413, "request body too large")
            return
        if path.startswith("/qdz/"):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else None
            self._qdozer("POST", body)
            return
        if path == "/anchors":
            self._anchor_post()
            return
        if path == "/attest":
            self._attest_post()
            return
        if path == "/collab/publish":
            self._collab_post()
            return
        if path == "/scan":
            self._scan_post()
            return
        if self.path.split("?", 1)[0] == "/api/hop":
            self._hop()
            return
        if self.path.split("?", 1)[0] == "/proxy":
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else None
            ctype = self.headers.get("Content-Type")
            extra = {"Content-Type": ctype} if ctype else None
            self._proxy("POST", body, extra)
            return
        self.send_error(405, "Method Not Allowed")

    def do_HEAD(self):  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path in PROTECTED_PATHS and not self._gate(path):
            return
        if path == "/proxy":
            self._proxy("GET", head_only=True)
            return
        if path == "/img":
            self._img(head_only=True)
            return
        super().do_HEAD()

    def _target(self):
        qs = parse_qs(urlsplit(self.path).query)
        target = (qs.get("url") or [""])[0]
        if not target:
            self._fail(400, "missing url parameter")
            return None
        if not target.lower().startswith(("http://", "https://")):
            self._fail(400, "url must start with http:// or https://")
            return None
        try:
            urlsplit(target).port
        except ValueError:
            self._fail(400, "bad port in url")
            return None
        return target

    def _fetch(self, target, method="GET", body=None, extra_headers=None,
              timeout=15, max_body=None):
        """Open a connection to target and return (status, reason, headers, body).

        The body is dechunked/decompressed-by-http.client as appropriate; the
        caller decides how to frame it for the engine or the <img> element.
        """
        u = urlsplit(target)
        scheme = u.scheme.lower()
        host = u.hostname or ""
        if not ALLOW_PRIVATE and host and is_private_host(host):
            raise ValueError("private address blocked")
        try:
            port = u.port or (443 if scheme == "https" else 80)
        except ValueError:
            raise ValueError("bad port in url")
        path = u.path or "/"
        if u.query:
            path += "?" + u.query
        host_header = f"{host}:{port}" if port not in (80, 443) else host
        headers = {
            "Host": host_header,
            "Accept": "*/*",
            "Connection": "close",
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        }
        if method != "GET":
            headers["Content-Length"] = str(len(body or b""))
        if extra_headers:
            for k, v in extra_headers.items():
                if k.lower() in ("host", "connection", "content-length", "transfer-encoding"):
                    continue
                headers[k] = v
        if method == "POST":
            headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
        cookie = _cookie_header(target)
        if cookie:
            headers["Cookie"] = cookie
        if scheme == "https":
            conn = http.client.HTTPSConnection(host, port, timeout=timeout)
        else:
            conn = http.client.HTTPConnection(host, port, timeout=timeout)
        try:
            conn.request(method, path, body=body, headers=headers)
            resp = conn.getresponse()
            if max_body is None:
                resp_body = resp.read()
            else:
                resp_body = resp.read(max_body + 1)
                if len(resp_body) > max_body:
                    raise ValueError("limit")
            out_headers = resp.getheaders()
            _store_cookies(target, out_headers)
            return resp.status, resp.reason, out_headers, resp_body
        finally:
            conn.close()

    def _fetch_follow(self, target, method="GET", body=None, extra_headers=None,
                     timeout=15, max_body=None, max_hops=5):
        """Fetch target, following redirects up to max_hops.

        Returns the final (status, reason, headers, body). Without this the
        engine sees a bare 301/302 and the browser shows the redirect page
        instead of the destination (google.com is the common case).
        """
        url = target
        status = reason = None
        headers = resp_body = None
        for hop in range(max_hops + 1):
            status, reason, headers, resp_body = self._fetch(
                url, method, body, extra_headers, timeout=timeout, max_body=max_body)
            if status not in (301, 302, 303, 307, 308):
                return status, reason, headers, resp_body
            location = next((v for k, v in headers if k.lower() == "location"), None)
            if not location or hop >= max_hops:
                return status, reason, headers, resp_body
            next_url = urljoin(url, location)
            if status == 303 or (status in (301, 302) and method == "POST"):
                method = "GET"
                body = None
                if extra_headers:
                    extra_headers = {k: v for k, v in extra_headers.items()
                                     if k.lower() not in ("content-type", "content-length")}
            # 307/308 and GET redirects keep the method and body.
            url = next_url
        return status, reason, headers, resp_body

    def _proxy(self, method="GET", body=None, extra_headers=None, head_only: bool = False) -> None:
        target = self._target()
        if target is None:
            return
        if not self._target_allowed(target):
            return
        try:
            status, reason, headers, resp_body = self._fetch_follow(target, method, body, extra_headers)
        except Exception as exc:  # DNS, refused, TLS, timeout
            self._fail(502, f"proxy error: {exc}")
            return
        # Rebuild a raw HTTP response for the wasm adapter.  Drop hop-by-hop
        # and transfer-encoding, and state the real (dechunked) length.
        raw = bytearray(f"HTTP/1.1 {status} {reason}\r\n".encode())
        for k, v in headers:
            lk = k.lower()
            if lk in HOP_BY_HOP or lk in ("transfer-encoding", "content-length"):
                continue
            raw += f"{k}: {v}\r\n".encode()
        raw += f"Content-Length: {len(resp_body)}\r\nConnection: close\r\n\r\n".encode()
        raw += resp_body
        data = bytes(raw)
        self._add_bytes(len(data))
        if head_only:
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _hop_error(self, error: str) -> None:
        meta = json.dumps({"error": error}, separators=(",", ":")).encode()
        frame = len(meta).to_bytes(4, "big") + meta
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(frame)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(frame)

    def _hop(self) -> None:
        """Implement the tinybrowser hop transport: POST JSON, framed response."""
        length = int(self.headers.get("Content-Length") or 0)
        try:
            req = json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            self._fail(400, "bad hop json")
            return
        url = req.get("url") or ""
        if not url.lower().startswith(("http://", "https://")):
            self._hop_error("connect")
            return
        method = (req.get("method") or "GET").upper()
        headers = req.get("headers") or []
        body = None
        encoded_body = req.get("body")
        if encoded_body:
            try:
                body = base64.b64decode(encoded_body)
            except Exception:
                self._hop_error("connect")
                return
        try:
            max_body = int(req.get("maxBodyBytes") or 10_000_000)
            timeout_ms = int(req.get("timeoutMs") or 15000)
        except (TypeError, ValueError):
            self._hop_error("connect")
            return
        hdrs = {}
        for k, v in headers:
            lk = k.lower()
            if lk in HOP_BY_HOP or lk in ("host", "content-length", "transfer-encoding"):
                continue
            hdrs[k] = v
        try:
            status, _reason, upstream_headers, resp_body = self._fetch_follow(
                url, method, body, hdrs,
                timeout=max(1.0, min(30.0, timeout_ms / 1000.0)),
                max_body=max_body,
            )
        except TimeoutError:
            self._hop_error("timeout")
            return
        except ValueError as exc:
            self._hop_error("limit" if "limit" in str(exc) else "connect")
            return
        except Exception:
            self._hop_error("connect")
            return
        if len(resp_body) > max_body:
            self._hop_error("limit")
            return
        out_headers = [
            [k, v] for k, v in upstream_headers
            if k.lower() not in HOP_BY_HOP
            and k.lower() not in ("transfer-encoding", "content-length")
        ]
        out_headers.append(["Content-Length", str(len(resp_body))])
        meta = json.dumps(
            {"status": status, "http2": False, "headers": out_headers},
            separators=(",", ":"),
        ).encode()
        frame = len(meta).to_bytes(4, "big") + meta + resp_body
        self._add_bytes(len(frame))
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(frame)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(frame)

    def _img(self, head_only: bool = False) -> None:
        """Proxy an image resource so the OS <img> element can fetch bytes
        directly (not through the wasm text transcript)."""
        target = self._target()
        if target is None:
            return
        if not self._target_allowed(target):
            return
        try:
            status, reason, headers, resp_body = self._fetch_follow(target)
        except Exception as exc:  # DNS, refused, TLS, timeout
            self._fail(502, f"proxy error: {exc}")
            return
        ctype = "application/octet-stream"
        for k, v in headers:
            if k.lower() == "content-type":
                ctype = v
                break
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(resp_body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if not head_only:
            self.wfile.write(resp_body)

    def _json(self, code: int, payload: bytes) -> None:
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _anchor_get(self) -> None:
        rec = None
        try:
            with open(ANCHOR_FILE, "r", encoding="utf-8") as f:
                lines = [ln for ln in f if ln.strip()]
            if lines:
                rec = json.loads(lines[-1])
        except FileNotFoundError:
            rec = None
        except Exception as exc:  # noqa: BLE001
            self._fail(500, f"anchor read failed: {exc}")
            return
        self._json(200, json.dumps({"ok": True, "exists": rec is not None,
                                    "anchor": rec, "path": ANCHOR_FILE}).encode())

    def _anchor_post(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_ANCHOR_BYTES:
            self._fail(413, "anchor body too large")
            return
        try:
            req = json.loads(self.rfile.read(length) or b"{}")
        except Exception:  # noqa: BLE001
            self._fail(400, "bad anchor json")
            return
        count = req.get("count")
        head = req.get("head")
        if not isinstance(count, int) or isinstance(count, bool) or count < 0 or count > 10**9:
            self._fail(400, "count must be a non-negative integer")
            return
        if not isinstance(head, str) or not re.fullmatch(r"[0-9a-fA-F]{16,128}", head):
            self._fail(400, "head must be 16-128 hex characters")
            return
        rec = {
            "count": count,
            "head": head.lower(),
            "ts": req.get("ts"),
            "key": req.get("key"),
            "by": getattr(self, "token_label", None) or "open",
            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        try:
            d = os.path.dirname(ANCHOR_FILE)
            if d:
                os.makedirs(d, exist_ok=True)
            with open(ANCHOR_FILE, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, separators=(",", ":")) + "\n")
                f.flush()
                os.fsync(f.fileno())
        except Exception as exc:  # noqa: BLE001
            self._fail(500, f"anchor write failed: {exc}")
            return
        print(f"anchor stored: count {rec['count']} head {rec['head'][:16]}… by {rec['by']}", flush=True)
        self._json(200, json.dumps({"ok": True, "anchor": rec, "path": ANCHOR_FILE}).encode())

    # ---- session proof ------------------------------------------------------
    # _canonical must stay byte-identical to QMSAudit.canonical() in
    # site/audit_core.js: sorted keys, no whitespace, raw UTF-8.  The browser
    # hashes with it and the standalone verifier re-derives every digest with
    # the same rule, so any change here is a proof-format break.
    def _manifest_entries(self) -> list[dict]:
        out = []
        for dirpath, dirnames, filenames in os.walk(SITE):
            dirnames[:] = sorted(d for d in dirnames if d not in (".git", "node_modules", "__pycache__"))
            for fn in filenames:
                if not fn.lower().endswith(MANIFEST_EXTS):
                    continue
                p = Path(dirpath) / fn
                try:
                    blob = p.read_bytes()
                except OSError:
                    continue
                out.append({
                    "path": "/" + str(p.relative_to(SITE)).replace(os.sep, "/"),
                    "bytes": len(blob),
                    "sha256": hashlib.sha256(blob).hexdigest(),
                })
        out.sort(key=lambda e: e["path"])
        return out

    def _manifest_get(self) -> None:
        entries = self._manifest_entries()
        root = hashlib.sha256(_canonical(entries).encode()).hexdigest()
        self._json(200, json.dumps({
            "ok": True, "format": "QMS-MANIFEST/1", "count": len(entries),
            "root": root, "files": entries,
        }, ensure_ascii=False, separators=(",", ":")).encode())

    def _witness(self):
        """Load or create the host witness key; returns (priv, raw_b64, pem, fp)."""
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

        WITNESS_KEY.parent.mkdir(parents=True, exist_ok=True)
        if WITNESS_KEY.exists():
            priv = serialization.load_pem_private_key(WITNESS_KEY.read_bytes(), password=None)
        else:
            priv = Ed25519PrivateKey.generate()
            pem = priv.private_bytes(serialization.Encoding.PEM,
                                     serialization.PrivateFormat.PKCS8,
                                     serialization.NoEncryption())
            tmp = WITNESS_KEY.with_name(WITNESS_KEY.name + ".tmp")
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(pem)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, WITNESS_KEY)
        pub = priv.public_key()
        raw = pub.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        pem_pub = priv.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
        return priv, base64.b64encode(raw).decode(), pem_pub, hashlib.sha256(raw).hexdigest()[:16]

    def _attest_tail(self) -> tuple[int, str]:
        """Next sequence number and prev hash (sha256 of the previous raw line)."""
        prev, seq = WITNESS_GENESIS, 1
        if WITNESS_LOG.exists():
            lines = [ln for ln in WITNESS_LOG.read_text(encoding="utf-8").splitlines() if ln.strip()]
            if lines:
                last = json.loads(lines[-1])
                if not isinstance(last.get("seq"), int):
                    raise ValueError("witness log tail has no seq")
                seq = last["seq"] + 1
                prev = hashlib.sha256(lines[-1].encode()).hexdigest()
        return seq, prev

    def _attest_post(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_ATTEST_BYTES:
            self._fail(413, "attest body too large")
            return
        try:
            req = json.loads(self.rfile.read(length) or b"{}")
        except Exception:  # noqa: BLE001
            self._fail(400, "bad attest json")
            return
        stmt = req.get("statement")
        bad = _statement_error(stmt)
        if bad:
            self._fail(400, bad)
            return
        try:
            priv, pub_b64, pub_pem, fp = self._witness()
            seq, prev = self._attest_tail()
        except ImportError:
            self._fail(503, "witness unavailable: pip install cryptography")
            return
        except Exception as exc:  # noqa: BLE001
            self._fail(500, f"witness unavailable: {exc}")
            return
        at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        payload = {"alg": "ed25519", "at": at, "prev": prev, "seq": seq, "statement": stmt}
        sig = base64.b64encode(priv.sign(_canonical(payload).encode())).decode()
        rec = {"alg": "ed25519", "at": at, "prev": prev, "seq": seq,
               "statement": stmt, "pub": pub_b64, "sig": sig}
        try:
            with open(WITNESS_LOG, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n")
                f.flush()
                os.fsync(f.fileno())
        except Exception as exc:  # noqa: BLE001
            self._fail(500, f"witness write failed: {exc}")
            return
        print(f"attest: seq {seq} count {stmt['audit_count']} head {stmt['audit_head'][:12]}… key {fp}", flush=True)
        witness = dict(rec)
        witness["pubkey"] = pub_b64
        witness["pubkey_pem"] = pub_pem
        witness["key_fp"] = fp
        witness["log"] = str(WITNESS_LOG)
        self._json(200, json.dumps({"ok": True, "witness": witness}, ensure_ascii=False).encode())

    def _attest_get(self) -> None:
        rec = None
        try:
            if WITNESS_LOG.exists():
                lines = [ln for ln in WITNESS_LOG.read_text(encoding="utf-8").splitlines() if ln.strip()]
                if lines:
                    rec = json.loads(lines[-1])
            _, pub_b64, _, fp = self._witness()
        except ImportError:
            self._fail(503, "witness unavailable: pip install cryptography")
            return
        except Exception as exc:  # noqa: BLE001
            self._fail(500, f"witness read failed: {exc}")
            return
        self._json(200, json.dumps({"ok": True, "exists": rec is not None, "last": rec,
                                    "key_fp": fp, "log": str(WITNESS_LOG)}).encode())

    def _fail(self, code: int, msg: str) -> None:
        data = (msg + "\n").encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main() -> int:
    ap = argparse.ArgumentParser(description="Serve QMinSky OS with a host-side /proxy endpoint")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--token", default=os.environ.get("QMS_PROXY_TOKEN", ""),
                    help="require this token on /proxy, /img, /scan and /api/hop "
                         "(open /qminsky_os.html?token=<token> once to set the cookie)")
    ap.add_argument("--allow-private", action="store_true",
                    default=os.environ.get("QMS_ALLOW_PRIVATE", "") == "1",
                    help="allow proxy targets that resolve to private/loopback addresses (local dev)")
    ap.add_argument("--anchor-file",
                    default=os.environ.get("QMS_ANCHOR_FILE", os.path.expanduser("~/.qms/anchors.jsonl")),
                    help="append-only file for external audit-head pins")
    ap.add_argument("--tokens-file", default=os.environ.get("QMS_TOKENS_FILE", ""),
                    help="pilot tokens, one 'label:token' per line")
    ap.add_argument("--accounts-file", default=os.environ.get("QMS_ACCOUNTS_FILE", ""),
                    help="pilot accounts JSON from tools/qms_accounts.py (per-user quotas)")
    ap.add_argument("--usage-file",
                    default=os.environ.get("QMS_USAGE_FILE", os.path.expanduser("~/.qms/usage.jsonl")),
                    help="append-only usage log used to rebuild quotas after restart")
    ap.add_argument("--collab-dir",
                    default=os.environ.get("QMS_COLLAB_DIR", os.path.expanduser("~/.qms/collab")),
                    help="directory for durable collaboration room logs")
    args = ap.parse_args()
    global PROXY_TOKEN, ALLOW_PRIVATE, ANCHOR_FILE, TOKENS, ACCOUNTS_FILE, USAGE_FILE, COLLAB_DIR
    PROXY_TOKEN = (args.token or "").strip()
    ALLOW_PRIVATE = bool(args.allow_private)
    ANCHOR_FILE = os.path.abspath(os.path.expanduser(args.anchor_file))
    ACCOUNTS_FILE = os.path.abspath(os.path.expanduser(args.accounts_file)) if args.accounts_file else ""
    USAGE_FILE = os.path.abspath(os.path.expanduser(args.usage_file))
    COLLAB_DIR = os.path.abspath(os.path.expanduser(args.collab_dir))
    if args.tokens_file:
        try:
            with open(args.tokens_file, encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line or line.startswith("#"):
                        continue
                    label, sep, tok = line.partition(":")
                    if not sep:
                        label, tok = "token", line
                    label = label.strip() or "token"
                    tok = tok.strip()
                    if tok:
                        TOKENS[tok] = label
        except OSError as exc:
            print(f"tokens file: {exc}", file=sys.stderr)
            return 2
    load_accounts(force=True)
    load_usage()
    _start_ssh_bridge()
    handler = partial(ProxyHandler, directory=str(SITE))
    httpd = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"QMinSky OS on http://{args.host}:{args.port}/qminsky_os.html")
    print(f"host proxy: http://{args.host}:{args.port}/proxy?url=<http(s) url>")
    if PROXY_TOKEN:
        print("host services require the token: open /qminsky_os.html?token=<token> once")
    if ACCOUNTS_FILE:
        print(f"accounts: {len(ACCOUNTS)} from {ACCOUNTS_FILE} · usage {USAGE_FILE}")
    if ALLOW_PRIVATE:
        print("WARNING: proxy targets may resolve to private/loopback addresses (dev mode)")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())