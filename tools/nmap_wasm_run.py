#!/usr/bin/env python3
"""Run the precompiled nmap_core.wasm on stdin and write the core output.

Usage:  python3 tools/nmap_wasm_run.py [wasm] < input.txt
Prints text or JSON depending on the input's leading "JSON" line.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from nmap_host import Host  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_WASM = os.path.join(HERE, "nmap_core.wasm")


def main():
    wasm = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_WASM
    text = sys.stdin.read()
    h = Host("nmap_core.svl", text, wasm_path=wasm)
    h.build()
    try:
        h.run()
    except Exception as e:  # noqa: BLE001
        sys.stdout.buffer.write(h.out_bytes)
        sys.stderr.write(f"\n[TRAP/ERR: {e}]\n")
        sys.exit(1)
    sys.stdout.buffer.write(h.out_bytes)


if __name__ == "__main__":
    main()