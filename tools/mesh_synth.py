#!/usr/bin/env python3
"""Synthesize and validate 4-mode photonic MZI meshes against the SVL model.

The shipped example, examples/photonic_qminsky_mzi.svl, hardcodes one
six-MZI mesh and prints its transfer matrix.  This harness closes the
missing front end: for a target 4x4 SO(4) matrix it synthesizes the six
MZI angles, emits an SVL module that runs the table mesh, and checks the
SVL result against both an independent integer model of the table and the
target.

The table is a 129-point fixed-point sample of cos(pi*t/128) and
sin(pi*t/128), so the hardware table covers MZI angles 0..pi.  The real
synthesis uses the exact mesh and may need 0..2*pi; the harness reports
whether the exact solution is in the table's angle range and measures
the best table approximation.  That distinction is the point: the exact
real mesh and the fixed table are different design spaces.

Usage:
    python3 tools/mesh_synth.py --cases 20 --seed 7
    python3 tools/mesh_synth.py --cases 4 --seed 7 --out /tmp/mesh.json

The test suite is tests/test_mesh_synth.py.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
from scipy.optimize import least_squares

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "photonic_qminsky_mzi.svl"
EXAMPLE_2PI = ROOT / "examples" / "photonic_qminsky_mzi_2pi.svl"
RUN_EXAMPLE = ROOT / "examples" / "run_example.py"

M10000 = 10000
# The shipped six-MZI ladder: (mode i, mode j, table index).
MESH_PAIRS = [(0, 1), (2, 3), (1, 2), (0, 1), (2, 3), (1, 2)]
TWO_PI = 2.0 * np.pi
PI = np.pi


# ---------------------------------------------------------------------------
# Tables and the two mesh models
# ---------------------------------------------------------------------------

def _table_literal(name: str, path: Path = EXAMPLE) -> str:
    text = path.read_text()
    m = re.search(rf"let {name}: int = \[(.*?)\]", text, re.S)
    if not m:
        raise RuntimeError(f"{name} table not found in {path}")
    return m.group(1).strip()


def load_tables():
    """Return (cos_tab, sin_tab) as int64 Q10000 arrays for the 0..pi table."""
    cos_tab = np.array(
        [int(x) for x in _table_literal("cos_tab").split(",")], dtype=np.int64
    )
    sin_tab = np.array(
        [int(x) for x in _table_literal("sin_tab").split(",")], dtype=np.int64
    )
    if len(cos_tab) != 129 or len(sin_tab) != 129:
        raise RuntimeError("expected 129-point MZI tables")
    return cos_tab, sin_tab


def load_tables_2pi():
    """Return (cos_tab, sin_tab) as int64 Q10000 arrays for 0..2*pi."""
    cos_tab = np.array(
        [int(x) for x in _table_literal("cos_tab", EXAMPLE_2PI).split(",")],
        dtype=np.int64,
    )
    sin_tab = np.array(
        [int(x) for x in _table_literal("sin_tab", EXAMPLE_2PI).split(",")],
        dtype=np.int64,
    )
    if len(cos_tab) != 257 or len(sin_tab) != 257:
        raise RuntimeError("expected 257-point MZI tables")
    return cos_tab, sin_tab


def _sdiv(a: int, b: int) -> int:
    """SVL/truncating integer division (not Python floor division)."""
    q = abs(a) // abs(b)
    return -q if (a < 0) != (b < 0) else q


def mesh_real(angles) -> np.ndarray:
    """Exact six-MZI mesh, columns = output state for each input basis."""
    angles = np.asarray(angles, dtype=np.float64)
    u = np.eye(4, dtype=np.float64)
    for (i, j), angle in zip(MESH_PAIRS, angles):
        c, s = np.cos(angle), np.sin(angle)
        r = np.eye(4, dtype=np.float64)
        r[i, i] = c
        r[i, j] = -s
        r[j, i] = s
        r[j, j] = c
        u = r @ u
    return u


def mesh_int(indices, cos_tab: np.ndarray, sin_tab: np.ndarray) -> np.ndarray:
    """Exact integer SVL table mesh, using the SVL's truncating divisions.

    The returned matrix has rows = output mode, columns = input mode, the
    same convention as mesh_real.  The SVL prints m{output}{input}, so the
    harness transposes the transcript when it builds the matrix.
    """
    cols = []
    for b in range(4):
        amps = [0, 0, 0, 0]
        amps[b] = M10000
        for (i, j), t in zip(MESH_PAIRS, indices):
            c = int(cos_tab[t])
            s = int(sin_tab[t])
            a, bb = amps[i], amps[j]
            amps[i] = _sdiv(c * a - s * bb, M10000)
            amps[j] = _sdiv(s * a + c * bb, M10000)
        cols.append(amps)
    return np.array(cols, dtype=np.int64).T


# ---------------------------------------------------------------------------
# Random SO(4) targets and exact real synthesis
# ---------------------------------------------------------------------------

def random_so4(rng: np.random.Generator) -> np.ndarray:
    """A random 4x4 special orthogonal matrix, det +1."""
    a = rng.normal(size=(4, 4))
    q, r = np.linalg.qr(a)
    q = q @ np.diag(np.sign(np.diag(r)))
    if np.linalg.det(q) < 0:
        q[:, 0] *= -1.0
    return q


def _check_so4(target: np.ndarray, tol: float = 1e-10) -> str | None:
    target = np.asarray(target, dtype=np.float64)
    if target.shape != (4, 4):
        return "target is not 4x4"
    err = np.max(np.abs(target.T @ target - np.eye(4)))
    if err > tol:
        return f"target is not orthogonal (gram error {err:.3e})"
    det = float(np.linalg.det(target))
    if abs(det - 1.0) > tol:
        return f"target determinant is {det:.6f}, not +1"
    return None


def synthesize_real(target: np.ndarray, starts: int = 8,
                    seed: int = 0,
                    lower: float = 0.0,
                    upper: float = TWO_PI) -> tuple[float, np.ndarray]:
    """Find six real angles in [lower, upper] whose mesh equals target."""
    target = np.asarray(target, dtype=np.float64)
    rng = np.random.default_rng(seed)
    best_err = np.inf
    best_angles = np.zeros(6, dtype=np.float64)
    for k in range(max(1, starts)):
        x0 = rng.uniform(lower, upper, size=6)
        result = least_squares(
            lambda x: (mesh_real(x) - target).ravel(),
            x0,
            bounds=(lower, upper),
            method="trf",
            xtol=1e-14,
            ftol=1e-14,
            gtol=1e-14,
            max_nfev=1000,
        )
        err = float(np.max(np.abs(mesh_real(result.x) - target)))
        if err < best_err:
            best_err = err
            best_angles = result.x.copy()
        if best_err < 1e-12:
            break
    return best_err, best_angles


def _table_error(indices, target: np.ndarray,
                 cos_tab: np.ndarray, sin_tab: np.ndarray) -> float:
    return float(np.max(np.abs(mesh_int(indices, cos_tab, sin_tab) / M10000
                             - target)))


def local_table_search(idx0, target: np.ndarray, cos_tab: np.ndarray,
                       sin_tab: np.ndarray, passes: int = 12,
                       max_index: int = 128):
    """Coordinate-descent over the table indices.

    The table mesh is discrete; the real synthesis gives a good starting
    point, and the search tries +-1 table step per MZI.  ``max_index`` is
    128 for the shipped 0..pi table and 256 for the 0..2*pi extension.
    """
    idx = [min(max_index, max(0, int(t))) for t in idx0]
    best = _table_error(idx, target, cos_tab, sin_tab)
    for _ in range(passes):
        improved = False
        for k in range(6):
            for delta in (-1, 1):
                j = idx[k] + delta
                if j < 0 or j > max_index:
                    continue
                old = idx[k]
                idx[k] = j
                err = _table_error(idx, target, cos_tab, sin_tab)
                if err < best - 1e-15:
                    best = err
                    improved = True
                    break
                idx[k] = old
            if improved:
                break
        if not improved:
            break
    return idx, best


# ---------------------------------------------------------------------------
# SVL generation and execution
# ---------------------------------------------------------------------------

def _svl_main(indices, cos_tab: np.ndarray, sin_tab: np.ndarray) -> str:
    cos_literal = ", ".join(str(int(x)) for x in cos_tab)
    sin_literal = ", ".join(str(int(x)) for x in sin_tab)
    main = "  func main() type int {\n"
    main += f"    let cos_tab: int = [{cos_literal}]\n"
    main += f"    let sin_tab: int = [{sin_literal}]\n"
    main += "    let amps: int = zeros(4)\n"
    main += "    let failed: int = 0\n"
    for b in range(4):
        main += f"    // basis {b}\n"
        main += "    amps[0] = 0 amps[1] = 0 amps[2] = 0 amps[3] = 0\n"
        main += f"    amps[{b}] = 10000\n"
        main += (
            "    mesh4(amps, cos_tab, sin_tab, "
            + ", ".join(str(int(t)) for t in indices)
            + ")\n"
        )
        for a in range(4):
            main += f'    emit("m{b}{a}", amps[{a}])\n'
        main += "    let p: int = psum(amps)\n"
        main += "    if p < 9990 || p > 10010 then { failed = 1 } else { }\n"
    main += (
        '    if failed == 0 then { print("RESULT OK\\n") } '
        'else { print("RESULT FAIL\\n") }\n'
        "    return failed\n"
        "  }\n"
        "}\n"
    )
    return main


def generate_svl(indices, cos_tab: np.ndarray, sin_tab: np.ndarray,
                 path: Path, template: Path = EXAMPLE) -> None:
    text = template.read_text()
    idx = text.index("  func main()")
    prefix = text[:idx]
    path.write_text(prefix + _svl_main(indices, cos_tab, sin_tab))


def run_svl(path: Path, timeout: float = 30.0) -> tuple[np.ndarray, dict]:
    proc = subprocess.run(
        [sys.executable, str(RUN_EXAMPLE), str(path)],
        cwd=ROOT, capture_output=True, text=True, timeout=timeout,
    )
    if proc.returncode != 0 or "RESULT OK" not in proc.stdout:
        raise RuntimeError(
            f"SVL run failed (rc={proc.returncode}):\n{proc.stdout[-2000:]}\n"
            f"{proc.stderr[-2000:]}"
        )
    vals = {}
    for line in proc.stdout.splitlines():
        m = re.fullmatch(r"(m\d\d)=(-?\d+)", line.strip())
        if m:
            vals[m.group(1)] = int(m.group(2))
    if len(vals) != 16:
        raise RuntimeError(f"expected 16 mNN values, got {len(vals)}: {proc.stdout[-1000:]}")
    # m{b}{a} is output a for input b; build rows = output, cols = input.
    matrix = np.array(
        [[vals[f"m{b}{a}"] for a in range(4)] for b in range(4)],
        dtype=np.float64,
    ).T / M10000
    return matrix, {"returncode": proc.returncode, "stdout": proc.stdout[-1000:]}


# ---------------------------------------------------------------------------
# One case
# ---------------------------------------------------------------------------

def run_case(target: np.ndarray, seed: int = 0, starts: int = 8,
             workdir: Path | None = None, table: str = "129") -> dict:
    """Synthesize target, run the SVL table mesh, and compare both models.

    ``table="129"`` uses the shipped 0..pi table; ``table="2pi"`` uses the
    257-point 0..2*pi extension measured in examples.  Both paths still
    return the real-mesh error, the 0..pi solve error, the table error, the
    SVL/integer model difference, and the unitarity deviation.
    """
    target = np.asarray(target, dtype=np.float64)
    reason = _check_so4(target)
    if reason is not None:
        return {"ok": False, "reason": reason}
    if table not in ("129", "2pi"):
        return {"ok": False, "reason": f"unknown table profile: {table}"}

    if table == "129":
        cos_tab, sin_tab = load_tables()
        template = EXAMPLE
        max_index = 128
        real_err, angles = synthesize_real(target, starts=starts, seed=seed)
        # The table only covers 0..pi.  If the target also has an exact
        # solution there, use it for the table approximation; otherwise the
        # exact real solution is the 0..2pi one and the table is being asked
        # to represent a negative-sine half it does not contain.
        pi_err, angles_pi = synthesize_real(
            target, starts=starts, seed=seed + 1, lower=0.0, upper=PI
        )
        if pi_err < 1e-10:
            table_angles = angles_pi
            table_ok = True
        else:
            table_angles = angles
            table_ok = False
        idx0 = [min(128, max(0, int(round(a * 128.0 / PI)))) for a in table_angles]
    else:
        cos_tab, sin_tab = load_tables_2pi()
        template = EXAMPLE_2PI
        max_index = 256
        real_err, angles = synthesize_real(target, starts=starts, seed=seed)
        pi_err, _angles_pi = synthesize_real(
            target, starts=starts, seed=seed + 1, lower=0.0, upper=PI
        )
        table_angles = angles
        table_ok = True
        idx0 = [min(256, max(0, int(round(a * 128.0 / PI)))) for a in table_angles]

    table_idx, table_err = local_table_search(
        idx0, target, cos_tab, sin_tab, max_index=max_index
    )
    u_int = mesh_int(table_idx, cos_tab, sin_tab) / M10000
    unitarity = float(np.max(np.abs(u_int.T @ u_int - np.eye(4))))

    own_tmp = workdir is None
    if own_tmp:
        workdir = Path(tempfile.mkdtemp(prefix=".mesh_synth_", dir=ROOT))
    try:
        svl_path = workdir / "mesh.svl"
        generate_svl(table_idx, cos_tab, sin_tab, svl_path, template=template)
        svl_u, _ = run_svl(svl_path)
    finally:
        if own_tmp:
            import shutil
            shutil.rmtree(workdir, ignore_errors=True)

    model_diff = float(np.max(np.abs(u_int - svl_u)))
    svl_target_err = float(np.max(np.abs(svl_u - target)))
    return {
        "ok": True,
        "table": table,
        "real_err": real_err,
        "real_angles": [float(x) for x in angles],
        "pi_real_err": pi_err,
        "table_angles": [float(x) for x in table_angles],
        "table_ok": table_ok,
        "table_idx": [int(x) for x in table_idx],
        "table_err": table_err,
        "svl_target_err": svl_target_err,
        "svl_model_maxdiff": model_diff,
        "unitarity_maxdiff": unitarity,
        "svl_u": svl_u,
    }


def run_cases(cases: int = 20, seed: int = 7, starts: int = 8,
              in_range_frac: float = 0.5, verbose: bool = False,
              table: str = "129") -> dict:
    rng = np.random.default_rng(seed)
    n_in = int(round(cases * in_range_frac))
    results = []
    started = time.perf_counter()
    for i in range(cases):
        if i < n_in:
            # Drawn from the table's own 0..pi angle range, so the table
            # has a chance to represent the exact solution.
            target = mesh_real(rng.uniform(0.0, PI, size=6))
            target_in_range = True
        else:
            target = random_so4(rng)
            target_in_range = False
        result = run_case(target, seed=seed * 1000 + i, starts=starts,
                          table=table)
        result["case"] = i
        result["target_in_range"] = target_in_range
        # Keep the array out of the JSON summary; run_case callers can use it.
        results.append({k: v for k, v in result.items() if k != "svl_u"})
        if verbose or not result.get("ok"):
            print(
                f"case {i:2d} ok={result.get('ok')} "
                f"in_range={result.get('target_in_range')} "
                f"real_err={result.get('real_err', float('nan')):.2e} "
                f"table_ok={result.get('table_ok')} "
                f"table_err={result.get('table_err', float('nan')):.4f} "
                f"svl_model={result.get('svl_model_maxdiff', float('nan')):.1e}",
                flush=True,
            )
    total = time.perf_counter() - started
    ok_results = [r for r in results if r.get("ok")]
    summary = {
        "cases": cases,
        "table": table,
        "generated_in_range": n_in,
        "ok_cases": len(ok_results),
        "real_synthesis_ok": sum(1 for r in ok_results if r["real_err"] < 1e-10),
        "svl_model_match": sum(1 for r in ok_results if r["svl_model_maxdiff"] < 1e-12),
        "table_in_range": sum(1 for r in ok_results if r["target_in_range"]),
        "pi_solution_in_range": sum(
            1 for r in ok_results if r.get("pi_real_err", float("inf")) < 1e-10
        ),
        "table_solution_in_range": sum(1 for r in ok_results if r["table_ok"]),
        "max_real_err": max((r["real_err"] for r in ok_results), default=float("nan")),
        "max_svl_model_diff": max((r["svl_model_maxdiff"] for r in ok_results), default=float("nan")),
        "max_table_err_generated_in_range": max(
            (r["table_err"] for r in ok_results if r["target_in_range"]),
            default=float("nan"),
        ),
        "max_table_err_table_in_range": max(
            (r["table_err"] for r in ok_results if r["table_ok"]),
            default=float("nan"),
        ),
        "max_table_err_all": max((r["table_err"] for r in ok_results), default=float("nan")),
        "max_unitarity": max((r["unitarity_maxdiff"] for r in ok_results), default=float("nan")),
        "total_time_s": total,
        "per_case_s": total / max(1, cases),
        "seed": seed,
        "starts": starts,
        "in_range_frac": in_range_frac,
        "cases_detail": results,
    }
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--cases", type=int, default=20)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--starts", type=int, default=8)
    ap.add_argument("--in-range-frac", type=float, default=0.5)
    ap.add_argument("--table", choices=("129", "2pi"), default="129",
                    help="shipped 0..pi table or the measured 0..2pi extension")
    ap.add_argument("--out", type=Path, default=ROOT / "reports" / "mesh_synth.summary.json")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args(argv)
    summary = run_cases(args.cases, seed=args.seed, starts=args.starts,
                        in_range_frac=args.in_range_frac,
                        verbose=args.verbose, table=args.table)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(summary, indent=2) + "\n")
    print(
        f"MESH_SYNTH table={args.table} cases={summary['cases']} ok={summary['ok_cases']} "
        f"real_ok={summary['real_synthesis_ok']} "
        f"svl_model={summary['svl_model_match']} "
        f"generated_in_range={summary['table_in_range']} "
        f"pi_solution_in_range={summary['pi_solution_in_range']} "
        f"solution_in_range={summary['table_solution_in_range']} "
        f"max_real={summary['max_real_err']:.2e} "
        f"max_svl_model={summary['max_svl_model_diff']:.1e} "
        f"max_table_generated_in_range={summary['max_table_err_generated_in_range']:.4f} "
        f"max_table_solution_in_range={summary['max_table_err_table_in_range']:.4f} "
        f"max_table_all={summary['max_table_err_all']:.4f} "
        f"time={summary['total_time_s']:.2f}s"
    )
    ok = (
        summary["ok_cases"] == summary["cases"]
        and summary["real_synthesis_ok"] == summary["cases"]
        and summary["svl_model_match"] == summary["cases"]
    )
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())