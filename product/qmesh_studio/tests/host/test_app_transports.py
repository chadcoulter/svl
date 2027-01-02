#!/usr/bin/env python3
"""The desktop apps talk to the host with a cookie, not a header.

The OS is served with an HttpOnly `qms_token` cookie, so app transports
(fetch /proxy, POST /anchors, /scan) must be authorized from the cookie alone.
This test follows the real bootstrap redirect with a cookie jar and then makes
the same requests the apps make, with no X-QMS-Token header anywhere.

Run:  python3 tests/host/test_app_transports.py
"""
from __future__ import annotations

import http.cookiejar
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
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


def cli(*args):
    r = subprocess.run([PY, str(CLI)] + list(args), capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"cli failed: {r.stdout} {r.stderr}")
    return r.stdout


def main():
    with tempfile.TemporaryDirectory() as td:
        accounts = Path(td) / "accounts.json"
        usage = Path(td) / "usage.jsonl"
        anchors = Path(td) / "anchors.jsonl"
        cli("--file", str(accounts), "init")
        out = cli("--file", str(accounts), "add", "--label", "appuser",
                  "--anchors-per-hour", "5", "--scans-per-hour", "2")
        tok = next(line.split("token: ", 1)[1].strip()
                   for line in out.splitlines() if line.startswith("token: "))

        port = free_port()
        logpath = Path(td) / "server.log"
        logf = open(logpath, "w", encoding="utf-8")
        proc = subprocess.Popen(
            [PY, "proxy_server.py", "--port", str(port), "--accounts-file", str(accounts),
             "--usage-file", str(usage), "--anchor-file", str(anchors), "--allow-private"],
            cwd=str(PRODUCT), stdout=logf, stderr=logf,
        )
        base = f"http://127.0.0.1:{port}"
        try:
            for _ in range(120):
                try:
                    with urllib.request.urlopen(base + "/whoami", timeout=1):
                        break
                except Exception:
                    time.sleep(0.05)
            else:
                raise RuntimeError("server did not start")

            # Same opener the browser is: follow the bootstrap redirect, keep cookies.
            jar = http.cookiejar.CookieJar()
            opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

            with opener.open(base + "/qminsky_os.html?token=" + tok, timeout=10) as r:
                check("bootstrap serves the desktop", r.status == 200, r.status)
            names = {c.name for c in jar}
            check("bootstrap sets the qms_token cookie", "qms_token" in names, names)
            expires = [c.expires for c in jar if c.name == "qms_token"]
            check("cookie outlives the tab (Max-Age set)", bool(expires) and expires[0], expires)

            # No header: exactly what fetch('/whoami') and the chip do.
            with opener.open(base + "/whoami", timeout=10) as r:
                body = json.loads(r.read())
            check("cookie alone authenticates /whoami",
                  body.get("authenticated") is True and body.get("account", {}).get("label") == "appuser", body)

            # Browser app transport: /proxy authorized by cookie.
            target = base + "/whoami"
            with opener.open(base + "/proxy?url=" + urllib.parse.quote(target, safe=""), timeout=20) as r:
                proxied = r.read().decode("utf-8", "replace")
            check("cookie alone authorizes /proxy", "authenticated" in proxied, proxied[:160])

            # Audit app transport: POST + GET /anchors authorized by cookie.
            payload = json.dumps({"count": 3, "head": "c" * 64, "ts": "2026-12-13T00:00:00Z"}).encode()
            req = urllib.request.Request(base + "/anchors", data=payload, method="POST",
                                         headers={"Content-Type": "application/json"})
            with opener.open(req, timeout=10) as r:
                rec = json.loads(r.read())
            check("cookie alone authorizes POST /anchors",
                  rec.get("ok") and rec.get("anchor", {}).get("by") == "appuser", rec)
            with opener.open(base + "/anchors", timeout=10) as r:
                pin = json.loads(r.read())
            check("cookie alone reads the host pin back", pin.get("exists") and pin.get("anchor", {}).get("count") == 3, pin)

            # Nmap app transport: /scan counts against the account and refuses without a cookie.
            try:
                with urllib.request.urlopen(base + "/scan?targets=127.0.0.1&ports=9", timeout=10) as r:
                    code = r.status
            except urllib.error.HTTPError as e:
                code = e.code
            check("headerless /scan is refused", code == 403, code)

            logf.flush()
            text = logpath.read_text(encoding="utf-8", errors="replace")
            check("access log redacts the bootstrap token",
                  tok not in text and "[REDACTED]" in text, text[-300:])
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
            logf.close()

    if FAILS:
        print(f"RESULT FAIL ({len(FAILS)}): {', '.join(FAILS)}")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
