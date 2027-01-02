#!/usr/bin/env python3
"""Independent oracle + negative control for examples/secp256k1_recover_demo.svl.

The SVL program has only a signature (r, s) and the message hash z.  It tries
the four R candidates (x = r or r+n, y = +/-sqrt(x^3+7)), computes
Q = r^-1 (sR - zG), and keeps the candidate that verifies.  ECDSA recovery is
ambiguous between the two y-parities of the correct R: both keys verify the
same signature because ECDSA verification only checks the x-coordinate of
s^-1 (zG + rQ).  This harness therefore computes the *set* of valid recovered
keys independently and requires the SVL output to be in that set.

Checks:
1. runs the demo twice and requires identical stdout plus `RESULT OK`;
2. parses the recovered Q and requires it to be one of the independent valid
   keys (normally the signer key or its y-parity twin);
3. runs a fixed-seed randomized differential sweep of fresh signatures;
4. runs a negative control with s+1 mod n and requires the recovered key to
   leave the original valid-key set (the tampered signature is valid under a
   different key, which is exactly what recovery should find);
5. requires every recovered Q to pass the SVL verifier and the Python oracle.

Usage: python3 examples/secp256k1_recover_harness.py
"""

import hashlib
import random
import re
import sys
import tempfile
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils

REPO = Path(__file__).resolve().parent.parent
PROGRAM = REPO / "examples" / "secp256k1_recover_demo.svl"
EXAMPLES = REPO / "examples"

sys.path.insert(0, str(EXAMPLES))
import secp256k1_core_harness as core  # noqa: E402

MSG = b"svl-ecdsa-test"
Z = int.from_bytes(hashlib.sha256(MSG).digest(), "big") % core.N
# The checked-in demo's signature.  It was produced by `cryptography` with
# D = 84725416084526465931747577440828168274047143166256556896014364578875712602637.
R = 42349772925703180183016051042759360005831502620788588084575528396184552563915
S = 101084715633517652739627015983283492031859655268443038330661399429758897496721
SIGNER_D = 84725416084526465931747577440828168274047143166256556896014364578875712602637

OK_RE = re.compile(r"^CASE (\d+) OK (\d+)$", re.M)
QX_RE = re.compile(r"^CASE (\d+) QX ((?:\d+ ?)+)$", re.M)
QY_RE = re.compile(r"^CASE (\d+) QY ((?:\d+ ?)+)$", re.M)
V_RE = re.compile(r"^CASE (\d+) V (\d+)$", re.M)
DEMO_OK_RE = re.compile(r"^RECOVER OK: (\d+)$", re.M)
DEMO_QX_RE = re.compile(r"^Q X: ((?:\d+ ?)+)$", re.M)
DEMO_QY_RE = re.compile(r"^Q Y: ((?:\d+ ?)+)$", re.M)
DEMO_V_RE = re.compile(r"^SIG VERIFY: (\d+)$", re.M)


def _add(A, B):
    return core._add(A, B)


def _neg(A):
    return None if A is None else (A[0], (-A[1]) % core.P)


def _valid_qs(r, s, z, msg):
    """All public keys that verify (r, s, msg) by the independent oracle."""
    out = []
    rinv = pow(r, -1, core.N)
    zg = core._mul(z, core.G)
    for x in (r, r + core.N):
        if x >= core.P:
            continue
        alpha = (pow(x, 3, core.P) + 7) % core.P
        beta = pow(alpha, (core.P + 1) // 4, core.P)
        if (beta * beta - alpha) % core.P != 0:
            continue
        for y in (beta, core.P - beta):
            R = (x, y)
            sR = core._mul(s, R)
            diff = core._add(sR, _neg(zg))
            Q = core._mul(rinv, diff)
            key = ec.EllipticCurvePublicNumbers(Q[0], Q[1], ec.SECP256K1()).public_key()
            try:
                key.verify(utils.encode_dss_signature(r, s), msg, ec.ECDSA(hashes.SHA256()))
            except Exception:
                continue
            out.append(Q)
    return out


def _parse_limbs(text):
    values = [int(v) for v in text.split()]
    if len(values) != 16:
        raise AssertionError(f"expected 16 limbs, got {len(values)}: {text!r}")
    return sum(v << (16 * i) for i, v in enumerate(values))


def parse(stdout):
    ok = {int(i): int(v) for i, v in OK_RE.findall(stdout)}
    qx = {int(i): _parse_limbs(nums) for i, nums in QX_RE.findall(stdout)}
    qy = {int(i): _parse_limbs(nums) for i, nums in QY_RE.findall(stdout)}
    v = {int(i): int(x) for i, x in V_RE.findall(stdout)}
    return ok, qx, qy, v


def _case_line(i, z, r, s, tag="CASE"):
    return (
        f'    let z{i}: int = {core.int_to_limbs(z)}\n'
        f'    let r{i}: int = {core.int_to_limbs(r)}\n'
        f'    let s{i}: int = {core.int_to_limbs(s)}\n'
        f'    let qx{i}: int = zeros(16)\n'
        f'    let qy{i}: int = zeros(16)\n'
        f'    let ok{i}: int = recover_pubkey(gx, gy, z{i}, r{i}, s{i}, n, exp_p, exp_n, p, exp4, qx{i}, qy{i})\n'
        f'    print("{tag} {i} OK ")\n'
        f'    print_int(ok{i})\n'
        f'    print("\\n")\n'
        f'    print("{tag} {i} QX ")\n'
        f'    print16(qx{i})\n'
        f'    print("{tag} {i} QY ")\n'
        f'    print16(qy{i})\n'
        f'    let v{i}: int = zeros(16)\n'
        f'    verify_ecdsa(gx, gy, qx{i}, qy{i}, z{i}, r{i}, s{i}, n, exp_n, p, exp_p, v{i})\n'
        f'    print("{tag} {i} V ")\n'
        f'    print_int(v{i}[0])\n'
        f'    print("\\n")\n'
        f'    assert ok{i} == 1\n'
        f'    assert v{i}[0] == 1\n'
    )


def build_program(cases, module_name="secp256k1_recover_harness", include_static=True):
    """cases: list of (r, s, z, msg).  The program checks the static demo and
    any generated cases; it does not know the signer's private key."""
    lines = [
        "// Generated ECDSA public-key recovery program for the SVL secp256k1 library.",
        "// Generated by examples/secp256k1_recover_harness.py; not for editing.",
        'import "secp256k1_recover.svl"',
        "",
        f"module {module_name} {{",
        "  func main() type int {",
        "    let p: int = [64559, 65535, 65534, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535]",
        "    let gx: int = [6040, 5880, 33115, 23026, 10457, 11726, 64731, 667, 2823, 52871, 25237, 21920, 48044, 63964, 26238, 31166]",
        "    let gy: int = [54456, 64272, 53391, 40007, 21529, 42629, 46152, 64791, 2216, 3601, 64508, 23972, 50277, 9891, 55927, 18490]",
        "    let n: int = [16705, 53302, 24204, 49106, 41019, 44872, 56550, 47790, 65534, 65535, 65535, 65535, 65535, 65535, 65535, 65535]",
        "    let two: int = zeros(16)",
        "    two[0] = 2",
        "    let exp_p: int = zeros(16)",
        "    sub16(p, two, exp_p)",
        "    let exp_n: int = zeros(16)",
        "    sub16(n, two, exp_n)",
        "    let exp4: int = [65292, 49151, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 65535, 16383]",
    ]
    all_cases = list(cases)
    if include_static:
        all_cases = [(R, S, Z, MSG)] + all_cases
    for i, (r, s, z, _msg) in enumerate(all_cases, 1):
        lines.append(_case_line(i, z, r, s))
    lines += [
        '    print("RESULT OK\\n")',
        "    return 0",
        "  }",
        "}",
    ]
    return "\n".join(lines) + "\n"


def check_program(program, cases, label):
    out1 = core.run(program)
    out2 = core.run(program)
    if out1.returncode != 0:
        raise AssertionError(f"{label}: run_example.py returned {out1.returncode}")
    if out1.stdout != out2.stdout:
        raise AssertionError(f"{label}: nondeterministic output between runs")
    if "RESULT OK" not in out1.stdout:
        raise AssertionError(f"{label}: missing RESULT OK\n{out1.stdout}\n{out1.stderr}")

    ok, qx, qy, v = parse(out1.stdout)
    expected = set(range(1, len(cases) + 1))
    if set(ok) != expected or set(qx) != expected or set(qy) != expected or set(v) != expected:
        raise AssertionError(f"{label}: missing case output\n{out1.stdout}")

    checked = 0
    for i, (_r, _s, _z, msg) in enumerate(cases, 1):
        if i not in ok or i not in qx or i not in qy:
            raise AssertionError(f"{label}: missing case {i}")
        r, s, z, _m = cases[i - 1]
        valid = set(_valid_qs(r, s, z, msg))
        if not valid:
            raise AssertionError(f"{label}: case {i}: independent oracle found no valid Q")
        got = (qx[i], qy[i])
        if got not in valid:
            raise AssertionError(
                f"{label}: case {i}: recovered Q is not in the independent valid set\n"
                f"  got {got}\n  valid {sorted(valid)}"
            )
        if ok[i] != 1 or v[i] != 1:
            raise AssertionError(
                f"{label}: case {i}: ok={ok[i]} verify={v[i]}, expected 1/1"
            )
        checked += 1
    return checked


def check_demo():
    out1 = core.run(PROGRAM)
    out2 = core.run(PROGRAM)
    if out1.returncode != 0:
        raise AssertionError(f"demo: run_example.py returned {out1.returncode}")
    if out1.stdout != out2.stdout:
        raise AssertionError("demo: nondeterministic output between runs")
    if "RESULT OK" not in out1.stdout:
        raise AssertionError(f"demo: missing RESULT OK\n{out1.stdout}\n{out1.stderr}")
    ok = int(DEMO_OK_RE.search(out1.stdout).group(1))
    v = int(DEMO_V_RE.search(out1.stdout).group(1))
    qx = _parse_limbs(DEMO_QX_RE.search(out1.stdout).group(1))
    qy = _parse_limbs(DEMO_QY_RE.search(out1.stdout).group(1))
    valid = set(_valid_qs(R, S, Z, MSG))
    signer = core.public_key(SIGNER_D)
    if signer not in valid:
        raise AssertionError(
            f"independent oracle did not include the signer key {hex(signer[0])}, {hex(signer[1])}"
        )
    if (qx, qy) not in valid:
        raise AssertionError(
            f"demo: recovered Q is not in the independent valid set\n"
            f"  got {hex(qx)}, {hex(qy)}\n  valid {sorted(valid)}"
        )
    if ok != 1 or v != 1:
        raise AssertionError(f"demo: ok={ok} verify={v}, expected 1/1")
    return len(valid)


def negative_control():
    """Tamper s; recovery must find a different valid key, not the original one."""
    valid = set(_valid_qs(R, S, Z, MSG))
    signer = core.public_key(SIGNER_D)
    if signer not in valid:
        raise AssertionError(
            f"negative control: independent oracle did not include the signer key"
        )
    s_bad = (S + 1) % core.N
    # Build a one-case program with the tampered s.
    src = build_program([(R, s_bad, Z, MSG)], include_static=False)
    fd, tmp = tempfile.mkstemp(suffix=".svl", prefix="_recover_bad_", dir=EXAMPLES)
    with open(fd, "w") as f:
        f.write(src)
    try:
        out = core.run(tmp)
        if "RESULT OK" not in out.stdout:
            raise AssertionError(f"negative control: tampered program did not self-check\n{out.stdout}\n{out.stderr}")
        ok, qx, qy, v = parse(out.stdout)
        got = (qx[1], qy[1])
        if got in valid:
            raise AssertionError(f"negative control: tampered s recovered an original valid key {got}")
        if not (ok.get(1) == 1 and v.get(1) == 1):
            raise AssertionError(f"negative control: tampered signature failed to recover/verify")
        valid_bad = set(_valid_qs(R, s_bad, Z, MSG))
        if got not in valid_bad:
            raise AssertionError(
                f"negative control: recovered key is not valid for the tampered signature {got}"
            )
        print(
            "negative control: tampered s recovers a different key "
            f"{'04' + format(got[0], '064x')[:8]}... that verifies the tampered signature"
        )
    finally:
        Path(tmp).unlink(missing_ok=True)


def random_sweep(seed=0x5EED, count=4):
    rng = random.Random(seed)
    cases = []
    for i in range(count):
        d = rng.randrange(1, core.N)
        k = rng.randrange(1, core.N)
        msg = f"svl-ecdsa-recover-rand-{i}".encode()
        z = int.from_bytes(hashlib.sha256(msg).digest(), "big") % core.N
        if z == 0:
            z = 1
        r, s = core.sign_expected(d, k, z)
        # Sanity: the pure-Python signature is valid for the derived key.
        qx, qy = core.public_key(d)
        from cryptography.hazmat.primitives.asymmetric import ec as _ec
        key = _ec.EllipticCurvePublicNumbers(qx, qy, _ec.SECP256K1()).public_key()
        key.verify(utils.encode_dss_signature(r, s), msg, ec.ECDSA(hashes.SHA256()))
        cases.append((r, s, z, msg))
    full_cases = [(R, S, Z, MSG)] + cases
    src = build_program(cases)
    fd, tmp = tempfile.mkstemp(suffix=".svl", prefix="_recover_rand_", dir=EXAMPLES)
    with open(fd, "w") as f:
        f.write(src)
    try:
        n = check_program(tmp, full_cases, f"secp256k1_recover_random[{seed}]")
        print(f"randomized recovery differential: {n} cases match the independent valid-key set (seed {seed})")
        return n
    finally:
        Path(tmp).unlink(missing_ok=True)


def main():
    nvalid = check_demo()
    print(
        f"secp256k1 ECDSA recovery: static case recovers one of the {nvalid} "
        "independent valid keys (signer or y-parity twin)"
    )
    random_sweep()
    negative_control()
    print("RESULT OK")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as e:
        print(f"FAIL: {e}")
        raise SystemExit(1)