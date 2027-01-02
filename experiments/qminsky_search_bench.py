#!/usr/bin/env python3
"""Benchmark the Q-Minsky DEC-JZ/Q-seeding loop against classical search.

Two claims from the Q-Minsky report are tested here:

1. "Quadratic (Grover-like) speedup for unstructured search."
2. "DEC-JZ + Q-seeding ... branch-and-bound advantage" on retrosynthesis.

The repository contains the Q-seeding/DEC-JZ primitives (examples/
photonic_qminsky.svl, examples/bench_qminsky_candidates.svl) but no
retrosynthesis dataset or search engine.  This harness therefore uses:

  * a synthetic route-search instance with exactly 270 route nodes and 331
    template edges (a stand-in for the missing 270-molecule/331-template
    chemistry instance; it is not a chemistry dataset), and
  * the Q-seeding primitive ported from the SVL example (xorshift32, the
    129-point cos^2 table, and the same truncating integer arithmetic).

The Q-Minsky route search is a stochastic depth-first search: the register
enumerates candidates, Q-seeding supplies a stochastic child order, and a
DEC-JZ budget caps the work.  It does not use an admissible cost bound.  The
classical baseline is best-first branch-and-bound with the same oracle and a
cost threshold.  Both get the same evaluation budget.

Run:  python3 experiments/qminsky_search_bench.py
Test: python3 -m pytest tests/test_qminsky_search_bench.py -q
"""
from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Iterable

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SVL = ROOT / "examples" / "photonic_qminsky.svl"
M = (1 << 31) - 1
N_NODES = 270
N_EDGES = 331
N_SEEDS = 30
BUDGET = 5000


# ---------------------------------------------------------------------------
# Q-seeding primitive (ported from the SVL example)
# ---------------------------------------------------------------------------

def load_table(path: Path = SVL) -> list[int]:
    text = path.read_text()
    m = re.search(r"let table: int = \[(.*?)\]", text, re.S)
    if not m:
        raise RuntimeError(f"table not found in {path}")
    return [int(x) for x in m.group(1).split(",")]


TABLE = load_table()


def xs31(s: int) -> int:
    x = s & M
    x ^= (x << 13) & M
    x ^= x >> 17
    x ^= (x << 5) & M
    return x & M


def sdiv(a: int, b: int) -> int:
    q = abs(a) // abs(b)
    return -q if (a < 0) != (b < 0) else q


def shift_i(low: int, ctl: int) -> int:
    return (173 * low + 419 * ctl) * 128 // 6283


def gate(ps: int, sh: int) -> int:
    s2 = (ps + ((sh << 24) & M)) & M
    i = s2 >> 24
    frac = (s2 >> 14) & 1023
    t0, t1 = TABLE[i], TABLE[i + 1]
    return t0 + sdiv((t1 - t0) * frac, 1024)


def q_seed(ctr: int, ctl: int, reg: int, bp: int, seed: int) -> dict:
    """Return the QStats of the SVL q_seed for a single register."""
    sh = shift_i(ctr, ctl)
    ps = xs31(seed + 19088743)
    ts = xs31(seed + 165559113)
    ones = sump = 0
    minp, maxp = 10000, 0
    for _ in range(bp):
        ps = xs31(ps)
        ts = xs31(ts)
        p = gate(ps, sh)
        thr = (ts >> 20) & 4095
        if thr * 10000 < p * 4096:
            ones += 1
        sump += p
        minp = min(minp, p)
        maxp = max(maxp, p)
    return {"count": bp, "ones": ones, "sump": sump,
            "minp": minp, "maxp": maxp}


def q_bit(ctr: int, ctl: int, seed: int) -> int:
    return 1 if q_seed(ctr, ctl, 0, 1, seed)["ones"] else 0


# ---------------------------------------------------------------------------
# Unstructured search: one marked item among N
# ---------------------------------------------------------------------------

def unstructured_search(n: int = 270, seeds: int = N_SEEDS,
                        budget: int = 100000) -> dict:
    rng = np.random.default_rng(20261212)
    rows = []
    for s in range(seeds):
        mark = int(rng.integers(n))
        # Classical deterministic linear scan.
        rows.append({"method": "linear_scan", "seed": s,
                     "queries": mark + 1, "found": True})
        # Q-Minsky literal loop: sequential enumeration with one Q-seed per
        # candidate.  The statistic is computed but does not prune or reorder,
        # so this is a linear scan plus Q-seeding overhead.
        queries = 0
        found = False
        for c in range(n):
            q_seed(c, 0, 0, 8, 1000 + s * 97 + c)
            queries += 1
            if c == mark:
                found = True
                break
        rows.append({"method": "qminsky_literal", "seed": s,
                     "queries": queries, "found": found})
        # Simulated Grover, for reference only.
        iters = int(math.ceil(math.pi / 4 * math.sqrt(n)))
        rows.append({"method": "grovers_reference", "seed": s,
                     "queries": iters, "found": True})

    out = {}
    for method in ["linear_scan", "qminsky_literal", "grovers_reference"]:
        vals = np.array([r["queries"] for r in rows if r["method"] == method],
                        dtype=float)
        out[method] = {
            "median": float(np.median(vals)),
            "mean": float(np.mean(vals)),
            "min": float(np.min(vals)),
            "max": float(np.max(vals)),
            "success_rate": float(np.mean(
                [r["found"] for r in rows if r["method"] == method])),
        }
    # Bootstrap 95% CI for the median difference qminsky - linear.
    diffs = np.array([
        r["queries"] for r in rows if r["method"] == "qminsky_literal"
    ]) - np.array([r["queries"] for r in rows if r["method"] == "linear_scan"])
    rng2 = np.random.default_rng(7)
    boot = np.array([np.median(rng2.choice(diffs, len(diffs), replace=True))
                     for _ in range(2000)])
    out["median_diff_qminsky_minus_linear"] = {
        "median": float(np.median(diffs)),
        "ci95": [float(np.percentile(boot, 2.5)),
                 float(np.percentile(boot, 97.5))],
    }
    return {"n": n, "seeds": seeds, "rows": rows, "summary": out}


# ---------------------------------------------------------------------------
# Synthetic route-search instance: 270 nodes, 331 edges
# ---------------------------------------------------------------------------

def make_instance(seed: int = 0) -> dict:
    rng = np.random.default_rng(seed)
    layers = [15, 45, 60, 55, 50, 45]
    assert sum(layers) == N_NODES
    layer_of = []
    for li, count in enumerate(layers):
        layer_of.extend([li] * count)
    successors = {i: [] for i in range(N_NODES)}
    edge_cost = {}

    # A random arborescence gives every non-source node one parent and
    # guarantees connectivity.  Then add random cross edges until exactly
    # N_EDGES edges exist.
    for v in range(N_NODES):
        if layer_of[v] == 0:
            continue
        parents = [u for u in range(N_NODES)
                   if layer_of[u] == layer_of[v] - 1]
        u = int(rng.choice(parents))
        successors[u].append(v)
        edge_cost[(u, v)] = int(rng.integers(5, 13))

    existing = set(edge_cost)
    candidates = [(u, v) for u in range(N_NODES) for v in range(N_NODES)
                  if layer_of[v] == layer_of[u] + 1
                  and (u, v) not in existing]
    rng.shuffle(candidates)
    for u, v in candidates[:N_EDGES - len(edge_cost)]:
        successors[u].append(v)
        edge_cost[(u, v)] = int(rng.integers(5, 13))
    assert len(edge_cost) == N_EDGES, len(edge_cost)

    # One hidden cheap route: walk backwards from a random target so the
    # path is guaranteed to exist, then set its edges to 1-2.  Everything
    # else is 5-12, so the threshold admits essentially this route.
    targets = [u for u in range(N_NODES) if layer_of[u] == 5]
    cur = int(rng.choice(targets))
    cheap = [cur]
    for li in range(5, 0, -1):
        parents = [u for u in range(N_NODES)
                   if layer_of[u] == li - 1 and cur in successors[u]]
        u = int(rng.choice(parents))
        edge_cost[(u, cur)] = int(rng.integers(1, 3))
        cheap.append(u)
        cur = u
    cheap.reverse()
    threshold = sum(edge_cost[(cheap[i], cheap[i + 1])]
                   for i in range(len(cheap) - 1))
    return {
        "nodes": N_NODES,
        "edges": len(edge_cost),
        "layers": layers,
        "layer_of": layer_of,
        "successors": successors,
        "edge_cost": edge_cost,
        "cheap_path": cheap,
        "threshold": threshold,
    }


def min_remaining(instance: dict) -> dict:
    """Admissible optimistic bound: one per remaining layer (costs >= 1)."""
    best = {}
    for u in range(N_NODES):
        li = instance["layer_of"][u]
        best[u] = 5 - li
    return best


def classical_branch_and_bound(inst: dict, budget: int = BUDGET) -> dict:
    """Best-first search with a threshold and an admissible lower bound."""
    T = inst["threshold"]
    lr = min_remaining(inst)
    source = [u for u in range(N_NODES) if inst["layer_of"][u] == 0]
    target = [u for u in range(N_NODES) if inst["layer_of"][u] == 5]
    target_set = set(target)
    heap = [(lr[u], 0, u, 0, (u,)) for u in source]
    np_heap = heap
    import heapq
    heapq.heapify(np_heap)
    evals = 0
    best = T + 1
    while np_heap and evals < budget:
        bound, _, u, cost, path = heapq.heappop(np_heap)
        evals += 1
        if bound >= best:
            continue
        if u in target_set and cost <= T:
            return {"found": True, "evals": evals, "cost": cost,
                    "path": path, "budget": budget}
        for v in inst["successors"][u]:
            nc = cost + inst["edge_cost"][(u, v)]
            if nc > T:
                continue
            b = nc + lr[v]
            if b <= T:
                heapq.heappush(np_heap, (b, 0, v, nc, path + (v,)))
    return {"found": False, "evals": evals, "cost": None,
            "path": None, "budget": budget}


def qminsky_route_search(inst: dict, budget: int = BUDGET,
                        seed: int = 0) -> dict:
    """Stochastic DFS: Q-seeding orders children, DEC-JZ caps the work.

    No admissible cost bound is used; a path is only pruned when the budget
    runs out.  This is the mechanism implied by the shipped loop (register
    enumeration + Q-seed statistic + decrement budget).
    """
    source = [u for u in range(N_NODES) if inst["layer_of"][u] == 0]
    target_set = {u for u in range(N_NODES) if inst["layer_of"][u] == 5}
    # Deterministic stochastic child order from Q-seeding.
    order_cache = {}

    def order(u: int) -> list[int]:
        if u not in order_cache:
            succs = list(inst["successors"][u])
            succs.sort(key=lambda v: (q_bit(v, 0, 900003 + seed * 131 + u * 17),
                                     v))
            order_cache[u] = succs
        return order_cache[u]

    stack = [(u, 0, (u,)) for u in reversed(source)]
    evals = 0
    while stack and evals < budget:
        u, cost, path = stack.pop()
        evals += 1
        if u in target_set and cost <= inst["threshold"]:
            return {"found": True, "evals": evals, "cost": cost,
                    "path": path, "budget": budget}
        for v in reversed(order(u)):
            stack.append((v, cost + inst["edge_cost"][(u, v)],
                          path + (v,)))
    return {"found": False, "evals": evals, "cost": None,
            "path": None, "budget": budget}


def qminsky_route_bounded(inst: dict, budget: int = BUDGET,
                          seed: int = 0) -> dict:
    """DFS with the same admissible bound and threshold, Q-seeded order.

    Ablation: if this matches classical B&B, the advantage is the bound,
    not the Q-seeding.
    """
    source = [u for u in range(N_NODES) if inst["layer_of"][u] == 0]
    target_set = {u for u in range(N_NODES) if inst["layer_of"][u] == 5}
    lr = min_remaining(inst)
    order_cache = {}

    def order(u: int) -> list[int]:
        if u not in order_cache:
            succs = list(inst["successors"][u])
            succs.sort(key=lambda v: (q_bit(v, 0, 900003 + seed * 131 + u * 17),
                                     v))
            order_cache[u] = succs
        return order_cache[u]

    stack = [(u, 0, (u,)) for u in reversed(source)]
    evals = 0
    while stack and evals < budget:
        u, cost, path = stack.pop()
        evals += 1
        if u in target_set and cost <= inst["threshold"]:
            return {"found": True, "evals": evals, "cost": cost,
                    "path": path, "budget": budget}
        for v in reversed(order(u)):
            nc = cost + inst["edge_cost"][(u, v)]
            if nc > inst["threshold"]:
                continue
            if nc + lr[v] > inst["threshold"]:
                continue
            stack.append((v, nc, path + (v,)))
    return {"found": False, "evals": evals, "cost": None,
            "path": None, "budget": budget}


def route_benchmark(seeds: int = N_SEEDS, budget: int = BUDGET) -> dict:
    inst = make_instance(0)
    rows = []
    cbb = classical_branch_and_bound(inst, budget)
    rows.append({"method": "classical_bb", "seed": -1, **cbb})
    for s in range(seeds):
        q = qminsky_route_search(inst, budget, seed=s)
        rows.append({"method": "qminsky_route", "seed": s, **q})
        qb = qminsky_route_bounded(inst, budget, seed=s)
        rows.append({"method": "qminsky_route_bounded", "seed": s, **qb})
    out = {"instance": {k: inst[k] for k in
                       ["nodes", "edges", "threshold", "cheap_path"]},
           "budget": budget, "rows": rows}
    for method in ["classical_bb", "qminsky_route", "qminsky_route_bounded"]:
        rr = [r for r in rows if r["method"] == method]
        out[method] = {
            "success_rate": float(np.mean([r["found"] for r in rr])),
            "median_evals_success": float(np.median(
                [r["evals"] for r in rr if r["found"]])) if any(r["found"] for r in rr) else None,
            "max_evals": int(max(r["evals"] for r in rr)),
        }
    return out


# ---------------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=N_SEEDS)
    ap.add_argument("--budget", type=int, default=BUDGET)
    ap.add_argument("--json", type=Path, default=None)
    args = ap.parse_args()

    un = unstructured_search(seeds=args.seeds)
    route = route_benchmark(seeds=args.seeds, budget=args.budget)
    result = {"unstructured": un, "route": route}
    text = json.dumps(result, indent=2, default=lambda o: o.item()
                      if hasattr(o, "item") else str(o))
    print(text)
    if args.json:
        args.json.write_text(text)


if __name__ == "__main__":
    main()