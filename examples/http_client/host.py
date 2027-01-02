#!/usr/bin/env python3
"""Wasmtime host for the SVL HTTP/1.1 client slice.

The host implements the byte-stream externs (net_connect/read/write/close)
and either a local TCP test server or a host-side HTTP(S) proxy.  SVL owns
the HTTP client logic; the proxy owns DNS, TCP, TLS and the upstream exchange.
This is deliberately not a browser adapter: a browser page has no raw TCP, so
wiring this into qminsky_os needs a WebSocket/fetch bridge later.
"""
import argparse
import http.client
import queue
import socket
import threading
import sys
import os
from urllib.parse import urlsplit

sys.path.insert(0, "/home/sudosudo/svl")
import wasmtime
from svl.compiler_wasm import compile_file_to_wasm


LISTEN = ("127.0.0.1", 18080)


def rd(mem, store, p, n):
    return mem.read(store, p, p + n)


def wr(mem, store, p, data):
    mem.write(store, data, p)


def append_lit(mem, store, dst, dlen, lit, cap):
    n = int.from_bytes(rd(mem, store, lit, 4), "little", signed=True)
    if n < 0 or dlen < 0 or dlen + n > cap:
        return -1
    raw = rd(mem, store, lit + 4, n)
    data = bytearray()
    for b in raw:
        data += int(b).to_bytes(4, "little", signed=True)
    wr(mem, store, dst + 4 * dlen, data)
    return dlen + n


def eq_lit(mem, store, p, n, lit):
    ln = int.from_bytes(rd(mem, store, lit, 4), "little", signed=True)
    if ln != n:
        return 0
    for i in range(n):
        w = int.from_bytes(rd(mem, store, lit + 4 + 4 * (i // 4),
                             lit + 8 + 4 * (i // 4)), "little", signed=True)
        ch = (w >> (8 * (i % 4))) & 0xFF
        pw = int.from_bytes(rd(mem, store, p + 4 * i, p + 4 * i + 4),
                            "little", signed=True)
        if (pw & 0xFF) != ch:
            return 0
    return 1


class Conn:
    def __init__(self, sock, mem, store):
        self.sock = sock
        self.mem = mem
        self.store = store
        self.q = queue.Queue()
        self.alive = True
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        try:
            while self.alive:
                data = self.sock.recv(65536)
                if not data:
                    self.q.put(None)
                    return
                self.q.put(data)
        except Exception:
            self.q.put(None)

    def read_words(self, buf, max_words):
        try:
            item = self.q.get(timeout=5.0)
        except queue.Empty:
            return -1
        if item is None:
            return 0
        n = min(len(item), max_words)
        for i in range(n):
            wr(self.mem, self.store, buf + 4 * i, bytes([item[i], 0, 0, 0]))
        return n

    def write_words(self, buf, n):
        data = bytearray()
        for i in range(n):
            w = rd(self.mem, self.store, buf + 4 * i, buf + 4 * i + 4)
            data.append(w[0])
        try:
            self.sock.sendall(bytes(data))
        except Exception:
            return -1
        return n

    def close(self):
        self.alive = False
        try:
            self.sock.close()
        except Exception:
            pass


class Server:
    def __init__(self):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(LISTEN)
        self.sock.listen(16)
        self.requests = []
        self.mode = "normal"
        self.thread = threading.Thread(target=self._accept, daemon=True)
        self.thread.start()

    def _response(self, path):
        if self.mode == "truncated":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    b"Content-Length: 100\r\nConnection: close\r\n\r\nhello")
        if self.mode == "badchunk":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    b"Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                    b"ZZ\r\nhello\r\n0\r\n\r\n")
        if self.mode == "wrongbody":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    b"Content-Length: 5\r\nConnection: close\r\n\r\nHELLO")
        if path == "/json":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                    b"Content-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}")
        if path == "/chunked":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    b"Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                    b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n")
        if path == "/nonl":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    b"Connection: close\r\n\r\nno length")
        if path == "/404":
            return (b"HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\n"
                    b"Content-Length: 7\r\nConnection: close\r\n\r\nmissing")
        if path == "/mixed":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    b"Content-Length: 5\r\nConnection: close\r\n\r\nhello")
        if path == "/empty":
            return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                    b"Content-Length: 0\r\nConnection: close\r\n\r\n")
        return (b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                b"Content-Length: 5\r\nConnection: close\r\n\r\nhello")

    def _handle(self, conn, addr):
        conn.settimeout(5.0)
        data = b""
        try:
            while b"\r\n\r\n" not in data:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                data += chunk
        except Exception:
            return
        head = data.split(b"\r\n\r\n", 1)[0]
        lines = head.split(b"\r\n")
        request_line = lines[0].decode("latin1")
        parts = request_line.split()
        path = parts[1] if len(parts) > 1 else "/"
        self.requests.append(request_line)
        conn.sendall(self._response(path))
        try:
            conn.close()
        except Exception:
            pass

    def _accept(self):
        while True:
            try:
                conn, addr = self.sock.accept()
            except Exception:
                return
            threading.Thread(target=self._handle, args=(conn, addr), daemon=True).start()


class Proxy:
    """Host-side HTTP(S) proxy: DNS + TCP + TLS live here, SVL sees plaintext."""

    def __init__(self, url):
        u = urlsplit(url)
        self.scheme = (u.scheme or "https").lower()
        self.host = u.hostname or ""
        self.port = u.port or (443 if self.scheme == "https" else 80)
        self.base_path = u.path or "/"
        if u.query:
            self.base_path += "?" + u.query
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(LISTEN)
        self.sock.listen(16)
        self.requests = []
        threading.Thread(target=self._accept, daemon=True).start()

    def _target(self, path):
        if self.base_path in ("", "/"):
            return path
        return self.base_path.rstrip("/") + (path if path.startswith("/") else "/" + path)

    def _forward(self, path):
        if self.scheme == "https":
            conn = http.client.HTTPSConnection(self.host, self.port, timeout=10)
        else:
            conn = http.client.HTTPConnection(self.host, self.port, timeout=10)
        target = self._target(path)
        headers = {"Host": self.host, "Connection": "close", "Accept": "*/*"}
        conn.request("GET", target, headers=headers)
        resp = conn.getresponse()
        body = resp.read()
        status, reason = resp.status, resp.reason
        out_headers = []
        for k, v in resp.getheaders():
            if k.lower() in ("transfer-encoding", "connection", "keep-alive",
                             "upgrade", "content-length"):
                continue
            out_headers.append((k, v))
        out_headers.append(("Content-Length", str(len(body))))
        out_headers.append(("Connection", "close"))
        raw = f"HTTP/1.1 {status} {reason}\r\n"
        for k, v in out_headers:
            raw += f"{k}: {v}\r\n"
        raw += "\r\n"
        conn.close()
        return raw.encode("latin1") + body

    def _handle(self, conn, addr):
        conn.settimeout(10)
        try:
            data = b""
            while b"\r\n\r\n" not in data:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                data += chunk
            head = data.split(b"\r\n\r\n", 1)[0]
            lines = head.split(b"\r\n")
            request_line = lines[0].decode("latin1")
            parts = request_line.split()
            path = parts[1] if len(parts) > 1 else "/"
            self.requests.append(request_line)
            conn.sendall(self._forward(path))
        except Exception as e:
            print(f"proxy error: {e}", file=sys.stderr)
        finally:
            try:
                conn.close()
            except Exception:
                pass

    def _accept(self):
        while True:
            try:
                conn, addr = self.sock.accept()
            except Exception:
                return
            threading.Thread(target=self._handle, args=(conn, addr), daemon=True).start()


class Host:
    def __init__(self, svl_path, mode="normal", upstream=None):
        self.src = open(svl_path).read()
        self.wat = compile_file_to_wasm(self.src, base_dir=os.path.dirname(os.path.abspath(svl_path)))
        self.engine = wasmtime.Engine()
        self.module = wasmtime.Module(self.engine, wasmtime.wat2wasm(self.wat))
        self.store = wasmtime.Store(self.engine)
        self.linker = wasmtime.Linker(self.engine)
        self.i32 = wasmtime.ValType.i32()
        self.upstream = upstream
        if upstream:
            self.server = Proxy(upstream)
        else:
            self.server = Server()
            self.server.mode = mode
        self.conns = {}
        self.next_fd = 1
        self.linker.define_func("env", "append_lit",
                               wasmtime.FuncType([self.i32] * 4, [self.i32]),
                               lambda d, dl, lit, cap: append_lit(self.mem, self.store, d, dl, lit, cap))
        self.linker.define_func("env", "net_connect",
                               wasmtime.FuncType([self.i32], [self.i32]),
                               self._net_connect)
        self.linker.define_func("env", "net_write",
                               wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]),
                               self._net_write)
        self.linker.define_func("env", "net_read",
                               wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]),
                               self._net_read)
        self.linker.define_func("env", "net_close",
                               wasmtime.FuncType([self.i32], [self.i32]),
                               self._net_close)
        self.linker.define_func("env", "out",
                               wasmtime.FuncType([self.i32, self.i32], [self.i32]),
                               self._out)
        self.linker.define_func("env", "probe",
                               wasmtime.FuncType([self.i32], [self.i32]),
                               lambda p: p)
        self.linker.define_func("env", "eq_lit",
                               wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]),
                               lambda p, n, lit: eq_lit(self.mem, self.store, p, n, lit))
        self.linker.define_func("env", "internet_mode",
                               wasmtime.FuncType([], [self.i32]),
                               lambda: 1 if self.upstream else 0)
        self.linker.define_func("env", "print",
                               wasmtime.FuncType([self.i32, self.i32], []),
                               self._print)
        self.linker.define_func("env", "print_int",
                               wasmtime.FuncType([self.i32], []),
                               self._print_int)
        self.instance = self.linker.instantiate(self.store, self.module)
        exports = self.instance.exports(self.store)
        self.mem = exports["memory"]
        self.entry = next(e.name for e in self.module.exports if e.name.endswith("_main"))

    def _net_connect(self, port):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(5.0)
        s.connect(("127.0.0.1", port))
        fd = self.next_fd
        self.next_fd += 1
        self.conns[fd] = Conn(s, self.mem, self.store)
        return fd

    def _net_write(self, fd, buf, n):
        c = self.conns.get(fd)
        if c is None:
            return -1
        return c.write_words(buf, n)

    def _net_read(self, fd, buf, n):
        c = self.conns.get(fd)
        if c is None:
            return -1
        return c.read_words(buf, n)

    def _net_close(self, fd):
        c = self.conns.pop(fd, None)
        if c is not None:
            c.close()
        return 0

    def _out(self, p, n):
        raw = rd(self.mem, self.store, p, 4 * n)
        sys.stdout.write("".join(chr(raw[4 * i]) for i in range(n)))
        sys.stdout.flush()
        return 0

    def _print(self, p, n):
        sys.stdout.write(rd(self.mem, self.store, p, n).decode("latin1"))
        sys.stdout.flush()

    def _print_int(self, v):
        sys.stdout.write(str(v))
        sys.stdout.flush()

    def run(self):
        rv = self.instance.exports(self.store)[self.entry](self.store)
        return rv


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("svl")
    ap.add_argument("--mode", default="normal")
    ap.add_argument("--url", default=None, help="host-side upstream URL (HTTPS/HTTP) for internet access")
    args = ap.parse_args()
    # The SVL source has a hard-coded PORT; keep the server on it for now.
    h = Host(args.svl, mode=args.mode, upstream=args.url)
    rv = h.run()
    print(f"\n[exit {rv}]")
    print(f"[requests: {h.server.requests}]")
    return 0 if rv == 0 else 1


if __name__ == "__main__":
    sys.exit(main())