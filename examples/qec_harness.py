#!/usr/bin/env python3
"""Reference check for the repetition-code decoder used in site/qm_gates.js.

Builds the same 5-qubit circuit in NumPy (data 0..2, syndrome ancillas 3,4),
injects each of the eight bit-flip patterns on the data qubits, extracts the
syndrome deterministically, applies the decoder's correction and checks:

  * the syndrome table is a bijection for weight-1 errors (10 -> q0,
    11 -> q1, 01 -> q2) and 00 for no error,
  * weight-1 errors are corrected (logical parity 0),
  * weight-2 and weight-3 errors are logical failures (parity 1),
  * the resulting logical error law is exactly 3p^2 - 2p^3.

This is the design oracle; the browser run (qec command) checks that the
wasm-backed JS engine reproduces it statistically.
"""

from __future__ import annotations

import itertools
import math


def apply_gate(state, n, name, a, b=None):
    st = state
    if name == "h":
        q = a
        out = st.copy()
        step = 1 << q
        for i in range(len(st)):
            j = i ^ step
            if i < j:
                out[i] = (st[i] + st[j]) / math.sqrt(2)
                out[j] = (st[i] - st[j]) / math.sqrt(2)
        return out
    if name == "x":
        q = a
        out = st.copy()
        step = 1 << q
        for i in range(len(st)):
            j = i ^ step
            if i < j:
                out[i], out[j] = st[j], st[i]
        return out
    if name == "cnot":
        c, t = a, b
        out = st.copy()
        for i in range(len(st)):
            j = i ^ (1 << t)
            if ((i >> c) & 1) and i < j:
                out[i], out[j] = st[j], st[i]
        return out
    raise ValueError(name)


def run_pattern(errors: tuple[int, ...], correct: bool = True):
    n = 5
    st = [0.0] * (1 << n)
    st[0] = 1.0
    for q in errors:
        st = apply_gate(st, n, "x", q)
    # syndrome extraction: a3 = d0^d1, a4 = d1^d2
    st = apply_gate(st, n, "cnot", 0, 3)
    st = apply_gate(st, n, "cnot", 1, 3)
    st = apply_gate(st, n, "cnot", 1, 4)
    st = apply_gate(st, n, "cnot", 2, 4)
    # deterministic basis state: read ancillas from the populated index
    idx = max(range(len(st)), key=lambda i: abs(st[i]))
    m0 = (idx >> 3) & 1
    m1 = (idx >> 4) & 1
    syn = m0 | (m1 << 1)
    corr = {1: 0, 3: 1, 2: 2}.get(syn, -1)
    if correct and corr >= 0:
        st = apply_gate(st, n, "x", corr)
    idx = max(range(len(st)), key=lambda i: abs(st[i]))
    logical = ((idx >> 0) & 1) ^ ((idx >> 1) & 1) ^ ((idx >> 2) & 1)
    return syn, corr, logical


def main() -> int:
    checks = 0
    failures = 0

    def check(name: str, ok: bool, detail: str = "") -> None:
        nonlocal checks, failures
        checks += 1
        if not ok:
            failures += 1
            print(f"FAIL {name}  {detail}")

    table = {}
    for r in range(4):
        for pat in itertools.combinations(range(3), r):
            syn, corr, logical = run_pattern(pat)
            table[pat] = (syn, corr, logical)
            if r == 0:
                check("no error: syndrome 00", syn == 0 and corr == -1, f"{pat} {syn} {corr}")
                check("no error: logical 0", logical == 0, f"{logical}")
            elif r == 1:
                check(f"single error {pat} is corrected", logical == 0, f"syn {syn} corr {corr} logical {logical}")
                check(f"single error {pat} syndrome points at it",
                      corr == pat[0], f"corr {corr} pat {pat}")
            else:
                check(f"weight-{r} error {pat} is a logical failure", logical == 1,
                      f"syn {syn} corr {corr} logical {logical}")

    for p in (0.01, 0.05, 0.10):
        enumerated = 0.0
        for pat, (syn, corr, logical) in table.items():
            r = len(pat)
            enumerated += (p ** r) * ((1 - p) ** (3 - r)) * logical
        theory = 3 * p * p - 2 * p * p * p
        check(f"law p={p}", abs(enumerated - theory) < 1e-12, f"{enumerated} vs {theory}")

    print(f"{checks - failures}/{checks} checks passed")
    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
