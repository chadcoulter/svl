#!/usr/bin/env python3
"""Fuzz the SVL 16-bit-limb Montgomery REDC used by bench_modmul.py.

The test generates 40 operand pairs (edge values and random values), runs a
single SVL program that calls mod_mul_mont for each, and compares all 16
result limbs to Python (a*b)*R^{-1} mod P.

Run: python3 -m pytest test_modmul_mont.py -q
"""

import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(REPO / "examples"))

import secp256k1_core_harness as core  # noqa: E402

from bench_modmul import INV_R, MONT_FUNCTION, P, run_compiled, set_limbs  # noqa: E402


def _source(pairs):
    body = [
        "    let a: int = zeros(16)",
        "    let b: int = zeros(16)",
        "    let p: int = zeros(16)",
        "    let out: int = zeros(16)",
        set_limbs("p", core.int_to_limbs(P)),
    ]
    for a, b in pairs:
        body.append(f"    // a={a} b={b}")
        body.append(set_limbs("a", core.int_to_limbs(a)))
        body.append(set_limbs("b", core.int_to_limbs(b)))
        body.append("    mod_mul_mont(a, b, p, out, 13617)")
        for k in range(16):
            body.append(f"    print_int(out[{k}])")
            body.append('    print(" ")')
        body.append('    print("|")')
    body.append('    print("DONE")')
    body.append("    free(a)")
    body.append("    free(b)")
    body.append("    free(p)")
    body.append("    free(out)")
    body.append("    return 0")
    body_txt = "\n".join(body)
    return f'''import "secp256k1_lib.svl"

module modmul_bench {{
{MONT_FUNCTION}
  func main() type int {{
{body_txt}
  }}
}}
'''


def test_montgomery_fuzz():
    random.seed(12345)
    edges = [0, 1, 2, P - 1, P - 2, P // 2, P // 3, P - 3]
    pairs = [(x, y) for x in edges for y in edges[:4]]
    while len(pairs) < 40:
        pairs.append((random.randrange(P), random.randrange(P)))
    pairs = pairs[:40]

    out = run_compiled(_source(pairs))()
    segments = [s for s in out.split("|") if s.strip() and "DONE" not in s]
    assert len(segments) == len(pairs), f"got {len(segments)} segments"

    for idx, ((a, b), seg) in enumerate(zip(pairs, segments)):
        parts = seg.split()
        assert len(parts) >= 16, f"pair {idx}: only {len(parts)} limbs"
        got = 0
        for v in reversed(parts[:16]):
            got = (got << 16) | int(v)
        exp = (a * b) % P * INV_R % P
        assert got == exp, f"pair {idx} (a={a}, b={b}): got {got}, expected {exp}"


if __name__ == "__main__":
    test_montgomery_fuzz()
    print("MONTGOMERY FUZZ OK 40/40")