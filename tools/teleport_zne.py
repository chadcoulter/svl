#!/usr/bin/env python3
"""Zero-noise extrapolation (ZNE) benchmark for the SVL teleportation link.

The measured fidelity curve is F(p) = (1 + (1-p)^2) / 2, exactly quadratic in
p.  That means a quadratic extrapolation from p, p/2, p/4 recovers the
noiseless value, while a linear extrapolation from p and p/2 misses the
curvature.  This tool runs the SVL stats engine at the scaled noise levels,
fits the polynomial, and compares ZNE with the noisy value and with PEC.

Example:
    python3 tools/teleport_zne.py --p 500 --n-per-level 333000
"""

import argparse
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_svl_teleport_monte_carlo import run_stats  # noqa: E402
from teleport_pec import run_pec  # noqa: E402


def lagrange_weights(xs, x0: float = 0.0) -> list[float]:
    weights = []
    for i, xi in enumerate(xs):
        w = 1.0
        for j, xj in enumerate(xs):
            if i != j:
                w *= (x0 - xj) / (xi - xj)
        weights.append(w)
    return weights


def zne_estimate(points, degree: int) -> dict:
    """Extrapolate points [(p, mean, sem), ...] to p=0 with a polynomial."""
    if degree < 1 or degree >= len(points):
        raise ValueError("degree must be between 1 and len(points)-1")
    pts = points[:degree + 1]
    xs = [pt[0] for pt in pts]
    weights = lagrange_weights(xs, 0.0)
    estimate = sum(w * pt[1] for w, pt in zip(weights, pts))
    variance = sum((w * pt[2]) ** 2 for w, pt in zip(weights, pts))
    return {
        "degree": degree,
        "points": pts,
        "weights": weights,
        "estimate": estimate,
        "sem": math.sqrt(variance),
    }


def run_zne(p: int, n_per_level: int, degree: int = 2, chunk: int = 1000) -> dict:
    if degree == 1:
        levels = [p, p // 2]
    elif degree == 2:
        levels = [p, p // 2, p // 4]
    else:
        raise ValueError("degree must be 1 or 2")
    if len(set(levels)) != len(levels) or min(levels) <= 0:
        raise ValueError("noise levels must be distinct and positive")
    points = []
    for level in levels:
        st = run_stats(n_per_level, level, chunk)
        points.append((level, st["mean"], st["sem"]))
    est = zne_estimate(points, degree)
    est["levels"] = levels
    est["total_shots"] = n_per_level * len(levels)
    return est


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--p", type=int, default=500, help="noise level in per mille")
    ap.add_argument("--n-per-level", type=int, default=333_000,
                    help="shots at each scaled noise level")
    ap.add_argument("--chunk", type=int, default=1000)
    ap.add_argument("--no-pec", action="store_true",
                    help="skip the PEC comparison run")
    args = ap.parse_args()

    if args.n_per_level % args.chunk != 0:
        ap.error("--n-per-level must be a multiple of --chunk")

    p = args.p
    levels = [p, p // 2, p // 4]
    if len(set(levels)) != 3 or min(levels) <= 0:
        ap.error("p must be a positive multiple of 4 for the three-level fit")

    print(f"SVL teleportation ZNE: p={p}, {args.n_per_level:,} shots per level, "
          f"total {args.n_per_level * 3:,}")
    print(f"{'level':>5} {'p':>6} {'fid':>12} {'sem':>12}")
    print("-" * 42)
    points = []
    for i, level in enumerate(levels, 1):
        st = run_stats(args.n_per_level, level, args.chunk)
        points.append((level, st["mean"], st["sem"]))
        print(f"{i:>5} {level:>6} {st['mean']:>12.6f} {st['sem']:>12.6f}")

    quad = zne_estimate(points, 2)
    lin = zne_estimate(points, 1)
    print()
    print(f"ZNE quadratic (p, p/2, p/4): {quad['estimate']:.6f} "
          f"+/- {quad['sem']:.6f}   weights={['%.4f' % w for w in quad['weights']]}")
    print(f"ZNE linear   (p, p/2):       {lin['estimate']:.6f} "
          f"+/- {lin['sem']:.6f}   weights={['%.4f' % w for w in lin['weights']]}")

    total = args.n_per_level * 3
    noisy = run_stats(total, p, args.chunk)
    print()
    print(f"noisy reference ({total:,} shots at p={p}): "
          f"{noisy['mean']:.6f} +/- {noisy['sem']:.6f}")
    if not args.no_pec:
        pec = run_pec(total, p, 500)
        print(f"PEC ({total:,} shots at p={p}): "
              f"{pec['mean']:.6f} +/- {pec['sem']:.6f}")

    print()
    print(f"quadratic error from 1.0: {abs(quad['estimate'] - 1.0):.6f}")
    print(f"linear error from 1.0:    {abs(lin['estimate'] - 1.0):.6f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())