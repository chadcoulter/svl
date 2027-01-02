#!/usr/bin/env python3
"""Independent oracle for the SVL SHA-256 (examples/sha256.svl).

Runs the SVL program on a set of messages (empty, short, block-boundary,
multi-block, and the 65-byte secp256k1 public key) and compares every output
byte to hashlib.sha256.  Prints RESULT OK on success.
"""
import hashlib
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

PUBKEY = bytes.fromhex(
    "04ee9c4f8c228a9804ac878cc96f020c73a8720a37e6f4c771849370c7ca9e8d"
    "68b58452d1c70bfc346fd0f8f2e05a421cf35635242dbb6dd650dfeb424d32fbb5"
)

MESSAGES = [
    b"",
    b"a",
    b"abc",
    b"message digest",
    b"\x00" * 56,
    b"\x00" * 63,
    b"\x00" * 64,
    (bytes(range(256)) * 4)[:1000],
    bytes(range(256)) * 4,
    PUBKEY,
]


def run_svl(msg):
    svl = (
        'module sha_harness_test {\n'
        "  func main() type int {\n"
        f"    let msg: int = [{', '.join(str(b) for b in msg)}]\n"
        "    let out: int = zeros(32)\n"
        "    sha256(msg, " + str(len(msg)) + ", out)\n"
        '    print("DIGEST ")\n'
        "    let i: int = 0\n"
        "    while i < 32 {\n"
        '      if i > 0 then { print(" ") }\n'
        "      print_int(out[i])\n"
        "      i += 1\n"
        "    }\n"
        '    print("\\n")\n'
        "    return 0\n"
        "  }\n"
        "}\n"
    )
    path = os.path.join(HERE, "_sha_harness_test.svl")
    with open(path, "w") as f:
        f.write('import "sha256.svl"\n\n' + svl)
    try:
        proc = subprocess.run(
            [sys.executable, os.path.join(HERE, "run_example.py"), path],
            capture_output=True,
            text=True,
        )
    finally:
        if os.path.exists(path):
            os.remove(path)
    if proc.returncode != 0:
        raise RuntimeError(f"SVL run failed: {proc.stderr[-2000:]}")
    for line in proc.stdout.splitlines():
        if "DIGEST" in line:
            toks = line.split()
            return [int(x) for x in toks[toks.index("DIGEST") + 1:]]
    raise RuntimeError(f"no DIGEST line in output: {proc.stdout[-2000:]}")


def check():
    for msg in MESSAGES:
        got = run_svl(msg)
        want = list(hashlib.sha256(msg).digest())
        if got != want:
            raise AssertionError(
                f"SHA-256 mismatch for len={len(msg)}: got {got[:8]}... want {want[:8]}..."
            )
    # negative control: a wrong expected digest must not pass the same comparison
    msg = b"abc"
    got = run_svl(msg)
    want = list(hashlib.sha256(msg).digest())
    want[0] ^= 1
    if got == want:
        raise AssertionError("negative control: tampered expected digest passed")
    print(f"sha256: {len(MESSAGES)} message vectors match hashlib exactly")
    print("negative control: tampered expected digest rejected")
    print("RESULT OK")


if __name__ == "__main__":
    check()