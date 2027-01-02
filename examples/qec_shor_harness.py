#!/usr/bin/env python3
"""Exact reference for the Shor [[9,1,3]] decoder in site/qm_gates.js.

Enumerates all 4^9 Pauli patterns (I/X/Z/Y per qubit, depolarizing weights),
runs the same syndrome lookup + stabilizer-membership test, and prints the
exact logical failure rate.  Also checks that every weight-1 Pauli is
corrected (residual inside the stabilizer span).

The browser Monte Carlo (qec shor) should match these numbers within its
binomial error; the decoder itself is validated here independently of the
JS sampling.
"""

from __future__ import annotations

import itertools
import math

ZGENS = [0b000000011, 0b000000110, 0b000011000, 0b000110000, 0b011000000, 0b110000000]
XGENS = [0b000111111, 0b111111000]
NQ = 9


def parity(v: int) -> int:
    return bin(v).count("1") & 1


def syndrome(xm: int, zm: int) -> int:
    s = 0
    for i, g in enumerate(ZGENS):
        if parity(xm & g):
            s |= 1 << i
    for i, g in enumerate(XGENS):
        if parity(zm & g):
            s |= 1 << (6 + i)
    return s


def build_table() -> dict[int, int]:
    t = {0: 0}
    for i in range(NQ):
        for xm, zm in ((1 << i, 1 << i), (1 << i, 0), (0, 1 << i)):
            k = syndrome(xm, zm)
            if k not in t:
                t[k] = xm | (zm << NQ)
    return t


def basis() -> list[int]:
    gens = [g << NQ for g in ZGENS] + list(XGENS)
    rows: list[int] = []
    for g in gens:
        for r in rows:
            hb = r.bit_length() - 1
            if (g >> hb) & 1:
                g ^= r
        if g:
            rows.append(g)
    rows.sort(reverse=True)
    return rows


def in_span(v: int, rows: list[int]) -> bool:
    for r in rows:
        hb = r.bit_length() - 1
        if (v >> hb) & 1:
            v ^= r
    return v == 0


def residual(xm: int, zm: int, table: dict[int, int]) -> tuple[int, int]:
    c = table.get(syndrome(xm, zm), 0)
    return xm ^ (c & ((1 << NQ) - 1)), zm ^ (c >> NQ)


def main() -> int:
    rows = basis()
    table = build_table()
    checks = failures = 0

    def check(name: str, ok: bool, detail: str = "") -> None:
        nonlocal checks, failures
        checks += 1
        if not ok:
            failures += 1
            print(f"FAIL {name}  {detail}")

    # 22 = 1 + 9 X + 9 Y + 3 distinct Z syndromes (a Z error in any of
    # three qubits of a block shares one syndrome; correcting any is fine)
    check("table has 22 entries (0 + 9X + 9Y + 3 block Z groups)", len(table) == 22, str(len(table)))
    for q in range(NQ):
        for kind, xm, zm in (("X", 1 << q, 0), ("Z", 0, 1 << q), ("Y", 1 << q, 1 << q)):
            rx, rz = residual(xm, zm, table)
            check(f"weight-1 {kind}{q} corrected", in_span(rx | (rz << NQ), rows),
                  f"residual {rx:09b}/{rz:09b}")

    for p in (0.001, 0.01, 0.05):
        total = 0.0
        for pattern in itertools.product(range(4), repeat=NQ):
            # 0=I, 1=X, 2=Z, 3=Y
            w = 1.0
            xm = zm = 0
            for q, kind in enumerate(pattern):
                if kind == 0:
                    w *= (1 - p)
                else:
                    w *= p / 3
                    if kind in (1, 3):
                        xm |= 1 << q
                    if kind in (2, 3):
                        zm |= 1 << q
            if w == 0.0:
                continue
            rx, rz = residual(xm, zm, table)
            if not in_span(rx | (rz << NQ), rows):
                total += w
        print(f"p={p:<6} exact logical failure {total:.6f}")

    # Negative control: a repetition code has no defence against Z errors.
    for p in (0.01, 0.05, 0.10):
        rate = 3 * p * (1 - p) ** 2 + p ** 3
        print(f"p={p:<6} repetition-code phase failure {rate:.6f}")

    print(f"{checks - failures}/{checks} checks passed")
    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
