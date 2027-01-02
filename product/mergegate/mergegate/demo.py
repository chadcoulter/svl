"""Run the MergeGate example matrix and write machine-readable reports.

The demo is also the product smoke test: it must allow the no-op rename, block
the canonical behavior change, and block the static type error. If the matrix
changes, the demo exits nonzero instead of pretending the product still works.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .core import VERSION, check_files, summary_line, write_report

# name, base, patched, expected verdict, expected decision, expected exit code
PAIRS: tuple[tuple[str, str, str, str, str, int], ...] = (
    ("noop", "base.svl", "noop_rename.svl", "emits", "allow", 0),
    (
        "behavior",
        "base.svl",
        "behavior_change.svl",
        "refuse_behavior_change",
        "block",
        1,
    ),
    ("type_error", "base.svl", "type_error.svl", "refuse_verification", "block", 1),
)


def _examples_dir() -> Path:
    package_examples = Path(__file__).resolve().parent / "examples"
    repo_examples = Path(__file__).resolve().parents[1] / "examples"
    for candidate in (package_examples, repo_examples):
        if (candidate / "base.svl").exists():
            return candidate
    return package_examples


def run_demo(
    out_dir: str | Path | None = None,
    fmt: str = "both",
    indent: int = 2,
) -> int:
    examples = _examples_dir()
    out = Path(out_dir) if out_dir is not None else examples
    out.mkdir(parents=True, exist_ok=True)

    if fmt not in ("json", "md", "both"):
        raise ValueError(f"unknown demo format: {fmt}")

    ok_all = True
    for name, base_name, patched_name, expected_verdict, expected_decision, expected_code in PAIRS:
        report, code = check_files(
            examples / base_name,
            examples / patched_name,
            fmt="json",
            indent=indent,
        )
        if fmt in ("json", "both"):
            write_report(report, out / f"report_{name}.json", "json", indent)
        if fmt in ("md", "both"):
            write_report(report, out / f"report_{name}.md", "md", indent)

        print(summary_line(report))
        print(f"  {name}: {base_name} -> {patched_name}")
        if (report["verdict"], report["decision"], code) != (
            expected_verdict,
            expected_decision,
            expected_code,
        ):
            ok_all = False
            print(
                "  UNEXPECTED: expected "
                f"{expected_verdict}/{expected_decision}/exit={expected_code}"
            )

    print(f"reports: {out}")
    return 0 if ok_all else 1
