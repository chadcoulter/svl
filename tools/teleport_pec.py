#!/usr/bin/env python3
"""Probabilistic error cancellation (PEC) for the noisy SVL teleportation link.

The new high-statistics data shows the noisy output channel has Pauli
eigenvalue chi(p) = (1 - p)^2, i.e. it is depolarizing in the Pauli basis.
The inverse depolarizing channel has the quasi-probability weights

    w_I = (1 + 3/chi) / 4,      w_P = (1 - 1/chi) / 4   (P in X,Y,Z)

so sampling a correction Pauli P with probability |w_P| / sum(|w|) and
multiplying by sign(w_P) * sum(|w|) gives an unbiased estimator of the
noiseless fidelity.  This tool runs that estimator inside SVL: for every shot
it samples a correction, applies it to Bob's qubit after the standard
feed-forward, and accumulates the signed weighted fidelity.

Example:
    python3 tools/teleport_pec.py --n 1000000
"""

import argparse
import math
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "photonic_qminsky_teleport.svl"
RUNNER = ROOT / "examples" / "run_example.py"
sys.path.insert(0, str(ROOT / "tests"))
from test_svl_teleport_monte_carlo import run_stats  # noqa: E402

D = 10000
PEC_CHUNK = 500

_PEC_MAIN = """  func main() type int {{
    let n: int = {n}
    let p: int = {p}
    let chunk: int = {chunk}
    let S: int = {S}
    let W_I: int = {W_I}
    let W_P: int = {W_P}
    let D: int = {D}
    let Q: int = {Q}
    let ap: int = 0 - W_P
    let c: int = 0
    while c < n {{
      let sum: int = 0
      let sumsq: int = 0
      let k: int = 0
      while k < chunk {{
        let seed: int = c + k + 1
        let r: int = hash31(seed ^ 7919) % S
        let corr: int = 0
        let sign: int = 1
        if r < W_I then {{
          corr = 0
          sign = 1
        }} else {{
          if r < W_I + ap then {{
            corr = 1
            sign = -1
          }} else {{
            if r < W_I + 2 * ap then {{
              corr = 2
              sign = -1
            }} else {{
              corr = 3
              sign = -1
            }}
          }}
        }}
        let nr: NoisyRes = teleport_noisy_corr(32768, 0, seed, seed + 1, seed, p, corr)
        let fid: int = (nr.f0 * nr.f0) / 32768
        let w: int = sign * S * fid / (D * Q)
        sum += w
        sumsq += w * w
        k += 1
      }}
      print_int(c / chunk)
      print(" ")
      print_int(sum)
      print(" ")
      print_int(sumsq)
      print("\\n")
      c += chunk
    }}
    return 0
  }}
}}
"""


def pec_params(p: int, d: int = D) -> dict:
    """Quasi-probability weights for the inverse depolarizing channel."""
    pf = p / 1000.0
    chi = (1.0 - pf) ** 2
    lam = 1.0 / chi
    w_i = (1.0 + 3.0 * lam) / 4.0
    w_p = (1.0 - lam) / 4.0
    w_i_int = round(w_i * d)
    w_p_int = round(w_p * d)
    s = abs(w_i_int) + 3 * abs(w_p_int)
    # Scale the per-shot estimator so the accumulated integer is O(1000).
    q = max(1, (s * 20000) // (d * 1000))
    return {
        "p": p, "chi": chi, "lambda": lam, "w_i": w_i, "w_p": w_p,
        "W_I": w_i_int, "W_P": w_p_int, "S": s, "D": d, "Q": q,
        "overhead": (s / d) ** 2,
    }


def pec_source(n: int, p: int, chunk: int = PEC_CHUNK) -> str:
    prefix = EXAMPLE.read_text().split("  func main() type int {")[0]
    par = pec_params(p)
    return prefix + _PEC_MAIN.format(
        n=n, p=p, chunk=chunk, S=par["S"], W_I=par["W_I"],
        W_P=par["W_P"], D=par["D"], Q=par["Q"],
    )


def run_pec(n: int, p: int, chunk: int = PEC_CHUNK) -> dict:
    assert n % chunk == 0, "n must be a multiple of the chunk size"
    par = pec_params(p)
    with tempfile.TemporaryDirectory() as td:
        path = Path(td) / "pec.svl"
        path.write_text(pec_source(n, p, chunk))
        proc = subprocess.run(
            [sys.executable, str(RUNNER), str(path)],
            cwd=ROOT, capture_output=True, text=True, check=True,
        )
    rows = []
    for line in proc.stdout.splitlines():
        parts = line.split()
        if len(parts) == 3 and all(x.lstrip("-").isdigit() for x in parts):
            rows.append(tuple(int(x) for x in parts))
    assert len(rows) == n // chunk, (len(rows), n // chunk)
    total_sum = sum(r[1] for r in rows)
    total_sumsq = sum(r[2] for r in rows)
    mean_w = total_sum / n
    mean = par["Q"] * mean_w / 32768.0
    var_w = max(total_sumsq / n - mean_w * mean_w, 0.0)
    sem = par["Q"] * math.sqrt(var_w / n) / 32768.0
    return {
        "n": n, "p": p, "mean": mean, "sem": sem, "chunks": len(rows),
        "params": par,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--n", type=int, default=1_000_000,
                    help="shots per noise level (default 1,000,000)")
    ap.add_argument("--p", default="100,200,300,400,500",
                    help="comma-separated Pauli probabilities in per mille")
    ap.add_argument("--chunk", type=int, default=PEC_CHUNK,
                    help="shots per SVL chunk (default 500)")
    args = ap.parse_args()

    if args.n % args.chunk != 0:
        ap.error("--n must be a multiple of --chunk")

    ps = [int(x) for x in args.p.split(",") if x.strip()]
    print(f"SVL teleportation PEC: {args.n:,} shots per level, {len(ps)} levels")
    print(f"{'p':>4} {'noisy':>10} {'noisy_sem':>10} {'PEC':>10} {'PEC_sem':>10} "
          f"{'S^2/D^2':>9} {'meas_oh':>9} {'PEC-1':>10}")
    print("-" * 84)
    for p in ps:
        noisy = run_stats(args.n, p, args.chunk)
        pec = run_pec(args.n, p, args.chunk)
        measured = (pec["sem"] / noisy["sem"]) ** 2 if noisy["sem"] > 0 else 0.0
        print(f"{p:>4} {noisy['mean']:>10.6f} {noisy['sem']:>10.6f} "
              f"{pec['mean']:>10.6f} {pec['sem']:>10.6f} "
              f"{pec['params']['overhead']:>9.2f} {measured:>9.2f} "
              f"{pec['mean'] - 1.0:>+10.6f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())