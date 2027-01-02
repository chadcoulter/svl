"""Synthetic benchmark evidence demo for BenchReceipt.

The demo runs the same Python expression at two workload sizes (200k and
2M iterations), records each as a BenchReceipt report, compares the medians,
and verifies the comparison and both source reports. It does not tune or
optimize the workload; it demonstrates the evidence flow.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

from .constants import LIMITS, PRODUCT_NAME, VERSION
from .core import (
    BenchmarkSpec,
    compare_reports,
    comparison_to_markdown,
    report_to_markdown,
    run_benchmark,
    verify_comparison,
    verify_report,
    write_report,
)

_FIXED_CREATED = "2026-12-08T00:00:00Z"
_EXPR = "import os; print(sum(range(int(os.environ.get('N', '200000')))))"


def _write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def _spec(run_id: str, workload: str, n: int, target_ms: float | None) -> BenchmarkSpec:
    return BenchmarkSpec(
        command=[sys.executable, "-c", _EXPR],
        runs=5,
        warmup_runs=1,
        target_ms=target_ms,
        env={"N": str(n)},
        run_id=run_id,
        note=f"Synthetic {workload} workload; N={n}.",
        created_utc=_FIXED_CREATED,
    )


def run_demo(out: str | os.PathLike[str], *, fmt: str = "both") -> int:
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)

    baseline_spec = _spec("demo-baseline-001", "small", 200_000, 50.0)
    candidate_spec = _spec("demo-candidate-002", "large", 2_000_000, 200.0)

    baseline = run_benchmark(baseline_spec)
    candidate = run_benchmark(candidate_spec)
    comparison = compare_reports(
        baseline,
        candidate,
        tolerance_rel=0.25,
        baseline_report=str(out / "baseline.json"),
        candidate_report=str(out / "candidate.json"),
    )

    baseline_ok = verify_report(baseline)["ok"]
    candidate_ok = verify_report(candidate)["ok"]
    comparison_ok = verify_comparison(comparison)["ok"]
    summary_ok = baseline_ok and candidate_ok and comparison_ok

    if fmt in ("json", "both"):
        write_report(out / "baseline.json", baseline)
        write_report(out / "candidate.json", candidate)
        write_report(out / "comparison.json", comparison)

    summary = {
        "schema": "benchreceipt/demo/1",
        "product": PRODUCT_NAME,
        "version": VERSION,
        "demo": "workload-size comparison with verified reports",
        "ok": summary_ok,
        "baseline": {
            "run_id": baseline["run_id"],
            "median_s": baseline["median_s"],
            "verdict": baseline["verdict"],
            "manifest_sha256": baseline["manifest_sha256"],
        },
        "candidate": {
            "run_id": candidate["run_id"],
            "median_s": candidate["median_s"],
            "verdict": candidate["verdict"],
            "manifest_sha256": candidate["manifest_sha256"],
        },
        "comparison": {
            "verdict": comparison["verdict"],
            "ratio_candidate_over_baseline": comparison["ratio_candidate_over_baseline"],
            "manifest_sha256": comparison["manifest_sha256"],
        },
        "verification": {
            "baseline_ok": baseline_ok,
            "candidate_ok": candidate_ok,
            "comparison_ok": comparison_ok,
        },
        "scope": (
            "Synthetic BenchReceipt demo. The demo runs two workload sizes of the "
            "same expression, records evidence, and verifies the comparison. It "
            "does not tune or optimize the workload."
        ),
        "limitations": list(LIMITS),
    }
    _write_json(out / "demo_report.json", summary)

    if fmt in ("md", "both"):
        lines = [
            "# BenchReceipt demo",
            "",
            f"- Result: **{'PASS' if summary_ok else 'FAIL'}**",
            "",
            "| Report | Run | Median (s) | Verdict |",
            "|---|---|---:|---|",
            f"| Baseline | `{baseline['run_id']}` | {baseline['median_s']} | {baseline['verdict']} |",
            f"| Candidate | `{candidate['run_id']}` | {candidate['median_s']} | {candidate['verdict']} |",
            "",
            f"Comparison: **{comparison['verdict']}** "
            f"(ratio {comparison['ratio_candidate_over_baseline']}, "
            f"tolerance {comparison['tolerance_rel']}).",
            "",
            "Both source reports and the comparison verify; the default demo "
            "reports contain no environment secrets beyond the synthetic N value.",
            "",
        ]
        (out / "demo_report.md").write_text("\n".join(lines), encoding="utf-8")
        (out / "baseline.md").write_text(report_to_markdown(baseline), encoding="utf-8")
        (out / "candidate.md").write_text(report_to_markdown(candidate), encoding="utf-8")
        (out / "comparison.md").write_text(comparison_to_markdown(comparison), encoding="utf-8")

    return 0 if summary_ok else 1