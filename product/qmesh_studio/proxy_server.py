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
    """TCP<->WebSocket relay for the SVL RFB client app.

    The browser has no raw TCP, so the host owns the connection to the real
    VNC server and relays binary frames both ways.  JSON control frames are
    the same contract as the SSH bridge: {"t":"close"} ends the session and
    {"t":"exit","code":n} reports it.
    """
    try:
        qs = parse_qs(urlsplit(ws.request.path).query)
        host = (qs.get("host") or ["127.0.0.1"])[0]
        port = int((qs.get("port") or ["5900"])[0])
    except Exception:
        await ws.send(json.dumps({"t": "error", "msg": "bad VNC target"}))
        return
    try:
        reader, writer = await asyncio.open_connection(host, port)
    except Exception as exc:
        await ws.send(json.dumps({"t": "error", "msg": f"VNC connect failed: {exc}"}))
        return
    loop = asyncio.get_running_loop()
    state = {"close": False}

    async def _vnc_reader():
        try:
            while True:
                data = await reader.read(65536)
                if not data:
                    break
                await ws.send(data)
        except Exception as exc:
            print("vnc reader error:", exc, flush=True)
        finally:
            try:
                await ws.send(json.dumps({"t": "exit", "code": 0}))
            except Exception:
                pass

    async def _vnc_writer():
        try:
            while True:
                msg = await ws.recv()
                if isinstance(msg, bytes):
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

    def do_GET(self):  # noqa: N802 (http.server naming)
        path = self.path.split("?", 1)[0]
        if path == "/scan":
            self._scan_get()
            return
        if path == "/proxy":
            self._proxy("GET")
            return
        if path == "/img":
            self._img()
            return
        super().do_GET()

    def do_POST(self):  # noqa: N802
        if self.path.split("?", 1)[0] == "/scan":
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
        try:
            status, reason, headers, resp_body = self._fetch_follow(target)
        except Exception as exc:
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
    args = ap.parse_args()
    _start_ssh_bridge()
    handler = partial(ProxyHandler, directory=str(SITE))
    httpd = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"QMinSky OS on http://{args.host}:{args.port}/qminsky_os.html")
    print(f"host proxy: http://{args.host}:{args.port}/proxy?url=<http(s) url>")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())