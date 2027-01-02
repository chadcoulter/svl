#!/usr/bin/env python3
"""Exact model for repeated noisy syndrome extraction (site/qm_gates.js).

One data-error event per shot (bit flip prob p on each of three qubits),
R independent noisy syndrome measurements per bit (error prob q), per-bit
majority vote, one correction.  Everything is classical, so the logical
failure rate is exact:

  q_maj(R) = P(Binom(R, q) > R/2)
  P_fail   = sum over data patterns e and voted-bit errors b of
             P(e) * q_maj^|b| * (1-q_maj)^(2-|b|) * fail(e, b)

fail means the corrected pattern has odd parity inside a block.
"""

from __future__ import annotations

import math
from itertools import product


def q_majority(rounds: int, q: float) -> float:
    need = rounds // 2 + 1
    return sum(math.comb(rounds, k) * q ** k * (1 - q) ** (rounds - k) for k in range(need, rounds + 1))


def fail_after(e: int, syn: int) -> bool:
    corr = {1: 0, 3: 1, 2: 2}.get(syn, -1)
    e2 = e ^ (1 << corr) if corr >= 0 else e
    return bool((((e2 >> 0) & 1) ^ ((e2 >> 1) & 1) ^ ((e2 >> 2) & 1)))


def rate(p: float, q: float, rounds: int) -> float:
    qm = q_majority(rounds, q)
    total = 0.0
    for e in range(8):
        w = bin(e).count("1")
        pe = p ** w * (1 - p) ** (3 - w)
        s0 = ((e >> 0) & 1) ^ ((e >> 1) & 1)
        s1 = ((e >> 1) & 1) ^ ((e >> 2) & 1)
        true = s0 | (s1 << 1)
        for b0, b1 in product((0, 1), repeat=2):
            pb = (qm ** (b0 + b1)) * ((1 - qm) ** (2 - b0 - b1))
            if fail_after(e, true ^ b0 ^ (b1 << 1)):
                total += pe * pb
    return total


def main() -> int:
    checks = failures = 0

    def check(name: str, ok: bool, detail: str = "") -> None:
        nonlocal checks, failures
        checks += 1
        if not ok:
            failures += 1
            print(f"FAIL {name}  {detail}")

    check("q_maj(1, q) = q", abs(q_majority(1, 0.01) - 0.01) < 1e-15)
    check("q_maj(3, q) = 3q^2-2q^3", abs(q_majority(3, 0.1) - (3 * 0.01 - 2 * 0.001)) < 1e-15)

    for p, q in ((0.01, 0.01), (0.10, 0.10)):
        print(f"p=q={p:.2f}")
        for rounds in (1, 3, 5):
            r = rate(p, q, rounds)
            floor = 3 * p * p - 2 * p * p * p
            print(f"  R={rounds}  exact {r*100:.4f}%  floor(3p^2) {floor*100:.4f}%")
            check(f"R={rounds} failure >= floor at p={p}", r >= floor - 1e-12, f"{r} < {floor}")
        check("more rounds never hurt at p=q=0.01" if p == 0.01 else "R=3 beats R=1 at p=0.10",
              rate(p, q, 3) <= rate(p, q, 1) + 1e-12)

    print(f"{checks - failures}/{checks} checks passed")
    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
