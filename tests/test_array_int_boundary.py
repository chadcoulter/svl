"""Regression test: array handles must be unpacked at raw-pointer boundaries.

SVL array values are `[len, e0, e1, ...]` on the heap; an `int` parameter is a raw
zero-based data pointer. Passing an array where an `int` is expected used to hand
the callee the header, so the callee read the length word as the first element
(a 1-element array hashed/summarised its own length) and dropped the last element.

Guards: examples/sha256_harness.py and the sha256/md5/ripemd160 vectors all pass
through this boundary.
"""

import os
import subprocess
import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

PROG = r"""
module t {
  func total(p: int, n: int) type int {
    let s: int = 0
    let i: int = 0
    while i < n { s = s + p[i] i += 1 }
    return s
  }
  func main() type int {
    let a: int = [1, 2, 3, 4]
    print_int(total(a, 4)); print(" ")
    let z: int = zeros(5)
    z[0] = 10; z[1] = 20; z[2] = 30; z[3] = 40; z[4] = 50
    print_int(total(z, 5)); print(" ")
    let b: int = [7]
    print_int(total(b, 1))
    print("\n")
    return 0
  }
}
"""


def _run(src: str) -> str:
    path = EXAMPLES / "_array_int_boundary.svl"
    path.write_text(src)
    try:
        proc = subprocess.run(
            [sys.executable, str(EXAMPLES / "run_example.py"), str(path)],
            capture_output=True, text=True, timeout=120,
        )
    finally:
        path.unlink(missing_ok=True)
    if proc.returncode != 0:
        raise AssertionError(f"SVL run failed:\n{proc.stderr[-2000:]}")
    return proc.stdout.splitlines()[0]


def test_array_handle_unpacks_at_int_parameter():
    # 10 = 1+2+3+4, 150 = 10+20+30+40+50, 7 = the single element (not its length 1).
    assert _run(PROG) == "10 150 7"