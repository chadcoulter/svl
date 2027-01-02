#!/usr/bin/env python3
"""End-to-end oracle for compact-signature recovery -> signer P2PKH address.

The checked-in demo, secp256k1_recover_address_demo.svl, has only the message
hash z, the signature (r, s), and the recovery id v.  It selects the R
candidate named by v, computes Q = r^-1 (sR - zG), verifies Q, hashes Q with
SHA-256/RIPEMD-160, and Base58Check-encodes the 21-byte P2PKH payload.

This harness proves the recovery id selects the exact signer, not merely one
of the two valid keys:

1. static case: v=0 must recover the signer D and emit the signer's P2PKH
   address 1MKroFF25V1sFGesPc8VZtBDLN8moDmWwQ;
2. twin case: v=1 must recover the other valid key (the y-parity twin) and
   emit that twin's address, which is different from the signer's;
3. wrong-v case: v=2 must fail to recover the selected R candidate and print
   RECOVER 0 / RESULT FAIL with no address;
4. randomized differential: 3 fresh (d, k, message) signatures, each with its
   signer recovery id and the twin id, must emit the exact signer and twin
   addresses from cryptography;
5. negative control: s+1 mod n with v=0 recovers a different valid key and
   address, not the signer; the harness checks that alternate key against
   r^-1(s_bad R - zG), proving recovery is bound to the exact signature;
6. limits: a signature with all four R candidates on the curve (r=2) must
   yield four distinct keys for v=0..3; 10 synthetic r/s/z combinations
   (r=2/static/large/10000 with s=S and varied z) exercise the v=0/1
   low-x handoff; r/s/z boundaries (1, n-1, p-n, 2^128, n, n+1, p,
   2^256-1, 2^248) are checked against the oracle or required to fail
   cleanly; malformed r=0/s=0/r>=n/s>=n/v>3 must not be reduced modulo
   n and accepted; a key whose hash160 starts 00 00 checks the
   three-leading-zero Base58 path;
7. determinism: two identical runs must be byte-identical.

Usage: python3 examples/secp256k1_recover_address_harness.py
"""

import hashlib
import os
import random
import re
import sys
import tempfile
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(REPO))

import secp256k1_core_harness as core  # noqa: E402
import secp256k1_recover_harness as rec  # noqa: E402
import secp256k1_address_harness as ah  # noqa: E402

DEMO = HERE / "secp256k1_recover_address_demo.svl"
B58 = ah.B58

D = 84725416084526465931747577440828168274047143166256556896014364578875712602637
MSG = b"svl-ecdsa-test"
Z = int.from_bytes(hashlib.sha256(MSG).digest(), "big") % core.N
R = 42349772925703180183016051042759360005831502620788588084575528396184552563915
S = 101084715633517652739627015983283492031859655268443038330661399429758897496721

_rng = random.Random(0x5EED)
Z1 = _rng.randrange(1, core.N)
Z2 = _rng.randrange(1, core.N)
LARGE_R = 61798407380213681099665191882992014567296575147471481507698561582553434052965


def address_for_q(qx, qy):
    pub = b"\x04" + qx.to_bytes(32, "big") + qy.to_bytes(32, "big")
    h160 = hashlib.new("ripemd160", hashlib.sha256(pub).digest()).digest()
    payload = b"\x00" + h160 + hashlib.sha256(hashlib.sha256(b"\x00" + h160).digest()).digest()[:4]
    nzero = len(payload) - len(payload.lstrip(b"\x00"))
    num = int.from_bytes(payload, "big")
    digits = []
    while num:
        num, rem = divmod(num, 58)
        digits.append(rem)
    digits.reverse()
    return "1" * nzero + "".join(B58[d] for d in digits)


def decode(nzero, digits):
    if any(d < 0 or d > 57 for d in digits):
        raise AssertionError(f"base58 digit out of range: {digits[:8]}...")
    return "1" * nzero + "".join(B58[d] for d in digits)


def build_source(r, s, v, z):
    src = DEMO.read_text()
    src = re.sub(r"let z: int = \[[^\]]*\]", "let z: int = " + str(core.int_to_limbs(z)), src, count=1)
    src = re.sub(r"let r: int = \[[^\]]*\]", "let r: int = " + str(core.int_to_limbs(r)), src, count=1)
    src = re.sub(r"let s: int = \[[^\]]*\]", "let s: int = " + str(core.int_to_limbs(s)), src, count=1)
    src = re.sub(r"let v: int = \d+", f"let v: int = {v}", src, count=1)
    return src


def run_case(r, s, v, z, label):
    src = build_source(r, s, v, z)
    fd, tmp = tempfile.mkstemp(suffix=".svl", prefix="_recover_addr_", dir=HERE)
    with os.fdopen(fd, "w") as f:
        f.write(src)
    try:
        out = core.run(tmp)
    finally:
        Path(tmp).unlink(missing_ok=True)
    if out.returncode != 0:
        raise AssertionError(f"{label}: SVL run failed rc={out.returncode}\n{out.stdout}\n{out.stderr}")
    m_ok = re.search(r"^RECOVER (\d+)$", out.stdout, re.M)
    m_res = re.search(r"^RESULT (OK|FAIL)$", out.stdout, re.M)
    m_addr = re.search(r"^ADDR (\d+)((?: \d+)*)$", out.stdout, re.M)
    ok = int(m_ok.group(1)) if m_ok else -1
    result = m_res.group(1) if m_res else None
    if m_addr:
        nzero = int(m_addr.group(1))
        digits = [int(x) for x in m_addr.group(2).split()]
        address = decode(nzero, digits)
    else:
        address = None
    return {"ok": ok, "result": result, "address": address, "raw": out.stdout}


def require_ok(case, label):
    if case["ok"] != 1 or case["result"] != "OK" or case["address"] is None:
        raise AssertionError(
            f"{label}: expected RECOVER 1 / RESULT OK / ADDR, got "
            f"ok={case['ok']} result={case['result']} addr={case['address']}\n{case['raw']}"
        )


def require_fail(case, label):
    if case["ok"] != 0 or case["result"] != "FAIL" or case["address"] is not None:
        raise AssertionError(
            f"{label}: expected RECOVER 0 / RESULT FAIL / no address, got "
            f"ok={case['ok']} result={case['result']} addr={case['address']}\n{case['raw']}"
        )


def _neg(A):
    return None if A is None else (A[0], (-A[1]) % core.P)


def q_for_R(r, s, z, x, y_parity):
    """Q = r^-1 (sR - zG) for a chosen R x-coordinate and y parity."""
    alpha = (pow(x, 3, core.P) + 7) % core.P
    beta = pow(alpha, (core.P + 1) // 4, core.P)
    if (beta * beta - alpha) % core.P != 0:
        raise AssertionError("no square root for R")
    y = beta if (beta & 1) == y_parity else core.P - beta
    rinv = pow(r, -1, core.N)
    zg = core._mul(z, core.G)
    sR = core._mul(s, (x, y))
    diff = core._add(sR, _neg(zg))
    Q = core._mul(rinv, diff)
    if Q is None:
        raise AssertionError("recovery produced no point")
    return Q


def signer_v(d, msg, r, s):
    """Recovery id for the actual signer key of (r,s,msg)."""
    z = int.from_bytes(hashlib.sha256(msg).digest(), "big") % core.N
    signer = core.public_key(d)
    rinv = pow(r, -1, core.N)
    zg = core._mul(z, core.G)
    for x in (r, (r + core.N) % core.P):
        alpha = (pow(x, 3, core.P) + 7) % core.P
        beta = pow(alpha, (core.P + 1) // 4, core.P)
        if (beta * beta - alpha) % core.P != 0:
            continue
        for y in (beta, core.P - beta):
            sR = core._mul(s, (x, y))
            neg_zg = (zg[0], (-zg[1]) % core.P) if zg else None
            diff = core._add(sR, neg_zg)
            Q = core._mul(rinv, diff)
            if Q == signer:
                return 2 * (1 if x == (r + core.N) % core.P else 0) + (y & 1)
    raise AssertionError(f"could not find signer R candidate for d={d}")


def check_static():
    out = run_case(R, S, 0, Z, "static signer")
    require_ok(out, "static signer")
    want = ah.address_for_d(D)
    if out["address"] != want:
        raise AssertionError(f"static signer address mismatch\n  got  {out['address']}\n  want {want}")
    twin = [q for q in rec._valid_qs(R, S, Z, MSG) if q != core.public_key(D)][0]
    out_twin = run_case(R, S, 1, Z, "static twin")
    require_ok(out_twin, "static twin")
    want_twin = address_for_q(*twin)
    if out_twin["address"] != want_twin:
        raise AssertionError(
            f"static twin address mismatch\n  got  {out_twin['address']}\n  want {want_twin}"
        )
    if out_twin["address"] == want:
        raise AssertionError("static twin produced the signer address; v is not selecting the key")
    return want, want_twin


def check_random_case(i, seed):
    rng = random.Random(seed + i)
    d = rng.randrange(1, core.N)
    k = rng.randrange(1, core.N)
    msg = f"svl-recover-addr-{i}".encode()
    z = int.from_bytes(hashlib.sha256(msg).digest(), "big") % core.N
    r, s = core.sign_expected(d, k, z)
    qx, qy = core.public_key(d)
    key = ec.EllipticCurvePublicNumbers(qx, qy, ec.SECP256K1()).public_key()
    key.verify(utils.encode_dss_signature(r, s), msg, ec.ECDSA(hashes.SHA256()))
    v = signer_v(d, msg, r, s)
    out = run_case(r, s, v, z, f"random case {i}")
    require_ok(out, f"random case {i}")
    want = ah.address_for_d(d)
    if out["address"] != want:
        raise AssertionError(
            f"random case {i}: address mismatch\n  got  {out['address']}\n  want {want}"
        )
    twin = [q for q in rec._valid_qs(r, s, z, msg) if q != (qx, qy)][0]
    out_twin = run_case(r, s, v ^ 1, z, f"random twin {i}")
    require_ok(out_twin, f"random twin {i}")
    want_twin = address_for_q(*twin)
    if out_twin["address"] != want_twin:
        raise AssertionError(
            f"random twin {i}: address mismatch\n  got  {out_twin['address']}\n  want {want_twin}"
        )
    return out["address"]


def check_high_x_branch():
    """Exercise the v=2/3 (x=r+n) recovery branch with synthetic high-x R points.

    secp256k1 signatures with R.x >= n are astronomically rare, so build a
    high-x R candidate directly, choose (s,z), derive the key that verifies
    the resulting signature, and require SVL to recover that same key.
    """
    found = {}
    rng = random.Random(0xC0FFEE)
    tries = 0
    while len(found) < 2 and tries < 1000:
        tries += 1
        r = rng.randrange(1, core.P - core.N)
        x = r + core.N
        alpha = (pow(x, 3, core.P) + 7) % core.P
        beta = pow(alpha, (core.P + 1) // 4, core.P)
        if (beta * beta - alpha) % core.P != 0:
            continue
        for parity in (0, 1):
            if parity in found:
                continue
            y = beta if (beta & 1) == parity else core.P - beta
            z = rng.randrange(1, core.N)
            s = rng.randrange(1, core.N)
            out = run_case(r, s, 2 + parity, z, f"high-x parity {parity}")
            require_ok(out, f"high-x parity {parity}")
            q = q_for_R(r, s, z, x, parity)
            want = address_for_q(*q)
            if out["address"] != want:
                raise AssertionError(
                    f"high-x parity {parity}: recovered address does not match the oracle\n"
                    f"  got  {out['address']}\n  want {want}"
                )
            found[parity] = out["address"]
    if len(found) < 2:
        raise AssertionError("could not construct high-x cases")
    return found


def on_x(x):
    alpha = (pow(x, 3, core.P) + 7) % core.P
    beta = pow(alpha, (core.P + 1) // 4, core.P)
    return (beta * beta - alpha) % core.P == 0


def check_synthetic(r, s, v, z, label):
    """Check one (r, s, v, z) against the exact R-candidate oracle.

    The signature is valid for the key Q = r^-1 (sR - zG) on the R x named
    by v.  If that x is not on the curve (or the high-x branch wraps past
    p), the correct behavior is a clean RECOVER 0 / FAIL with no address.
    Returns the recovered address when the v is valid, else None.
    """
    if not (1 <= r < core.N and 1 <= s < core.N):
        raise AssertionError(f"{label}: synthetic r/s out of [1, n-1]")
    x = 0
    parity = 0
    if v < 2:
        x = r
        parity = v
        valid_x = on_x(x)
    else:
        if r >= core.P - core.N:
            valid_x = False
        else:
            x = r + core.N
            parity = v - 2
            valid_x = on_x(x)
    if valid_x:
        q = q_for_R(r, s, z, x, parity)
        out = run_case(r, s, v, z, label)
        require_ok(out, label)
        want = address_for_q(*q)
        if out["address"] != want:
            raise AssertionError(
                f"{label}: recovered address does not match the R-candidate oracle\n"
                f"  got  {out['address']}\n  want {want}"
            )
        return out["address"]
    out = run_case(r, s, v, z, label)
    require_fail(out, label)
    return None


def check_four_candidates(r, s, z, label):
    """One signature with four valid R candidates must yield four distinct keys."""
    if r >= core.P - core.N or not (on_x(r) and on_x(r + core.N)):
        raise AssertionError(f"{label}: need r and r+n both on the curve")
    addrs = {}
    for v in range(4):
        addr = check_synthetic(r, s, v, z, f"{label} v={v}")
        if addr is None:
            raise AssertionError(f"{label}: v={v} unexpectedly failed")
        addrs[v] = addr
    if len(set(addrs.values())) != 4:
        raise AssertionError(f"{label}: four v values did not produce four distinct addresses")
    return addrs


def check_leading_zero_address():
    """A key whose hash160 starts 00 00 exercises the 3-leading-zero Base58 path."""
    d = 107023
    k = 1
    msg = b"svl-recover-address-leading-zero"
    z = int.from_bytes(hashlib.sha256(msg).digest(), "big") % core.N
    r, s = core.sign_expected(d, k, z)
    v = signer_v(d, msg, r, s)
    out = run_case(r, s, v, z, "leading-zero hash160")
    require_ok(out, "leading-zero hash160")
    want = ah.address_for_d(d)
    if out["address"] != want:
        raise AssertionError(
            f"leading-zero hash160: address mismatch\n  got  {out['address']}\n  want {want}"
        )
    if not out["address"].startswith("111"):
        raise AssertionError(
            f"leading-zero hash160: expected 3 leading '1' characters, got {out['address'][:12]}..."
        )
    return out["address"]


def check_invalid_limits():
    """Malformed r/s/v must fail cleanly, not be reduced modulo n and accepted."""
    cases = [
        ("r=0", 0, S, 0),
        ("s=0", R, 0, 0),
        ("r=n", core.N, S, 0),
        ("s=n", R, core.N, 0),
        # 2n-1 does not fit in the 256-bit r/s limbs (it truncates below n),
        # so use the representable above-n values p and 2^256-1.
        ("r=p", core.P, S, 0),
        ("s=p", R, core.P, 0),
        ("r=2^256-1", 2**256 - 1, S, 0),
        ("s=2^256-1", R, 2**256 - 1, 0),
        ("v=4", R, S, 4),
        ("v=255", R, S, 255),
    ]
    for label, r, s, v in cases:
        out = run_case(r, s, v, Z, f"invalid {label}")
        require_fail(out, f"invalid {label}")
    return len(cases)


def check_synthetic_limits():
    """Synthetic v=0/1 cases with s/z different from the checked-in signer.

    These exercise the low-x R-candidate handoff that the old
    recover_pubkey_v wrapper mishandled.  The oracle is the independent
    Python ecdsa/q_for_R computation; the SVL must match its address.
    """
    cases = [
        ("r=2 s=S z=Z v=0", 2, S, 0, Z),
        ("r=2 s=S z=Z v=1", 2, S, 1, Z),
        ("r=static s=S z=z1 v=0", R, S, 0, Z1),
        ("r=static s=S z=z1 v=1", R, S, 1, Z1),
        ("r=static s=S z=z2 v=0", R, S, 0, Z2),
        ("r=static s=S z=z2 v=1", R, S, 1, Z2),
        ("r=large s=S z=z1 v=0", LARGE_R, S, 0, Z1),
        ("r=large s=S z=z1 v=1", LARGE_R, S, 1, Z1),
        ("r=10000 s=S z=z1 v=0", 10000, S, 0, Z1),
        ("r=10000 s=S z=z1 v=1", 10000, S, 1, Z1),
    ]
    for label, r, s, v, z in cases:
        check_synthetic(r, s, v, z, label)
    return len(cases)


def check_limits():
    """Boundary matrix: all four R candidates, r/s/z extremes, malformed input."""
    addrs = check_four_candidates(2, 1, 0, "four candidates r=2")
    print(
        "limits four candidates r=2: "
        + " | ".join(f"v={v} {addrs[v]}" for v in range(4))
    )

    n_synth = check_synthetic_limits()
    print(f"limits synthetic v=0/1 low-x: {n_synth} cases OK")

    # r boundaries: r=1/N-1/P-N are low-x only; r=2^128 is high-x only.
    for r in (1, core.N - 1, core.P - core.N, 2**128):
        for v in range(4):
            check_synthetic(r, 1, v, 0, f"limits r={r} v={v}")

    # s extremes with r=2 (both R x on the curve).
    for s in (core.N - 1, 2**128):
        for v in (0, 2):
            check_synthetic(2, s, v, 0, f"limits s={s} v={v}")

    # z extremes, including values >= n and a high-limb scalar.
    for z in (core.N, core.N + 1, core.P, 2**256 - 1, 2**248):
        check_synthetic(2, 1, 0, z, f"limits z={z} v=0")

    n_invalid = check_invalid_limits()
    lead = check_leading_zero_address()
    print(f"limits: four-candidate, r/s/z boundaries, {n_invalid} malformed inputs, leading-zero address OK")
    print(f"limits leading-zero address: {lead}")
    return addrs


def check_determinism():
    a = run_case(R, S, 0, Z, "determinism 1")
    b = run_case(R, S, 0, Z, "determinism 2")
    if a["raw"] != b["raw"]:
        raise AssertionError("non-deterministic SVL output between identical runs")
    return True


def check_tampered(signer_addr):
    s_bad = (S + 1) % core.N
    out = run_case(R, s_bad, 0, Z, "tampered s")
    if out["ok"] != 1 or out["result"] != "OK" or out["address"] is None:
        raise AssertionError(
            f"tampered s: expected a valid alternate recovery, got "
            f"ok={out['ok']} result={out['result']}\n{out['raw']}"
        )
    if out["address"] == signer_addr:
        raise AssertionError("tampered s recovered the signer address")
    q_bad = q_for_R(R, s_bad, Z, R, 0)
    want_bad = address_for_q(*q_bad)
    if out["address"] != want_bad:
        raise AssertionError(
            f"tampered s: recovered address does not match the alternate-key oracle\n"
            f"  got  {out['address']}\n  want {want_bad}"
        )
    return out["address"]


def check_wrong_v():
    out = run_case(R, S, 2, Z, "wrong v")
    require_fail(out, "wrong v")
    return out


def main():
    signer_addr, twin_addr = check_static()
    print(f"static v=0 signer address:    {signer_addr}")
    print(f"static v=1 twin address:      {twin_addr}")
    print("static: v selects the exact key (twin is a different address)")
    nrand = 0
    for i in range(3):
        nrand += 1
        addr = check_random_case(i, 0x5EED)
        print(f"random {i}: exact signer address {addr}")
    highx = check_high_x_branch()
    print(f"high-x v=2/3: recovery branch verified for {len(highx)} parities")
    check_wrong_v()
    print("wrong v=2: RECOVER 0 / RESULT FAIL / no address")
    bad_addr = check_tampered(signer_addr)
    print(f"tampered s+1: alternate key {bad_addr} (not signer {signer_addr})")
    check_determinism()
    print("determinism: two identical runs byte-identical")
    check_limits()
    print(f"RESULT OK ({nrand} randomized cases + static/twin/limits/determinism/negative controls)")


if __name__ == "__main__":
    try:
        main()
    except AssertionError as e:
        print(f"FAIL: {e}")
        raise SystemExit(1)