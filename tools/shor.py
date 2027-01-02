"""Shor's algorithm for N=15, simulated with a complex statevector.

The SVL core is real-valued and three-qubit, so the QFT (which needs
complex phases) and the eight-qubit register are done here in Python with
numpy.  The demo is the full pipeline: Hadamard superposition, controlled
modular exponentiation, inverse QFT, measurement, continued fractions,
order verification, and gcd factorization.

Run:
    python3 tools/shor.py
    python3 tools/shor.py 15 2 --shots 200 --seed 0
"""

import argparse
import math

import numpy as np


def qft_matrix(n: int) -> np.ndarray:
    size = 1 << n
    j = np.arange(size)[:, None]
    k = np.arange(size)[None, :]
    return np.exp(2j * np.pi * j * k / size) / np.sqrt(size)


def shor_state(n_count: int, n_work: int, a: int, N: int) -> np.ndarray:
    """|+> on the counting register, |1> on the work register, then
    |x>|a^x mod N>, then inverse QFT on the counting register."""
    q = 1 << n_count
    w = 1 << n_work
    psi = np.zeros(q * w, dtype=complex)
    amp = 1.0 / np.sqrt(q)
    for x in range(q):
        psi[x * w + 1] = amp
    table = [pow(a, x, N) for x in range(q)]
    for x in range(q):
        src = x * w + 1
        dst = x * w + table[x]
        psi[dst] = psi[src]
        psi[src] = 0.0
    mat = psi.reshape(q, w)
    mat = qft_matrix(n_count).conj().T @ mat
    return mat.reshape(-1)


def continued_fraction_convergents(num: int, den: int):
    """Convergents of num/den as (numerator, denominator) pairs."""
    out = []
    h0, h1 = 0, 1
    k0, k1 = 1, 0
    while den != 0:
        a = num // den
        h2 = a * h1 + h0
        k2 = a * k1 + k0
        out.append((h2, k2))
        num, den = den, num - a * den
        h0, h1 = h1, h2
        k0, k1 = k1, k2
    return out


def find_order(y: int, Q: int, a: int, N: int):
    """Return the order r from the continued fraction of y/Q, or None."""
    if y == 0:
        return None
    for _, q in continued_fraction_convergents(y, Q):
        if q <= 0:
            continue
        for r in (q, 2 * q):
            if 0 < r < Q and pow(a, r, N) == 1:
                return r
    return None


def factor_shor(N: int, a: int, shots: int = 200, seed: int = 0,
                qbits: int = 4, wbits: int = 4):
    Q = 1 << qbits
    psi = shor_state(qbits, wbits, a, N)
    probs = np.abs(psi.reshape(Q, -1)) ** 2
    probs = probs.sum(axis=1)
    probs = probs / probs.sum()
    rng = np.random.default_rng(seed)
    counts = np.zeros(Q, dtype=int)
    outcomes = []
    order = None
    factors = None
    first_y = None
    for _ in range(shots):
        y = int(rng.choice(Q, p=probs))
        counts[y] += 1
        outcomes.append(y)
        if factors is not None:
            continue
        r = find_order(y, Q, a, N)
        if r is None or r % 2 != 0:
            continue
        half = pow(a, r // 2, N)
        if half == N - 1:
            continue
        f1 = math.gcd(N, half - 1)
        f2 = math.gcd(N, half + 1)
        if 1 < f1 < N and 1 < f2 < N:
            factors = (f1, f2)
            order = r
            first_y = y
    return {
        "N": N, "a": a, "qbits": qbits, "Q": Q, "shots": shots,
        "counts": counts, "outcomes": outcomes, "order": order,
        "factors": factors, "first_y": first_y,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Shor's algorithm for N=15")
    parser.add_argument("N", type=int, nargs="?", default=15)
    parser.add_argument("a", type=int, nargs="?", default=2)
    parser.add_argument("--shots", type=int, default=200)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--qbits", type=int, default=4)
    parser.add_argument("--wbits", type=int, default=4)
    args = parser.parse_args()

    result = factor_shor(args.N, args.a, args.shots, args.seed,
                         args.qbits, args.wbits)
    print(f"Shor's algorithm (simulated QFT)")
    print(f"N={result['N']} a={result['a']} Q={result['Q']} "
          f"shots={result['shots']}")
    counts = result["counts"]
    print("counts: " + ", ".join(f"{y}:{counts[y]}" for y in range(result["Q"])))
    if result["factors"] is None:
        print("no factorization found")
        return 1
    print(f"first informative y={result['first_y']}: "
          f"{result['first_y']}/{result['Q']} -> r={result['order']}")
    half = pow(result["a"], result["order"] // 2, result["N"])
    print(f"2^(r/2) mod N = {half}")
    print(f"gcd(N, half-1) = {math.gcd(result['N'], half - 1)}")
    print(f"gcd(N, half+1) = {math.gcd(result['N'], half + 1)}")
    print(f"{result['N']} = {result['factors'][0]} x {result['factors'][1]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())