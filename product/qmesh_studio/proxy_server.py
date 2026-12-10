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
import http.client
import json
import re
import subprocess
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

try:
    import websockets
except ImportError:  # pragma: no cover - HTTP mode still works without the bridge
    websockets = None

HERE = Path(__file__).resolve().parent
SITE = HERE / "site"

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


class ProxyHandler(SimpleHTTPRequestHandler):
    """Static files for the site, plus /proxy?url=<absolute http(s) url>."""

    def do_GET(self):  # noqa: N802 (http.server naming)
        if self.path.split("?", 1)[0] == "/proxy":
            self._proxy()
            return
        super().do_GET()

    def do_HEAD(self):  # noqa: N802
        if self.path.split("?", 1)[0] == "/proxy":
            self._proxy(head_only=True)
            return
        super().do_HEAD()

    def _proxy(self, head_only: bool = False) -> None:
        qs = parse_qs(urlsplit(self.path).query)
        target = (qs.get("url") or [""])[0]
        if not target:
            self._fail(400, "missing url parameter")
            return
        if not target.lower().startswith(("http://", "https://")):
            self._fail(400, "url must start with http:// or https://")
            return
        u = urlsplit(target)
        scheme = u.scheme.lower()
        host = u.hostname or ""
        try:
            port = u.port or (443 if scheme == "https" else 80)
        except ValueError:
            self._fail(400, "bad port in url")
            return
        path = u.path or "/"
        if u.query:
            path += "?" + u.query
        host_header = f"{host}:{port}" if port not in (80, 443) else host
        headers = {
            "Host": host_header,
            "Accept": "*/*",
            "Connection": "close",
            "User-Agent": "qminsky-os-svl-fetch/1.0",
        }
        try:
            if scheme == "https":
                conn = http.client.HTTPSConnection(host, port, timeout=15)
            else:
                conn = http.client.HTTPConnection(host, port, timeout=15)
            conn.request("GET", path, headers=headers)
            resp = conn.getresponse()
            body = resp.read()
            raw = bytearray(f"HTTP/1.1 {resp.status} {resp.reason}\r\n".encode())
            for k, v in resp.getheaders():
                if k.lower() in HOP_BY_HOP or k.lower() == "transfer-encoding":
                    continue
                raw += f"{k}: {v}\r\n".encode()
            # The body above is dechunked by http.client, so state the real
            # length instead of forwarding a now-incorrect chunked header.
            raw += f"Content-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode()
            raw += body
        except Exception as exc:  # DNS, refused, TLS, timeout
            self._fail(502, f"proxy error: {exc}")
            return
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