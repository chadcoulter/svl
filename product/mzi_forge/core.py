"""MZI Forge product API.

A thin, documented wrapper around the verified mesh_synth harness.  The
SVL table mesh remains the implementation under test; this package adds
the product surface: target loading, synthesis/validation reports, a
verdict, and a deterministic result object.

The product is deliberately narrow: 4-mode real SO(4) meshes, the shipped
129-point MZI table (0..pi), and the SVL backend.  It is not a general
photonic CAD or complex-unitary simulator.
"""

from __future__ import annotations

import json
import sys
import tempfile
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np

PRODUCT_NAME = "mzi-forge"
VERSION = "0.2.0"
SCHEMA = "mzi-forge/report/2"

_REPO_ROOT = Path(__file__).resolve().parents[2]
_TOOLS = _REPO_ROOT / "tools"
if str(_TOOLS) not in sys.path:
    sys.path.insert(0, str(_TOOLS))

import mesh_synth as _harness  # noqa: E402


class ProductError(ValueError):
    """Invalid product input."""


def _matrix(target) -> np.ndarray:
    if isinstance(target, (str, Path)):
        return load_target(target)
    if isinstance(target, np.ndarray):
        arr = target.astype(float, copy=False)
    else:
        arr = np.array(target, dtype=float)
    if arr.shape != (4, 4):
        raise ProductError(f"target must be 4x4, got {arr.shape}")
    if not np.all(np.isfinite(arr)):
        raise ProductError("target contains non-finite values")
    return arr


def load_target(path: str | Path) -> np.ndarray:
    """Load a 4x4 target from plain CSV or JSON with a ``matrix`` key."""
    p = Path(path)
    if not p.exists():
        raise ProductError(f"target not found: {p}")
    text = p.read_text().strip()
    if p.suffix.lower() == ".json" or text.startswith("{"):
        obj = json.loads(text)
        if isinstance(obj, dict):
            if "matrix" not in obj:
                raise ProductError("JSON target must contain a 'matrix' key")
            arr = obj["matrix"]
        else:
            arr = obj
        return _matrix(arr)
    try:
        arr = np.loadtxt(p, delimiter=",", dtype=float)
    except Exception as exc:  # noqa: BLE001 - surface a product error
        raise ProductError(f"could not read CSV target {p}: {exc}") from exc
    return _matrix(arr)


def _json_matrix(a: np.ndarray) -> list[list[float]]:
    return [[float(x) for x in row] for row in np.asarray(a, dtype=float)]


def _parse_indices(indices, max_index: int = 128) -> list[int]:
    if isinstance(indices, str):
        parts = [p for p in indices.replace(" ", "").split(",") if p]
        try:
            idx = [int(p) for p in parts]
        except ValueError as exc:
            raise ProductError("indices must be six comma-separated integers") from exc
    elif isinstance(indices, (list, tuple, np.ndarray)):
        idx = [int(x) for x in indices]
    else:
        raise ProductError("indices must be six integers or a comma-separated string")
    if len(idx) != 6:
        raise ProductError(f"expected six table indices, got {len(idx)}")
    if any(x < 0 or x > max_index for x in idx):
        raise ProductError(f"table indices must be in 0..{max_index}")
    return idx


@dataclass
class Report:
    schema: str = SCHEMA
    product: str = PRODUCT_NAME
    version: str = VERSION
    table: str = "129"
    ok: bool = False
    verdict: str = "ERROR"
    reason: str | None = None
    target: list[list[float]] = field(default_factory=list)
    indices: list[int] | None = None
    real_err: float | None = None
    real_angles: list[float] | None = None
    pi_real_err: float | None = None
    table_ok: bool | None = None
    table_angles: list[float] | None = None
    table_err: float | None = None
    svl_model_maxdiff: float | None = None
    svl_target_err: float | None = None
    unitarity_maxdiff: float | None = None
    seed: int = 0
    starts: int = 8
    runtime_s: float = 0.0
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def _invalid(reason: str, target, **kwargs) -> Report:
    try:
        arr = target if isinstance(target, np.ndarray) else _matrix(target)
    except ProductError:
        arr = np.zeros((4, 4))
    return Report(
        ok=False,
        verdict="INVALID_TARGET",
        reason=reason,
        target=_json_matrix(arr),
        **kwargs,
    )


def synthesize(target, seed: int = 0, starts: int = 8, tol: float = 0.02,
               table: str = "129") -> Report:
    """Synthesize a real 4-mode mesh, run the SVL table mesh, and report.

    ``table="129"`` is the shipped 0..pi table; ``table="2pi"`` is the
    measured 257-point 0..2*pi extension.  ``ok`` means the real synthesis
    and the SVL/integer model agree.  ``verdict`` says whether the selected
    table can represent the target: TABLE_VALID, TABLE_APPROXIMATE, or
    TABLE_OUT_OF_RANGE.  A target whose exact solution needs the
    negative-sine half is still a successful real synthesis; it is simply
    not representable by the shipped 0..pi table, but the 0..2*pi table
    can represent it.
    """
    if table not in ("129", "2pi"):
        return _invalid(f"unknown table profile: {table}", target, table=table)
    t0 = time.perf_counter()
    try:
        arr = _matrix(target)
    except ProductError as exc:
        return _invalid(str(exc), target, table=table)
    reason = _harness._check_so4(arr)
    if reason is not None:
        return _invalid(reason, arr, table=table)

    result = _harness.run_case(arr, seed=seed, starts=starts, table=table)
    runtime = time.perf_counter() - t0
    if not result.get("ok"):
        return _invalid(result.get("reason", "harness rejected target"), arr,
                        table=table)

    real_err = float(result["real_err"])
    model_diff = float(result["svl_model_maxdiff"])
    if real_err >= 1e-10 or model_diff >= 1e-12:
        return Report(
            ok=False,
            verdict="SYNTHESIS_MISMATCH",
            reason=(
                f"real_err={real_err:.3e}, svl_model_maxdiff={model_diff:.3e}; "
                "the real mesh and the SVL table mesh disagree"
            ),
            table=table,
            target=_json_matrix(arr),
            indices=[int(x) for x in result["table_idx"]],
            real_err=real_err,
            real_angles=[float(x) for x in result["real_angles"]],
            pi_real_err=float(result["pi_real_err"]),
            table_ok=bool(result["table_ok"]),
            table_angles=[float(x) for x in result["table_angles"]],
            table_err=float(result["table_err"]),
            svl_model_maxdiff=model_diff,
            unitarity_maxdiff=float(result["unitarity_maxdiff"]),
            seed=seed,
            starts=starts,
            runtime_s=runtime,
            notes=["The product's synthesis/validation invariant failed."],
        )

    table_ok = bool(result["table_ok"])
    if table_ok and float(result["table_err"]) < tol:
        verdict = "TABLE_VALID"
    elif table_ok:
        verdict = "TABLE_APPROXIMATE"
    else:
        verdict = "TABLE_OUT_OF_RANGE"

    notes: list[str] = []
    if table == "2pi":
        notes.append(
            "The 0..2pi table includes the negative-sine half; "
            f"the best 0..pi-only solution has error "
            f"{float(result['pi_real_err']):.4f}."
        )
        if verdict == "TABLE_VALID":
            notes.append(
                "The 0..2pi table represents the target within the product tolerance."
            )
        else:
            notes.append(
                f"The 0..2pi table approximation error "
                f"{float(result['table_err']):.4f} exceeds the product "
                f"tolerance {tol:.4f}."
            )
    elif verdict == "TABLE_OUT_OF_RANGE":
        notes.append(
            "The exact real mesh is valid, but the fixed 129-point table "
            "covers 0..pi and cannot represent the negative-sine half; "
            "table_err is the best local table approximation."
        )
    elif verdict == "TABLE_APPROXIMATE":
        notes.append(
            f"The target has an exact in-range solution, but the table "
            f"approximation error {float(result['table_err']):.4f} exceeds "
            f"the product tolerance {tol:.4f}."
        )
    else:
        notes.append(
            "The target has an exact in-range solution and the table "
            "approximation is within the product tolerance."
        )

    return Report(
        ok=True,
        verdict=verdict,
        table=table,
        target=_json_matrix(arr),
        indices=[int(x) for x in result["table_idx"]],
        real_err=real_err,
        real_angles=[float(x) for x in result["real_angles"]],
        pi_real_err=float(result["pi_real_err"]),
        table_ok=table_ok,
        table_angles=[float(x) for x in result["table_angles"]],
        table_err=float(result["table_err"]),
        svl_model_maxdiff=model_diff,
        svl_target_err=float(result["svl_target_err"]),
        unitarity_maxdiff=float(result["unitarity_maxdiff"]),
        seed=seed,
        starts=starts,
        runtime_s=runtime,
        notes=notes,
    )


def validate(target, indices, tol: float = 0.02, table: str = "129") -> Report:
    """Validate a supplied six-index mesh against a target.

    This does not synthesize.  It runs the selected SVL table mesh with the
    supplied indices and checks both the independent integer model and the
    target.  A mesh that is a valid mesh but not the target returns
    TARGET_MISMATCH / ok=False.
    """
    if table not in ("129", "2pi"):
        return _invalid(f"unknown table profile: {table}", target, table=table)
    t0 = time.perf_counter()
    try:
        arr = _matrix(target)
        idx = _parse_indices(
            indices, max_index=256 if table == "2pi" else 128
        )
    except ProductError as exc:
        return _invalid(str(exc), target, table=table)
    reason = _harness._check_so4(arr)
    if reason is not None:
        return _invalid(reason, arr, table=table)

    if table == "129":
        cos_tab, sin_tab = _harness.load_tables()
        template = _harness.EXAMPLE
    else:
        cos_tab, sin_tab = _harness.load_tables_2pi()
        template = _harness.EXAMPLE_2PI
    with tempfile.TemporaryDirectory(prefix=".mzi_forge_", dir=str(_REPO_ROOT)) as td:
        svl_path = Path(td) / "mesh.svl"
        _harness.generate_svl(idx, cos_tab, sin_tab, svl_path, template=template)
        svl_u, _ = _harness.run_svl(svl_path)
    intended = _harness.mesh_int(idx, cos_tab, sin_tab) / _harness.M10000
    runtime = time.perf_counter() - t0

    model_diff = float(np.max(np.abs(intended - svl_u)))
    target_err = float(np.max(np.abs(svl_u - arr)))
    unitarity = float(np.max(np.abs(intended.T @ intended - np.eye(4))))

    if model_diff >= 1e-12:
        verdict = "MODEL_MISMATCH"
        ok = False
        reason = (
            f"SVL output differs from the independent integer model by "
            f"{model_diff:.3e}"
        )
    elif target_err <= tol:
        verdict = "VALID"
        ok = True
        reason = None
    else:
        verdict = "TARGET_MISMATCH"
        ok = False
        reason = (
            f"SVL mesh differs from the target by {target_err:.4f} "
            f"(tolerance {tol:.4f})"
        )

    notes = []
    if verdict == "VALID":
        notes.append("The supplied mesh matches the target within the product tolerance.")
    elif verdict == "TARGET_MISMATCH":
        notes.append("The supplied mesh is a valid mesh but is not the requested target.")
    else:
        notes.append("The SVL/integer model check failed; do not use this mesh.")

    return Report(
        ok=ok,
        verdict=verdict,
        table=table,
        reason=reason,
        target=_json_matrix(arr),
        indices=[int(x) for x in idx],
        table_err=target_err,
        svl_model_maxdiff=model_diff,
        svl_target_err=target_err,
        unitarity_maxdiff=unitarity,
        seed=0,
        starts=0,
        runtime_s=runtime,
        notes=notes,
    )


def report_to_markdown(report: Report) -> str:
    lines = [
        "# MZI Forge report",
        "",
        f"- Product: `{report.product}` {report.version}",
        f"- Schema: `{report.schema}`",
        f"- Verdict: **{report.verdict}**",
        f"- Table: `{report.table}`",
        f"- OK: {report.ok}",
        f"- Runtime: {report.runtime_s:.3f} s",
    ]
    if report.reason:
        lines += ["", f"Reason: {report.reason}"]
    lines += ["", "## Metrics", "", "| Field | Value |", "|---|---|"]
    rows = {
        "real_err": report.real_err,
        "pi_real_err": report.pi_real_err,
        "table_ok": report.table_ok,
        "table_err": report.table_err,
        "svl_model_maxdiff": report.svl_model_maxdiff,
        "svl_target_err": report.svl_target_err,
        "unitarity_maxdiff": report.unitarity_maxdiff,
    }
    for key, value in rows.items():
        if value is None:
            continue
        if isinstance(value, float):
            lines.append(f"| {key} | {value:.6g} |")
        else:
            lines.append(f"| {key} | {value} |")
    if report.indices is not None:
        lines += ["", f"Table indices: `{','.join(str(x) for x in report.indices)}`"]
    if report.real_angles is not None:
        lines.append(
            "Real angles: `" + ", ".join(f"{x:.6f}" for x in report.real_angles) + "`"
        )
    if report.table_angles is not None:
        lines.append(
            "Table angles: `" + ", ".join(f"{x:.6f}" for x in report.table_angles) + "`"
        )
    if report.notes:
        lines += ["", "## Notes", ""]
        lines += [f"- {note}" for note in report.notes]
    lines += [
        "",
        "## Scope",
        "",
        "4-mode real SO(4) MZI meshes, the selected 129-point (0..pi) or "
        "257-point (0..2pi) table profile, and the SVL backend. This is "
        "not a general photonic CAD or complex-unitary simulator.",
        "",
    ]
    return "\n".join(lines)


def write_report(report: Report, out: str | Path, fmt: str = "json") -> Path:
    p = Path(out)
    p.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "json":
        p.write_text(json.dumps(report.to_dict(), indent=2) + "\n")
    elif fmt == "md":
        p.write_text(report_to_markdown(report))
    else:
        raise ProductError(f"unknown report format: {fmt}")
    return p


def summary_line(report: Report) -> str:
    if not report.ok:
        reason = f": {report.reason}" if report.reason else ""
        return (f"{PRODUCT_NAME.upper()} {VERSION} [{report.table}]: "
                f"{report.verdict} ok=False{reason}")
    real = f"{report.real_err:.2e}" if report.real_err is not None else "n/a"
    table = f"{report.table_err:.4f}" if report.table_err is not None else "n/a"
    model = (
        f"{report.svl_model_maxdiff:.1e}"
        if report.svl_model_maxdiff is not None
        else "n/a"
    )
    unit = (
        f"{report.unitarity_maxdiff:.2e}"
        if report.unitarity_maxdiff is not None
        else "n/a"
    )
    return (
        f"{PRODUCT_NAME.upper()} {VERSION} [{report.table}]: {report.verdict} "
        f"ok=True real_err={real} table_ok={report.table_ok} "
        f"table_err={table} svl_model={model} unitarity={unit}"
    )