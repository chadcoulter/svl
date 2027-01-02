#!/usr/bin/env python3
"""Two independent sessions share a room through the host relay.

Each client here is a separate cookie jar / account, which is what two
browsers look like to the server. The test covers publish -> deliver both
ways, the hello snapshot for a late joiner, replay from `since`, identity
stamping, and the guardrails (auth, size, quota, bad room/type).

Run:  python3 tests/host/test_collab_relay.py
"""
from __future__ import annotations

import http.cookiejar
import json
import queue
import socket
import subprocess
import sys
import tempfile
import threading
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


def account_token(accounts, label, **quota):
    args = ["--file", str(accounts), "add", "--label", label]
    for k, v in quota.items():
        args += ["--" + k.replace("_", "-"), str(v)]
    out = cli(*args)
    return next(line.split("token: ", 1)[1].strip()
                for line in out.splitlines() if line.startswith("token: "))


def opener_for(base, token):
    jar = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    with op.open(base + "/qminsky_os.html?token=" + token, timeout=10) as r:
        r.read()
    return op


class Stream(threading.Thread):
    """Reads SSE frames from one cookie session in the background."""

    def __init__(self, opener, url):
        super().__init__(daemon=True)
        self.opener = opener
        self.url = url
        self.events = queue.Queue()
        self.resp = None
        self.stop = threading.Event()
        self.error = None

    def run(self):
        try:
            self.resp = self.opener.open(self.url, timeout=30)
            for raw in self.resp:
                if self.stop.is_set():
                    break
                line = raw.decode("utf-8", "replace").strip()
                if line.startswith("data: "):
                    self.events.put(json.loads(line[6:]))
        except Exception as exc:  # noqa: BLE001
            self.error = str(exc)

    def next_event(self, timeout=6.0, skip=(), where=None):
        end = time.time() + timeout
        while time.time() < end:
            try:
                rec = self.events.get(timeout=0.2)
            except queue.Empty:
                continue
            if rec.get("event", {}).get("type") in skip:
                continue
            if where is not None and not where(rec):
                continue
            return rec
        return None

    def close(self):
        self.stop.set()
        try:
            if self.resp:
                self.resp.close()
        except Exception:  # noqa: BLE001
            pass


def publish(op, base, room, sid, event, expect=200):
    body = json.dumps({"room": room, "sid": sid, "event": event}).encode()
    req = urllib.request.Request(base + "/collab/publish", data=body, method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        with op.open(req, timeout=10) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read())
        except Exception:  # noqa: BLE001
            payload = {}
        return e.code, payload


def main():
    with tempfile.TemporaryDirectory() as td:
        accounts = Path(td) / "accounts.json"
        usage = Path(td) / "usage.jsonl"
        anchors = Path(td) / "anchors.jsonl"
        collab = Path(td) / "collab"
        cli("--file", str(accounts), "init")
        alice = account_token(accounts, "alice")
        bob = account_token(accounts, "bob")
        slow = account_token(accounts, "slowpoke", collab_per_min=2)

        port = free_port()
        proc = subprocess.Popen(
            [PY, "proxy_server.py", "--port", str(port), "--accounts-file", str(accounts),
             "--usage-file", str(usage), "--anchor-file", str(anchors),
             "--collab-dir", str(collab)],
            cwd=str(PRODUCT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        base = f"http://127.0.0.1:{port}"
        streams = []
        try:
            for _ in range(160):
                try:
                    with urllib.request.urlopen(base + "/whoami", timeout=1):
                        break
                except Exception:
                    time.sleep(0.05)
            else:
                raise RuntimeError("server did not start")

            op_a = opener_for(base, alice)
            op_b = opener_for(base, bob)

            # No cookie -> the stream is closed at the gate.
            try:
                urllib.request.urlopen(base + "/collab/stream?room=ops", timeout=5)
                code = 200
            except urllib.error.HTTPError as e:
                code = e.code
            check("stream without a session is refused", code == 403, code)

            sa = Stream(op_a, base + "/collab/stream?room=ops&sid=A1&since=0")
            sb = Stream(op_b, base + "/collab/stream?room=ops&sid=B1&since=0")
            streams += [sa, sb]
            sa.start()
            sb.start()
            time.sleep(0.4)

            # Both sessions get the room hello with their own identity.
            ha = sa.next_event()
            hb = sb.next_event()
            check("alice stream opens with hello", ha and ha.get("event", {}).get("type") == "hello", ha)
            check("bob stream opens with hello", hb and hb.get("event", {}).get("type") == "hello", hb)
            check("hello names alice's account", ha and ha.get("by", {}).get("label") == "alice", ha and ha.get("by"))

            # Alice -> Bob
            st, res = publish(op_a, base, "ops", "A1",
                              {"type": "state", "text": "hello from A", "version": 1, "ts": 1})
            check("alice publish accepted", st == 200 and res.get("ok"), (st, res))
            got = sb.next_event(where=lambda r: r.get("by", {}).get("label") == "alice")
            check("bob receives alice's edit",
                  got and got.get("event", {}).get("text") == "hello from A", got)
            check("relayed event carries alice's label", got and got.get("by", {}).get("label") == "alice", got and got.get("by"))
            check("relay stamps a monotonic seq", got and got.get("seq") == 1, got and got.get("seq"))

            # Bob -> Alice
            st, _ = publish(op_b, base, "ops", "B1",
                            {"type": "state", "text": "hello from B", "version": 2, "ts": 2})
            back = sa.next_event(where=lambda r: r.get("by", {}).get("label") == "bob")
            check("bob publish accepted", st == 200, st)
            check("alice receives bob's edit",
                  back and back.get("event", {}).get("text") == "hello from B", back)
            check("relayed event carries bob's label", back and back.get("by", {}).get("label") == "bob", back and back.get("by"))

            # A late joiner gets the snapshot immediately, and can replay the log.
            sc = Stream(op_a, base + "/collab/stream?room=ops&sid=A2&since=0")
            streams.append(sc)
            sc.start()
            hello = sc.next_event()
            snap_texts = []
            while True:
                rec = sc.next_event(timeout=1.0, skip=())
                if not rec:
                    break
                snap_texts.append(rec.get("event", {}).get("text"))
            check("late joiner gets the current document snapshot",
                  hello and hello.get("event", {}).get("doc", {}).get("text") == "hello from B",
                  hello and hello.get("event", {}).get("doc"))
            check("late joiner replays the missed edits", snap_texts == ["hello from A", "hello from B"], snap_texts)

            # Guardrails.
            st, body = publish(op_a, base, "ops", "A1", {"type": "x" * 40})
            check("bad event type is 400", st == 400, (st, body))
            st, body = publish(op_a, base, "no spaces allowed", "A1", {"type": "state"})
            check("bad room name is 400", st == 400, (st, body))
            big = {"type": "state", "text": "x" * (200 * 1024)}
            st, body = publish(op_a, base, "ops", "A1", big)
            check("oversize event is 413", st == 413, (st, body))

            op_s = opener_for(base, slow)
            codes = [publish(op_s, base, "quota", "S1", {"type": "presence", "caret": {"line": 1, "col": 1}})[0]
                     for _ in range(3)]
            check("collab_per_min quota fires", codes[:2] == [200, 200] and codes[2] == 429, codes)
            st, body = publish(op_s, base, "quota", "S1", {"type": "presence"})
            check("quota error names the scope", st == 429 and body.get("scope") == "collab_per_min", body)

            # Durability: room log and snapshot must survive a restart.
            for s in streams:
                s.close()
            streams = []
            proc.terminate()
            proc.wait(timeout=5)
            proc = subprocess.Popen(
                [PY, "proxy_server.py", "--port", str(port), "--accounts-file", str(accounts),
                 "--usage-file", str(usage), "--anchor-file", str(anchors),
                 "--collab-dir", str(collab)],
                cwd=str(PRODUCT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            for _ in range(160):
                try:
                    with urllib.request.urlopen(base + "/whoami", timeout=1):
                        break
                except Exception:
                    time.sleep(0.05)
            check("room log exists on disk", (collab / "ops.jsonl").exists(),
                  [p.name for p in collab.glob("*.jsonl")])
            mode = (collab / "ops.jsonl").stat().st_mode & 0o777 if (collab / "ops.jsonl").exists() else 0
            check("room log is not group/world readable", mode & 0o077 == 0, oct(mode))

            op_a2 = opener_for(base, alice)
            s3 = Stream(op_a2, base + "/collab/stream?room=ops&sid=A3&since=0")
            streams.append(s3)
            s3.start()
            hello2 = s3.next_event()
            texts = []
            while True:
                rec = s3.next_event(timeout=1.0)
                if not rec:
                    break
                if "text" in rec.get("event", {}):
                    texts.append(rec["event"]["text"])
            check("restart keeps the room snapshot",
                  hello2 and hello2.get("event", {}).get("doc", {}).get("text") == "hello from B", hello2)
            check("restart replays the room history",
                  texts == ["hello from A", "hello from B"], texts)
            st, res = publish(op_a2, base, "ops", "A3",
                              {"type": "state", "text": "after restart", "version": 3, "ts": 3})
            check("seq continues after a restart", st == 200 and res.get("seq") == 3, (st, res))
        finally:
            for s in streams:
                s.close()
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()

    if FAILS:
        print(f"RESULT FAIL ({len(FAILS)}): {', '.join(FAILS)}")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
