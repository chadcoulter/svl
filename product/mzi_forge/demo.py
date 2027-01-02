"""Run the shipped example target and write JSON/Markdown reports."""

from __future__ import annotations

import sys
from pathlib import Path

from .core import summary_line, synthesize, write_report


def _package_example() -> Path:
    return Path(__file__).resolve().parents[1] / "examples" / "target_example.csv"


def _repo_example() -> Path:
    return Path(__file__).resolve().parents[2] / "product" / "examples" / "target_example.csv"


def default_example() -> Path:
    for candidate in (_package_example(), _repo_example()):
        if candidate.exists():
            return candidate
    raise FileNotFoundError("target_example.csv not found")


def default_output_dir() -> Path:
    for candidate in (
        Path(__file__).resolve().parents[2] / "product" / "examples",
        _package_example().parent,
    ):
        if candidate.exists():
            return candidate
    return _package_example().parent


def run_demo(out_dir: str | Path | None = None, fmt: str = "md",
             target: str | Path | None = None,
             table: str = "129") -> int:
    example = Path(target) if target is not None else default_example()
    if not example.exists():
        print(f"ERROR: example target not found: {example}", file=sys.stderr)
        return 1
    report = synthesize(example, seed=0, starts=8, table=table)
    out = Path(out_dir) if out_dir else default_output_dir()
    out.mkdir(parents=True, exist_ok=True)
    stem = "example" if example.resolve() == default_example().resolve() else example.stem
    json_path = out / f"report_{stem}.json"
    md_path = out / f"report_{stem}.md"
    write_report(report, json_path, "json")
    if fmt == "md":
        write_report(report, md_path, "md")

    print(summary_line(report))
    print(f"example: {example}")
    print(f"report:  {json_path}")
    if fmt == "md":
        print(f"report:  {md_path}")
    return 0 if report.ok else 1