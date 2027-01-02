"""High-statistics teleportation Monte Carlo and its exact Pauli-channel target.

The SVL example now uses a 31-bit hash to decorrelate the two Bell-qubit noise
draws.  This module generates a batch SVL program that runs many teleportation
trials, returns chunk sums from Wasm, and compares the resulting mean fidelity
with the exact average over the Pauli error channel.
"""

import math
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "photonic_qminsky_teleport.svl"
RUNNER = ROOT / "examples" / "run_example.py"
CHUNK = 1000


# ---------------------------------------------------------------------------
# Exact Pauli-channel reference (dense 3-qubit statevector, complex128)
# ---------------------------------------------------------------------------

_I = np.eye(2, dtype=complex)
_X = np.array([[0, 1], [1, 0]], dtype=complex)
_Z = np.array([[1, 0], [0, -1]], dtype=complex)
_H = np.array([[1, 1], [1, -1]], dtype=complex) / np.sqrt(2.0)


def _single(gate, q):
    if q == 0:
        return np.kron(np.kron(gate, _I), _I)
    if q == 1:
        return np.kron(np.kron(_I, gate), _I)
    return np.kron(np.kron(_I, _I), gate)


def _cnot_matrix(c, t):
    m = np.eye(8, dtype=complex)
    for i in range(8):
        if ((i >> (2 - c)) & 1) and not ((i >> (2 - t)) & 1):
            j = i ^ (1 << (2 - t))
            m[[i, j], :] = m[[j, i], :]
    return m


_H0, _H1, _H2 = _single(_H, 0), _single(_H, 1), _single(_H, 2)
_X1, _X2 = _single(_X, 1), _single(_X, 2)
_Z1, _Z2 = _single(_Z, 1), _single(_Z, 2)
_XZ1, _XZ2 = _Z1 @ _X1, _Z2 @ _X2
_CNOT01, _CNOT12 = _cnot_matrix(0, 1), _cnot_matrix(1, 2)


def _measure(state, q, seed):
    p = np.abs(state) ** 2
    bit = 2 - q
    p0 = p[((np.arange(8) >> bit) & 1) == 0].sum()
    r = ((seed * 1103515245 + 12345) & 0x7FFFFFFF) / 100000.0
    m = 0 if r < p0 else 1
    state = state * (((np.arange(8) >> bit) & 1) == m)
    return m, state / np.linalg.norm(state)


def _teleport_pauli(e1, e2, seed1=1, seed2=2):
    state = np.zeros(8, dtype=complex)
    state[0] = 1.0
    state = _H1 @ state
    state = _CNOT12 @ state
    if e1 == 1:
        state = _X1 @ state
    elif e1 == 2:
        state = _Z1 @ state
    elif e1 == 3:
        state = _XZ1 @ state
    if e2 == 1:
        state = _X2 @ state
    elif e2 == 2:
        state = _Z2 @ state
    elif e2 == 3:
        state = _XZ2 @ state
    state = _CNOT01 @ state
    state = _H0 @ state
    m1, state = _measure(state, 0, seed1)
    m2, state = _measure(state, 1, seed2)
    if m2 == 1:
        state = _X2 @ state
    if m1 == 1:
        state = _Z2 @ state
    base = (m1 << 2) | (m2 << 1)
    return abs(state[base]) ** 2


def exact_pauli_mean(p: int) -> float:
    """Exact average teleportation fidelity for the example's Pauli channel.

    Per Bell qubit: I with probability 1 - 3p/4000, and X/Z/XZ each with
    probability p/4000.  The two qubits are independent.
    """
    probs = [(1 - 3 * p / 4000.0, 0), (p / 4000.0, 1),
             (p / 4000.0, 2), (p / 4000.0, 3)]
    total = 0.0
    for q1, e1 in probs:
        for q2, e2 in probs:
            total += q1 * q2 * _teleport_pauli(e1, e2)
    return total


# ---------------------------------------------------------------------------
# Batch SVL driver
# ---------------------------------------------------------------------------

_STATS_MAIN = """  func main() type int {{
    let n: int = {n}
    let p: int = {p}
    let chunk: int = {chunk}
    let c: int = 0
    while c < n {{
      let sum: int = 0
      let sumsq: int = 0
      let k: int = 0
      while k < chunk {{
        let seed: int = c + k + 1
        let nr: NoisyRes = teleport_noisy(32768, 0, seed, seed + 1, seed, p)
        let fid: int = (nr.f0 * nr.f0) / 32768
        sum += fid
        let x: int = fid / 64
        sumsq += x * x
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


def stats_source(n: int, p: int, chunk: int = CHUNK) -> str:
    prefix = EXAMPLE.read_text().split("  func main() type int {")[0]
    return prefix + _STATS_MAIN.format(n=n, p=p, chunk=chunk)


def run_stats(n: int, p: int, chunk: int = CHUNK) -> dict:
    assert n % chunk == 0, "n must be a multiple of the chunk size"
    with tempfile.TemporaryDirectory() as td:
        path = Path(td) / "stats.svl"
        path.write_text(stats_source(n, p, chunk))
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
    mean_q15 = total_sum / n
    mean_fid = mean_q15 / 32768.0
    # x = fid_q15 / 64, so sumsq is sum(x^2); undo the scaling.
    mean_fid_sq = (total_sumsq / n) * 4096.0 / (32768.0 * 32768.0)
    var = max(mean_fid_sq - mean_fid * mean_fid, 0.0)
    std = math.sqrt(var)
    sem = std / math.sqrt(n)
    return {
        "n": n, "p": p, "mean": mean_fid, "std": std, "sem": sem,
        "ci95": 1.96 * sem, "chunks": len(rows),
        "mean_q15": mean_q15,
    }


def test_stats_engine_matches_exact_channel():
    for p in (100, 300, 500):
        got = run_stats(20000, p)
        want = exact_pauli_mean(p)
        assert abs(got["mean"] - want) < 6 * got["sem"], (p, got, want)
        assert abs(got["mean"] - want) < 0.02, (p, got, want)


def test_stats_engine_perfect_channel():
    got = run_stats(10000, 0)
    assert got["mean"] == pytest.approx(1.0, abs=1e-3)
    assert got["std"] < 1e-3


def test_stats_engine_monotone_and_close():
    means = []
    for p in (0, 100, 200, 300, 400, 500):
        got = run_stats(20000, p)
        means.append(got["mean"])
        assert abs(got["mean"] - exact_pauli_mean(p)) < max(6 * got["sem"], 0.002)
    assert all(means[i] > means[i + 1] for i in range(len(means) - 1))