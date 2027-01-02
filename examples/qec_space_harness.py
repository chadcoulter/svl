#!/usr/bin/env python3
"""Optimal space-time decoder for the repetition code (threshold demo).

Model: d data qubits, T rounds.  Each round flips data qubits with prob p,
then measures the d-1 parity checks with error prob q.  The optimal decoder is
a Viterbi pass over the 2^d data-error states (for this code that is the same
as matching on the space-time graph).  The logical bit is the parity of the
data error, which is invariant under stabilizers.

Checks:
  * Viterbi agrees with exhaustive MAP on every small instance (d=3, T=2),
  * the failure rate shows the expected crossing: larger d wins below
    threshold and loses above it.

Prints the exact reference rates the browser `qec space` compares against.
"""

from __future__ import annotations

import itertools
import math
import random

NEG = -1e300


def syndrome(e: int, d: int) -> int:
    s = 0
    for i in range(d - 1):
        s |= (((e >> i) & 1) ^ ((e >> (i + 1)) & 1)) << i
    return s


def viterbi(obs: list[int], p: float, q: float, d: int) -> int:
    size = 1 << d
    lp, l1p = math.log(max(p, 1e-12)), math.log(1 - p)
    lq, l1q = math.log(max(q, 1e-12)), math.log(1 - q)
    dp = [NEG] * size
    dp[0] = 0.0
    for o in obs:
        ndp = [NEG] * size
        for prev in range(size):
            base = dp[prev]
            if base <= NEG / 2:
                continue
            for delta in range(size):
                w = bin(delta).count("1")
                nxt = prev ^ delta
                mism = bin(syndrome(nxt, d) ^ o).count("1")
                val = base + w * lp + (d - w) * l1p + mism * lq + (d - 1 - mism) * l1q
                if val > ndp[nxt]:
                    ndp[nxt] = val
        dp = ndp
    best = max(range(size), key=lambda i: dp[i])
    return bin(best).count("1") & 1


def map_best(obs: list[int], p: float, q: float, d: int) -> tuple[float, float]:
    """Best log-likelihood for an even and an odd final parity (small d, T)."""
    best = [NEG, NEG]
    size = 1 << d
    for traj in itertools.product(range(size), repeat=len(obs)):
        val = 0.0
        e = 0
        for delta, o in zip(traj, obs):
            w = bin(delta).count("1")
            e ^= delta
            mism = bin(syndrome(e, d) ^ o).count("1")
            val += (w * math.log(max(p, 1e-12)) + (d - w) * math.log(1 - p) +
                    mism * math.log(max(q, 1e-12)) + (d - 1 - mism) * math.log(1 - q))
        par = bin(e).count("1") & 1
        if val > best[par]:
            best[par] = val
    return best[0], best[1]


def run(d: int, T: int, p: float, q: float, shots: int, seed: int) -> float:
    rng = random.Random(seed)
    bad = 0
    for _ in range(shots):
        e = 0
        obs = []
        for _ in range(T):
            for i in range(d):
                if rng.random() < p:
                    e ^= 1 << i
            s = syndrome(e, d)
            o = s
            for i in range(d - 1):
                if rng.random() < q:
                    o ^= 1 << i
            obs.append(o)
        # final noiseless syndrome: removes the last-round ambiguity between a
        # data error and a measurement error
        obs.append(syndrome(e, d))
        if viterbi(obs, p, q, d) != (bin(e).count("1") & 1):
            bad += 1
    return bad / shots



def main() -> int:
    checks = failures = 0

    def check(name: str, ok: bool, detail: str = "") -> None:
        nonlocal checks, failures
        checks += 1
        if not ok:
            failures += 1
            print(f"FAIL {name}  {detail}")

    # exhaustive agreement, d=3 T=2
    d, T = 3, 2
    for obs in itertools.product(range(1 << (d - 1)), repeat=T):
        for p, q in ((0.03, 0.03), (0.1, 0.05)):
            seq = list(obs) + [0]          # same final noiseless syndrome
            got = viterbi(seq, p, q, d)
            even, odd = map_best(seq, p, q, d)
            if abs(even - odd) < 1e-9:
                continue
            want = 0 if even > odd else 1
            check(f"viterbi==map obs={obs} p={p} q={q}", got == want, f"{got} != {want}")

    print("d=3 T=3   p=q   failure")
    ps = [0.01, 0.03, 0.06, 0.10, 0.15, 0.20]
    table = {}
    for d, T in ((3, 3), (5, 5)):
        row = []
        for p in ps:
            r = run(d, T, p, p, 2000 if d == 3 else 800, 1000 + d * 7 + int(p * 1000))
            row.append(r)
        table[d] = row
        print(f"d={d} T={T} " + "  ".join(f"p={p}:{r*100:.2f}%" for p, r in zip(ps, row)))

    # crossing: below threshold larger d is better, above it is worse
    check("d=5 beats d=3 at p=0.01", table[5][0] < table[3][0], f"{table[5][0]} vs {table[3][0]}")
    check("d=5 loses to d=3 at p=0.20", table[5][-1] > table[3][-1], f"{table[5][-1]} vs {table[3][-1]}")

    print(f"{checks - failures}/{checks} checks passed")
    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
