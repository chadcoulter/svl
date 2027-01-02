#!/usr/bin/env python3
"""Run the QMinSky OS proxy and its workgroup server together.

`make serve` starts both: proxy_server.py on --proxy-port (8000) and
wg_server.py on --wg-port (8765).  If a workgroup server is already listening
on that port it is reused instead of starting a second one.

Signals (Ctrl+C / SIGTERM) stop the processes this launcher started.
"""

from __future__ import annotations

import argparse
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen


def _wg_ready(port: int) -> bool:
    try:
        with urlopen(f"http://127.0.0.1:{port}/wg.html", timeout=1) as resp:
            return 200 <= resp.status < 300
    except Exception:
        return False


def _wait_for_wg(proc: subprocess.Popen, port: int, timeout: float = 8.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return False
        if _wg_ready(port):
            return True
        time.sleep(0.1)
    return False


def main(argv: list[str] | None = None) -> int:
    root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Run the OS proxy and workgroup server")
    parser.add_argument("--proxy-port", type=int, default=8000)
    parser.add_argument("--wg-port", type=int, default=8765)
    args = parser.parse_args(argv)

    wg_proc: subprocess.Popen | None = None
    if not _wg_ready(args.wg_port):
        accounts_path = Path(os.environ.get("QMS_ACCOUNTS_FILE", str(Path.home() / ".qms/accounts.json")))
        if not Path(accounts_path).exists():
            print(f"[serve] warning: accounts file not found: {accounts_path}\n"
                  f"[serve]   create accounts with: python3 tools/qms_accounts.py --file {accounts_path} init "
                  f"&& python3 tools/qms_accounts.py --file {accounts_path} add --label alice --password-stdin",
                  file=sys.stderr, flush=True)
        print(f"[serve] starting workgroup server on http://127.0.0.1:{args.wg_port}/wg.html", flush=True)
        wg_proc = subprocess.Popen(
            [sys.executable, str(root / "wg_server.py"), "--port", str(args.wg_port)],
            cwd=root,
        )
        if not _wait_for_wg(wg_proc, args.wg_port):
            code = wg_proc.poll()
            print(f"[serve] workgroup server failed to start (exit={code})", file=sys.stderr, flush=True)
            if wg_proc.poll() is None:
                wg_proc.terminate()
            return 1
    else:
        print(f"[serve] reusing workgroup server on http://127.0.0.1:{args.wg_port}/wg.html", flush=True)

    print(f"[serve] starting OS proxy on http://127.0.0.1:{args.proxy_port}/qminsky_os.html", flush=True)
    env = os.environ.copy()
    env["WG_UPSTREAM"] = f"http://127.0.0.1:{args.wg_port}"
    proxy = subprocess.Popen(
        [sys.executable, str(root / "proxy_server.py"), "--port", str(args.proxy_port)],
        cwd=root, env=env,
    )

    procs = [p for p in (wg_proc, proxy) if p is not None]
    stopping = False

    def _stop(_signum, _frame) -> None:
        nonlocal stopping
        if stopping:
            return
        stopping = True
        for p in procs:
            if p.poll() is None:
                p.terminate()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and any(p.poll() is None for p in procs):
            time.sleep(0.1)
        for p in procs:
            if p.poll() is None:
                p.kill()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    while True:
        if proxy.poll() is not None:
            if wg_proc is not None and wg_proc.poll() is None:
                wg_proc.terminate()
                try:
                    wg_proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    wg_proc.kill()
            return proxy.returncode or 0
        if wg_proc is not None and wg_proc.poll() is not None:
            print(f"[serve] workgroup server exited with {wg_proc.returncode}; stopping proxy", file=sys.stderr, flush=True)
            proxy.terminate()
            try:
                proxy.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proxy.kill()
            return wg_proc.returncode or 1
        time.sleep(0.2)


if __name__ == "__main__":
    raise SystemExit(main())