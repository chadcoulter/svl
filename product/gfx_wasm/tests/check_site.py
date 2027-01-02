#!/usr/bin/env python3
"""Verify the deployable site/ directory against the build and the oracle.

Starts a local HTTP server on an ephemeral port serving site/, fetches every
artifact the browser loads, and checks:
  * manifest wasm_sha256 == the served gfx.wasm == build/gfx.wasm
  * manifest source_sha256 == gfx.svl
  * manifest page_sha256 == site/index.html
  * expected.json == the independent oracle render of scene.json (sha + fnv)
  * served scene.json == scene.json

This catches the stale-copy class of deployment failure (serving old artifacts)
without needing a browser.  The live browser check is in docs/browser_check.md.

Run:  python3 tests/check_site.py
"""
from __future__ import annotations

import functools
import hashlib
import http.server
import json
import os
import sys
import threading
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SITE = os.path.join(ROOT, "site")
sys.path.insert(0, ROOT)

import oracle  # noqa: E402
from png import fnv1a32  # noqa: E402


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):  # keep test output clean
        pass


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: str) -> str:
    with open(path, "rb") as f:
        return sha256_bytes(f.read())


def rgba(pixels) -> bytes:
    out = bytearray()
    for r, g, b in pixels:
        out += bytes((r, g, b, 255))
    return bytes(out)


def main() -> int:
    problems = []

    handler = functools.partial(_QuietHandler, directory=SITE)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{port}"

    def get(path: str) -> bytes:
        try:
            url = base + "/" + path.lstrip("/")
            with urllib.request.urlopen(url, timeout=5) as r:
                return r.read()
        except Exception as exc:  # noqa: BLE001
            problems.append(f"GET {path} failed: {exc}")
            return b""

    try:
        wasm = get("gfx.wasm")
        manifest = json.loads(get("manifest.json") or b"{}")
        expected = json.loads(get("expected.json") or b"{}")
        scene = json.loads(get("scene.json") or b"{}")
        page = get("index.html")

        if not wasm:
            print("FAIL: could not fetch gfx.wasm")
            for p in problems:
                print("  -", p)
            return 1

        build_wasm = open(os.path.join(ROOT, "build", "gfx.wasm"), "rb").read()
        if sha256_bytes(wasm) != manifest.get("wasm_sha256"):
            problems.append("served gfx.wasm != manifest.wasm_sha256")
        if sha256_bytes(wasm) != sha256_bytes(build_wasm):
            problems.append("served gfx.wasm != build/gfx.wasm (stale site copy)")
        if manifest.get("source_sha256") != sha256_file(os.path.join(ROOT, "gfx.svl")):
            problems.append("manifest.source_sha256 != gfx.svl")
        if manifest.get("page_sha256") != sha256_file(os.path.join(SITE, "index.html")):
            problems.append("manifest.page_sha256 != site/index.html")
        if manifest.get("page_sha256") is None:
            problems.append("manifest has no page_sha256")

        if scene != json.load(open(os.path.join(ROOT, "scene.json"), encoding="utf-8")):
            problems.append("served scene.json != scene.json (stale site copy)")

        pixels = oracle.render(scene)
        want = {
            "width": scene["w"],
            "height": scene["h"],
            "fnv1a32": fnv1a32(rgba(pixels)),
            "pixel_sha256": sha256_bytes(rgba(pixels)),
        }
        for key in ("width", "height", "fnv1a32", "pixel_sha256"):
            if expected.get(key) != want[key]:
                problems.append(f"expected.json.{key} != oracle ({expected.get(key)!r} != {want[key]!r})")

        # The page itself must reference the artifacts it loads.
        for name in ("gfx.wasm", "expected.json", "manifest.json", "scene.json"):
            if name not in page.decode("utf-8", "replace"):
                problems.append(f"index.html does not reference {name}")

        print(f"site: {SITE}")
        print(f"  wasm sha256:      {sha256_bytes(wasm)[:32]}... ({len(wasm)} bytes)")
        print(f"  expected sha256:  {expected.get('pixel_sha256', '')[:32]}... ({scene['w']}x{scene['h']})")
        print(f"  manifest page:    {str(manifest.get('page_sha256'))[:32]}...")
        if problems:
            print("\nFAIL")
            for p in problems:
                print("  -", p)
            return 1
        print("\nPASS: served site matches build, manifest, and the independent oracle")
        return 0
    finally:
        server.shutdown()


if __name__ == "__main__":
    sys.exit(main())