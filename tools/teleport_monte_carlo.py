#!/usr/bin/env python3
"""Run the batched SVL teleportation Monte Carlo against the exact Pauli channel.

Example:
    python3 tools/teleport_monte_carlo.py --n 1000000

The generated SVL program runs `--n` teleportation trials in chunks of 1000,
returns integer sums of the squared fidelities, and the tool reconstructs the
mean, standard deviation, standard error and 95% confidence interval.  Each
level is compared with the exact average over the example's Pauli channel.
"""

import argparse
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
from test_svl_teleport_monte_carlo import exact_pauli_mean, run_stats  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--n", type=int, default=1_000_000,
                    help="number of teleportation trials per noise level")
    ap.add_argument("--p", default="0,100,200,300,400,500",
                    help="comma-separated Pauli probabilities (0..1000)")
    ap.add_argument("--chunk", type=int, default=1000,
                    help="trials per SVL chunk (default 1000)")
    args = ap.parse_args()

    if args.n % args.chunk != 0:
        ap.error("--n must be a multiple of --chunk")

    ps = [int(x) for x in args.p.split(",") if x.strip()]
    print(f"SVL teleportation Monte Carlo: {args.n:,} trials per level, "
          f"{len(ps)} levels, chunk {args.chunk}")
    print(f"{'p':>4} {'mean fid':>10} {'std':>10} {'sem':>10} "
          f"{'95% CI':>18} {'exact':>10} {'diff':>10} {'sigma':>7} {'time':>7}")
    print("-" * 96)
    for p in ps:
        t0 = time.time()
        got = run_stats(args.n, p, args.chunk)
        exact = exact_pauli_mean(p)
        diff = got["mean"] - exact
        sigma = diff / got["sem"] if got["sem"] > 0 else 0.0
        if p == 0:
            # The Q15 state representation floors the perfect channel at
            # 32767/32768 in f0, so there is no statistical spread to report.
            print(f"{p:>4} {got['mean']:>10.6f} {0.0:>10.6f} "
                  f"{0.0:>10.6f} {'Q15 floor':>18} "
                  f"{exact:>10.6f} {diff:>+10.6f} {'n/a':>7} "
                  f"{time.time() - t0:>6.2f}s")
            continue
        print(f"{p:>4} {got['mean']:>10.6f} {got['std']:>10.6f} "
              f"{got['sem']:>10.6f} "
              f"[{got['mean'] - got['ci95']:.6f}, {got['mean'] + got['ci95']:.6f}] "
              f"{exact:>10.6f} {diff:>+10.6f} {sigma:>+7.2f} "
              f"{time.time() - t0:>6.2f}s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())