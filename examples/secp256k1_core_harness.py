#!/usr/bin/env python3
"""Independent oracle + negative control for examples/secp256k1_core.svl.

The SVL program derives public keys for d = 1, 2, 3 and a fixed 256-bit d
using only 16 x 16-bit limbs.  This harness:

1. runs the program twice and requires identical stdout (determinism),
2. requires the explicit `RESULT OK` line (not just exit 0),
3. parses every 16-limb X/Y vector and compares it to an independent
   `cryptography` secp256k1 public key,
4. runs a negative control with one expected limb mutated in a temp copy
   and requires that the self-check must NOT report a passing result.

Usage: python3 examples/secp256k1_core_harness.py
"""

import hashlib
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

REPO = Path(__file__).resolve().parent.parent
PROGRAM = REPO / "examples" / "secp256k1_core.svl"
RUN = REPO / "examples" / "run_example.py"

P = 2**256 - 2**32 - 977
G = (
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
)
D_RANDOM_LIMBS = [
    525, 52974, 52057, 14694, 10051, 6050, 57452, 39875, 44363, 40928,
    32869, 25552, 55046, 39502, 58072, 47952,
]
D_RANDOM = sum(l << (16 * i) for i, l in enumerate(D_RANDOM_LIMBS))
MSG = b"svl-ecdsa-test"
# The SVL core uses a full 16-limb nonce.  Keeping all limbs nonzero also
# works around the SVL array-argument truncation of scalars with zero high
# limbs (documented in examples/secp256k1_core.svl).
K_LIMBS = [723, 38402, 18838, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]
K = sum(l << (16 * i) for i, l in enumerate(K_LIMBS))
Z = int.from_bytes(hashlib.sha256(MSG).digest(), "big") % (0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141)
P = 2**256 - 2**32 - 977
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141


def limbs_to_int(limbs):
    return sum(l << (16 * i) for i, l in enumerate(limbs))


def int_to_limbs(n):
    return [(n >> (16 * i)) & 0xFFFF for i in range(16)]


def _add(A, B):
    if A is None:
        return B
    if B is None:
        return A
    x1, y1 = A
    x2, y2 = B
    if x1 == x2 and (y1 + y2) % P == 0:
        return None
    if A == B:
        lam = (3 * x1 * x1) * pow(2 * y1, -1, P) % P
    else:
        lam = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (lam * lam - x1 - x2) % P
    y3 = (lam * (x1 - x3) - y1) % P
    return (x3, y3)


def _mul(k, Q=None):
    if Q is None:
        Q = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
             0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)
    R = None
    while k:
        if k & 1:
            R = _add(R, Q)
        Q = _add(Q, Q)
        k >>= 1
    return R


def sign_expected(d, k, z):
    R = _mul(k)
    r = R[0] % N
    s = pow(k, -1, N) * (z + r * d) % N
    return r, s


def public_key(d):
    priv = ec.derive_private_key(d, ec.SECP256K1())
    raw = priv.public_key().public_bytes(
        serialization.Encoding.X962,
        serialization.PublicFormat.UncompressedPoint,
    )
    return int.from_bytes(raw[1:33], "big"), int.from_bytes(raw[33:65], "big")


def run(program):
    return subprocess.run(
        [sys.executable, str(RUN), str(program)],
        cwd=REPO,
        capture_output=True,
        text=True,
        timeout=120,
    )


LINE_RE = re.compile(r"^(d=1|d=2|d=3|d=random|d=N-1|id Z=1) ([XY]): ((?:\d+ ){16})$", re.M)
SIGN_RE = re.compile(r"^sign ([rs]): ((?:\d+ ){16})$", re.M)


def parse(stdout):
    found = {}
    for label, xy, nums in LINE_RE.findall(stdout):
        found[(label, xy)] = [int(v) for v in nums.split()]
    return found


def expected_cases():
    cases = {
        ("d=1", "X"): G[0],
        ("d=1", "Y"): G[1],
        ("id Z=1", "X"): public_key(2)[0],
        ("id Z=1", "Y"): public_key(2)[1],
    }
    for d in (2, 3, D_RANDOM):
        x, y = public_key(d)
        cases[(f"d={2 if d == 2 else 3 if d == 3 else 'random'}", "X")] = x
        cases[(f"d={2 if d == 2 else 3 if d == 3 else 'random'}", "Y")] = y
    cases[("d=N-1", "X")] = G[0]
    cases[("d=N-1", "Y")] = (P - G[1]) % P
    return cases


def check(program, label):
    out1 = run(program)
    out2 = run(program)
    if out1.returncode != 0:
        raise AssertionError(f"{label}: run_example.py returned {out1.returncode}")
    if out1.stdout != out2.stdout:
        raise AssertionError(f"{label}: nondeterministic output between runs")
    if "RESULT OK" not in out1.stdout:
        raise AssertionError(f"{label}: missing RESULT OK\n{out1.stdout}\n{out1.stderr}")
    got = parse(out1.stdout)
    cases = expected_cases()
    missing = set(cases) - set(got)
    if missing:
        raise AssertionError(f"{label}: missing vectors {sorted(missing)}")
    for key, value in cases.items():
        if key not in got:
            continue
        want = int_to_limbs(value)
        if got[key] != want:
            raise AssertionError(
                f"{label}: {key} mismatch\n  got {got[key]}\n  want {want}"
            )

    sign = {name: [int(v) for v in nums.split()]
            for name, nums in SIGN_RE.findall(out1.stdout)}
    if set(sign) != {"r", "s"}:
        raise AssertionError(f"{label}: missing sign r/s lines")
    r_exp, s_exp = sign_expected(D_RANDOM, K, Z)
    for name, want in (("r", r_exp), ("s", s_exp)):
        if sign[name] != int_to_limbs(want):
            raise AssertionError(
                f"{label}: sign {name} mismatch\n  got {sign[name]}\n  want {int_to_limbs(want)}"
            )

    qx, qy = public_key(D_RANDOM)
    pub = ec.EllipticCurvePublicNumbers(qx, qy, ec.SECP256K1()).public_key()
    sig = encode_dss_signature(r_exp, s_exp)
    pub.verify(sig, MSG, ec.ECDSA(hashes.SHA256()))
    bad_s = s_exp ^ 1
    try:
        pub.verify(encode_dss_signature(r_exp, bad_s), MSG, ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        pass
    else:
        raise AssertionError(f"{label}: tampered s still verifies")
    return len(got) // 2 + 1


def negative_control():
    """Mutate one expected limb in a temp copy; the self-check must fail."""
    src = PROGRAM.read_text()
    old = "let twox: int = [40677,"
    new = "let twox: int = [40678,"
    assert old in src, "negative-control anchor not found"
    bad = Path(tempfile.gettempdir()) / "secp256k1_core_bad.svl"
    bad.write_text(src.replace(old, new, 1))
    try:
        out = run(bad)
        # A false assert must either trap or return nonzero; it must not pass.
        if "RESULT OK" in out.stdout:
            raise AssertionError("negative control: tampered core still reports RESULT OK")
        last = (out.stdout.strip().splitlines() or [""])[-1]
        print(f"negative control: tampered expected limb rejected "
              f"(last line: {last!r}, stderr {out.stderr.strip()[:80]!r})")
    finally:
        bad.unlink(missing_ok=True)


def main():
    n = check(PROGRAM, "secp256k1_core")
    print(f"secp256k1 core: {n} checks match cryptography exactly "
          "(6 key/point vectors, fixed-nonce ECDSA sign/verify, tamper rejection)")
    negative_control()
    print("RESULT OK")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as e:
        print(f"FAIL: {e}")
        raise SystemExit(1)