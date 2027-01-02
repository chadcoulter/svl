#!/usr/bin/env python3
"""Exact invariants of the Q-Minsky register machine.

Model
-----
Control register: K qubits, dimension d = 2**K.  Counter: N levels.
    CINC = |0...0><0...0| (x I_N) + (I - |0...0><0...0|) (x S_N)
    W_K  = (H_K (x) I_N) CINC (H_K (x) I_N)
where S_N is the cyclic increment and H_K = H (x) ... (x) H.

Predicted, and tested here:
  * fixed-point dimension dim ker(W_K - I) = N + 2**K - 1
  * W_K**N = I (period divides N; order is N for N > 1)
  * momentum-space determinant det(W_k) = exp(-i (2**K - 1) k),
    so the winding number is -(2**K - 1)
  * the equality N + 2**K - 1 = 2**(K+1) - 1 holds only when N = 2**K.

Run:  python3 experiments/qminsky_register_invariants.py
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]


def H_k(k: int) -> np.ndarray:
    H = np.array([[1.0, 1.0], [1.0, -1.0]], dtype=complex) / math.sqrt(2.0)
    out = np.array([[1.0 + 0.0j]], dtype=complex)
    for _ in range(k):
        out = np.kron(out, H)
    return out


def shift(n: int) -> np.ndarray:
    S = np.zeros((n, n), dtype=complex)
    for v in range(n):
        S[(v + 1) % n, v] = 1.0
    return S


def build_W(k: int, n: int) -> np.ndarray:
    d = 1 << k
    C = np.zeros((d * n, d * n), dtype=complex)
    for c in range(d):
        block = np.eye(n) if c == 0 else shift(n)
        C[c * n:(c + 1) * n, c * n:(c + 1) * n] = block
    U = np.kron(H_k(k), np.eye(n))
    return U @ C @ U.conj().T


def fixed_dimension(W: np.ndarray, tol: float = 1e-8) -> int:
    s = np.linalg.svd(W - np.eye(W.shape[0]), compute_uv=False)
    return int(np.sum(s < tol))


def winding(k: int, ngrid: int = 4000) -> float:
    """Slope of unwrapped arg det(D(k)); D(k) has 2**k-1 copies of e^{-ik}."""
    d = 1 << k
    ks = 2.0 * np.pi * np.arange(ngrid) / ngrid
    phases = np.where(np.arange(d) == 0, 1.0 + 0.0j,
                      np.exp(-1j * ks)[:, None])
    dets = np.prod(phases, axis=1)
    unwrapped = np.unwrap(np.angle(dets))
    return float(np.polyfit(ks, unwrapped, 1)[0])


def run_grid(max_dim: int = 1024, ngrid: int = 4000) -> dict:
    rows = []
    for k in range(1, 7):
        for n in [2, 3, 4, 5, 6, 7, 8, 16, 32, 64]:
            dim = (1 << k) * n
            if dim > max_dim:
                rows.append({
                    "K": k, "N": n, "dim": dim,
                    "fp_numeric": None,
                    "fp_expected": n + 2 ** k - 1,
                    "W_N_identity_error": None,
                    "winding": winding(k, ngrid),
                    "winding_expected": -(2 ** k - 1),
                    "note": "dim > max_dim; structural only",
                })
                continue
            W = build_W(k, n)
            fp = fixed_dimension(W)
            perr = float(np.max(np.abs(
                np.linalg.matrix_power(W, n) - np.eye(dim))))
            rows.append({
                "K": k, "N": n, "dim": dim,
                "fp_numeric": fp,
                "fp_expected": n + 2 ** k - 1,
                "fp_ok": fp == n + 2 ** k - 1,
                "W_N_identity_error": perr,
                "winding": winding(k, ngrid),
                "winding_expected": -(2 ** k - 1),
                "winding_ok": abs(winding(k, ngrid) - (-(2 ** k - 1))) < 1e-9,
                "equals_2powK1": fp == 2 ** (k + 1) - 1,
                "N_is_2K": n == 2 ** k,
            })
    return {"max_dim": max_dim, "rows": rows}


def summary(grid: dict) -> dict:
    rows = [r for r in grid["rows"] if r.get("fp_ok") is not None]
    return {
        "cases_numeric": len(rows),
        "fp_all_ok": all(r["fp_ok"] for r in rows),
        "winding_all_ok": all(r["winding_ok"] for r in rows),
        "max_WN_error": max(r["W_N_identity_error"] for r in rows),
        "fp_equals_2powK1_only_when_N_is_2K": all(
            r["equals_2powK1"] == r["N_is_2K"] for r in rows),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-dim", type=int, default=1024)
    ap.add_argument("--json", type=Path, default=None)
    args = ap.parse_args()
    grid = run_grid(args.max_dim)
    result = {"grid": grid, "summary": summary(grid)}
    text = json.dumps(result, indent=2)
    print(text)
    if args.json:
        args.json.write_text(text)


if __name__ == "__main__":
    main()