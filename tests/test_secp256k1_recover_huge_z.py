"""ECDSA public-key recovery for message hashes far beyond 256 bits.

The deferred-log tiny_math library represents z = 10^E exactly as an integer
log10(z) = E, with E up to the 256-bit fixed-point range.  ECDSA recovery
needs z mod n; for a pure power of ten the residue is 10^E mod n, computable
from the log's integer part.  This test recovers the signer's public key for
z = 10^600, 10^1000 and 10^1000000 (the last is a 1,000,001-digit hash) and
checks the recovered point against the signer or its y-parity twin.

It also pins the boundary, because a deferred log is not an exact integer:

* precision collapse: z = 10^E + 10^(E-300) has log10(z) = E + 4.3e-301,
  far below the 2^-224 log10 resolution.  Its deferred log is bit-identical
  to that of 10^E, so the program recovers a key that verifies the signature
  under 10^E mod n but not under the true z mod n, while printing RESULT OK.
* representable non-integer log: z = 2*10^E has log10(z) = E + 0.30103, which
  the deferred log represents exactly, but the integer-part extraction drops
  the factor 2 and the recovered key is again for 10^E mod n, not z mod n.
* random huge hash: a random E+1-digit number has the same log integer part
  E as 10^E, but different low digits.  The log does not determine z mod n,
  so the program recovers the key for 10^E mod n and silently prints OK.

The first control is the dangerous one: the SVL program's self-check is
self-consistent with the rounded hash and says OK, so only an independent
verification against the true z catches the wrong key.
"""

import random
import sys
import tempfile
from pathlib import Path

import pytest
from mpmath import mp, mpf, log10

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import secp256k1_core_harness as core  # noqa: E402

mp.dps = 400
sys.set_int_max_str_digits(0)  # the million-digit test hashes are built as strings

P = core.P
N = core.N
GX, GY = core.G
EXP_P = P - 2
EXP_N = N - 2
EXP4 = (P + 1) // 4
SCALE = 2**224


def arr(x):
    return "[" + ", ".join(str(v) for v in core.int_to_limbs(x)) + "]"


def build_program(fixed, r, s, label):
    """SVL program: z_log = fixed (log10(z) * 2^224), recover pk."""
    return f'''// Generated: pk recovery for a deferred-log message hash.
import "secp256k1_recover.svl"
import "tiny_svl_lib.svl"

module {label} {{
  func main() type int {{
    let p: int = {arr(P)}
    let gx: int = {arr(GX)}
    let gy: int = {arr(GY)}
    let n: int = {arr(N)}
    let exp_p: int = {arr(EXP_P)}
    let exp_n: int = {arr(EXP_N)}
    let exp4: int = {arr(EXP4)}
    let r: int = {arr(r)}
    let s: int = {arr(s)}
    let z_log: Log = log_from_fixed(0, {arr(fixed)})
    let e: int = zeros(16)
    shr_const(z_log.mag, 224, e)
    let ten: int = zeros(16)
    ten[0] = 10
    let zn: int = zeros(16)
    mod_pow(ten, e, n, zn)
    let qx: int = zeros(16)
    let qy: int = zeros(16)
    let ok: int = recover_pubkey(gx, gy, zn, r, s, n, exp_p, exp_n, p, exp4, qx, qy)
    print("RECOVER OK: "); print_int(ok); print("\\n")
    print("QX "); print16(qx); print("\\n")
    print("QY "); print16(qy); print("\\n")
    let v: int = zeros(16)
    verify_ecdsa(gx, gy, qx, qy, zn, r, s, n, exp_n, p, exp_p, v)
    print("SIG VERIFY: "); print_int(v[0]); print("\\n")
    if ok == 1 && v[0] == 1 then {{ print("RESULT OK\\n") }} else {{ print("RESULT FAIL\\n") }}
    return 0
  }}
}}
'''


def run_program(src, label):
    fd, path = tempfile.mkstemp(suffix=".svl", prefix="_pkrecover_huge_", dir=EXAMPLES)
    try:
        with open(fd, "w") as f:
            f.write(src)
        out = core.run(path)
        qx = qy = None
        for line in out.stdout.splitlines():
            if line.startswith("QX "):
                qx = [int(v) for v in line[3:].split()]
            elif line.startswith("QY "):
                qy = [int(v) for v in line[3:].split()]
        Q = (core.limbs_to_int(qx), core.limbs_to_int(qy)) if qx and qy else None
        return out.stdout, Q
    finally:
        Path(path).unlink(missing_ok=True)


def fixed_power(E):
    """log10(10^E) * 2^224, exact."""
    return E * SCALE


def fixed_sum(E):
    """log10(10^E + 10^(E-300)) * 2^224, analytic (the 10^-300 term is
    far below the 2^-224 log resolution, so this equals E*2^224)."""
    lg = mp.mpf(E) + log10(1 + mp.power(10, -300))
    return int(lg * SCALE + mpf("0.5"))


def fixed_factor2(E):
    """log10(2*10^E) * 2^224."""
    lg = mp.mpf(E) + log10(2)
    return int(lg * SCALE + mpf("0.5"))


def verify_z(Q, r, s, z):
    w = pow(s, -1, N)
    u1 = (z * w) % N
    u2 = (r * w) % N
    X = core._add(core._mul(u1), core._mul(u2, Q))
    return X is not None and X[0] % N == r


def twin(Q):
    return (Q[0], (P - Q[1]) % P)


def valid_qs(r, s, z):
    """All public keys that verify (r, s, z) by the independent EC equation."""
    out = []
    rinv = pow(r, -1, N)
    zg = core._mul(z, core.G)
    zgn = None if zg is None else (zg[0], (-zg[1]) % P)
    for x in (r, r + N):
        if x >= P:
            continue
        alpha = (pow(x, 3, P) + 7) % P
        beta = pow(alpha, (P + 1) // 4, P)
        if (beta * beta - alpha) % P != 0:
            continue
        for y in (beta, P - beta):
            R = (x, y)
            sR = core._mul(s, R)
            Q = core._mul(rinv, core._add(sR, zgn))
            if Q is None:
                continue
            w = pow(s, -1, N)
            u1 = (z * w) % N
            u2 = (r * w) % N
            X = core._add(core._mul(u1), core._mul(u2, Q))
            if X is not None and X[0] % N == r:
                out.append(Q)
    return out


def run_case(E, z, d, k, label):
    zmod = z % N
    r, s = core.sign_expected(d, k, zmod)
    src = build_program(fixed_power(E), r, s, label)
    txt, Q = run_program(src, label)
    return txt, Q, r, s, zmod, d, k


DEMO = EXAMPLES / "secp256k1_pk_recover_huge_z.svl"
DEMO_D = 0x123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF


def test_demo_recovers_million_digit_hash():
    out = core.run(DEMO)
    qx = qy = None
    for line in out.stdout.splitlines():
        if line.startswith("QX "):
            qx = [int(v) for v in line[3:].split()]
        elif line.startswith("QY "):
            qy = [int(v) for v in line[3:].split()]
    Q = (core.limbs_to_int(qx), core.limbs_to_int(qy)) if qx and qy else None
    assert "RESULT OK" in out.stdout
    assert "RECOVER OK: 1" in out.stdout
    assert Q == core.public_key(DEMO_D)


@pytest.mark.parametrize("E", [600, 1000, 1_000_000])
def test_recovers_pk_for_huge_power_of_ten(E):
    rng = random.Random(0x5EED + E)
    d = rng.randrange(1, N)
    k = rng.randrange(1, N)
    z = 10**E
    assert fixed_power(E) == E * SCALE
    txt, Q, r, s, zmod, _, _ = run_case(E, z, d, k, f"pos{E}")
    signer = core.public_key(d)
    valid = valid_qs(r, s, zmod)
    assert signer in valid
    assert "RECOVER OK: 1" in txt
    assert "RESULT OK" in txt
    assert Q in valid
    assert verify_z(Q, r, s, zmod)


@pytest.mark.parametrize("E", [600, 1_000_000])
def test_precision_collapse_returns_wrong_key(E):
    """z = 10^E + 10^(E-300) collapses to the same deferred log as 10^E."""
    rng = random.Random(0xABC + E)
    d = rng.randrange(1, N)
    k = rng.randrange(1, N)
    zbad = 10**E + 10**(E - 300)
    fixed_bad = fixed_sum(E)
    assert fixed_bad == E * SCALE  # the two hashes are indistinguishable
    zmod_bad = zbad % N
    r, s = core.sign_expected(d, k, zmod_bad)
    txt, Q = run_program(build_program(fixed_bad, r, s, f"negprec{E}"), f"negprec{E}")
    signer = core.public_key(d)
    zwrong = pow(10, E, N)
    assert "RESULT OK" in txt  # the program's self-check is on the rounded hash
    assert Q not in (signer, twin(signer))
    assert verify_z(Q, r, s, zwrong)
    assert not verify_z(Q, r, s, zmod_bad)
    assert verify_z(signer, r, s, zmod_bad)


@pytest.mark.parametrize("E", [600, 1_000_000])
def test_factor_two_non_power_returns_wrong_key(E):
    """z = 2*10^E has a representable non-integer log; the integer-part
    extraction drops the factor 2 and recovers the key for 10^E mod n."""
    rng = random.Random(0xBEEF + E)
    d = rng.randrange(1, N)
    k = rng.randrange(1, N)
    z = 2 * 10**E
    fixed = fixed_factor2(E)
    assert fixed != E * SCALE  # the log is distinct and representable
    zmod = z % N
    r, s = core.sign_expected(d, k, zmod)
    txt, Q = run_program(build_program(fixed, r, s, f"neg2_{E}"), f"neg2_{E}")
    signer = core.public_key(d)
    zwrong = pow(10, E, N)
    assert "RESULT OK" in txt
    assert Q not in (signer, twin(signer))
    assert verify_z(Q, r, s, zwrong)
    assert not verify_z(Q, r, s, zmod)
    assert verify_z(signer, r, s, zmod)


@pytest.mark.parametrize("E", [1000, 1_000_000])
def test_random_huge_hash_is_not_recoverable_from_log(E):
    """A random E+1-digit hash has a log whose integer part is E, but the
    low digits that determine z mod n are lost in the deferred log.  The
    program recovers the key for 10^E mod n and silently prints OK."""
    rng = random.Random(0xC0FFEE + E)
    digits = "".join(rng.choice("0123456789") for _ in range(E))
    z = int(rng.choice("123456789") + digits)
    assert z != 10**E
    fixed = int(log10(mp.mpf(z)) * SCALE + mpf("0.5"))
    assert fixed // SCALE == E  # the log's integer part is E
    d = rng.randrange(1, N)
    k = rng.randrange(1, N)
    zmod = z % N
    r, s = core.sign_expected(d, k, zmod)
    txt, Q = run_program(build_program(fixed, r, s, f"rand{E}"), f"rand{E}")
    signer = core.public_key(d)
    zwrong = pow(10, E, N)
    assert "RESULT OK" in txt
    assert Q not in (signer, twin(signer))
    assert verify_z(Q, r, s, zwrong)
    assert not verify_z(Q, r, s, zmod)
    assert verify_z(signer, r, s, zmod)