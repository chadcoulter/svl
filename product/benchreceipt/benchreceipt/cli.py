"""Command-line interface for BenchReceipt."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Sequence

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION
from .core import (
    BenchmarkSpec,
    ProductError,
    compare_reports,
    comparison_to_markdown,
    read_comparison,
    read_report,
    report_to_markdown,
    run_benchmark,
    verification_to_markdown,
    verify_comparison,
    verify_report,
    write_report,
)


def _parse_env(items: list[str] | None) -> dict[str, str]:
    env: dict[str, str] = {}
    for item in items or []:
        if "=" not in item:
            raise ProductError(f"--env expects KEY=VALUE, got {item!r}")
        key, value = item.split("=", 1)
        if not key:
            raise ProductError("--env contains an empty key")
        env[key] = value
    return env


def _parse_map(items: list[str] | None, option: str) -> dict[str, str]:
    result: dict[str, str] = {}
    for item in items or []:
        if "=" not in item:
            raise ProductError(f"{option} expects LABEL=PATH, got {item!r}")
        label, path = item.split("=", 1)
        if not label or not path:
            raise ProductError(f"{option} expects LABEL=PATH, got {item!r}")
        result[label] = path
    return result


def _cmd_run(args: argparse.Namespace) -> int:
    command = args.command
    if command and command[0] == "--":
        command = command[1:]
    if not command:
        raise ProductError("no command given; use: benchreceipt run -- COMMAND ...")
    spec = BenchmarkSpec(
        command=list(command),
        runs=args.runs,
        warmup_runs=args.warmup_runs,
        timeout_s=args.timeout,
        target_ms=args.target_ms,
        cwd=args.cwd,
        env=_parse_env(args.env),
        input_files=_parse_map(args.input, "--input"),
        output_files=_parse_map(args.output, "--output"),
        run_id=args.run_id,
        note=args.note,
    )
    report = run_benchmark(spec)
    if args.output_json:
        write_report(args.output_json, report)
    if args.output_md:
        Path(args.output_md).parent.mkdir(parents=True, exist_ok=True)
        Path(args.output_md).write_text(report_to_markdown(report), encoding="utf-8")
    if args.format == "json":
        print(json.dumps(report, indent=2, sort_keys=True))
    elif args.format == "md":
        print(report_to_markdown(report))
    else:
        print(f"run_id: {report['run_id']}")
        print(f"verdict: {report['verdict']}")
        print(f"runs: {report['runs']}")
        print(f"median_s: {report['median_s']}")
        print(f"min_s: {report['min_s']}")
        print(f"max_s: {report['max_s']}")
        print(f"stdev_s: {report['stdev_s']}")
        print(f"exit_codes: {report['exit_codes']}")
        print(f"output_stable: {report['output_stable']}")
        print(f"manifest_sha256: {report['manifest_sha256']}")
        if args.output_json:
            print(f"report: {args.output_json}")
        if args.output_md:
            print(f"report_md: {args.output_md}")
    if any(code != 0 for code in report["exit_codes"]):
        return 1
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    try:
        report = read_report(args.report)
    except ProductError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    if report.get("schema") == "benchreceipt/comparison/1":
        result = verify_comparison(report, check_files=args.check_files)
        text = verification_to_markdown(result)
        payload: dict[str, Any] = dict(result)
        payload["report_type"] = "comparison"
    else:
        result = verify_report(report, check_files=args.check_files)
        text = verification_to_markdown(result)
        payload = dict(result)
        payload["report_type"] = "report"
    if args.format == "json":
        print(json.dumps(payload, indent=2, sort_keys=True))
    elif args.format == "md":
        print(text)
    else:
        if result["ok"]:
            print("OK")
        else:
            print("FAIL")
            for item in result["checks"]:
                if not item["ok"]:
                    print(f"- {item['name']}: {item['detail']}")
        print(f"checks: {sum(1 for item in result['checks'] if item['ok'])}/"
              f"{len(result['checks'])}")
    return 0 if result["ok"] else 1


def _cmd_compare(args: argparse.Namespace) -> int:
    try:
        baseline = read_report(args.baseline)
        candidate = read_report(args.candidate)
    except ProductError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    comparison = compare_reports(
        baseline,
        candidate,
        tolerance_rel=args.tolerance,
        check_files=args.check_files,
        baseline_report=args.baseline_report,
        candidate_report=args.candidate_report,
    )
    if args.output:
        write_report(args.output, comparison)
    if args.format == "json":
        print(json.dumps(comparison, indent=2, sort_keys=True))
    elif args.format == "md":
        print(comparison_to_markdown(comparison))
    else:
        print(f"baseline: {comparison['baseline_run_id']} "
              f"({comparison['baseline_median_s']} s)")
        print(f"candidate: {comparison['candidate_run_id']} "
              f"({comparison['candidate_median_s']} s)")
        print(f"ratio: {comparison['ratio_candidate_over_baseline']}")
        print(f"verdict: {comparison['verdict']}")
        print(f"manifest: {comparison['manifest_sha256']}")
        if args.output:
            print(f"comparison: {args.output}")
    return 0 if comparison.get("verdict") != "invalid_reports" else 1


def _cmd_gate(args: argparse.Namespace) -> int:
    try:
        baseline = read_report(args.baseline)
        candidate = read_report(args.candidate)
    except ProductError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    comparison = compare_reports(
        baseline,
        candidate,
        tolerance_rel=args.max_regression,
        check_files=args.check_files,
        baseline_report=args.baseline_report,
        candidate_report=args.candidate_report,
    )
    if args.report:
        write_report(args.report, comparison)
    valid = comparison["verdict"] != "invalid_reports"
    if args.format == "json":
        print(json.dumps(comparison, indent=2, sort_keys=True))
    elif args.format == "md":
        print(comparison_to_markdown(comparison))
    elif not valid:
        print("REGRESSION GATE: invalid reports")
        for item in comparison["checks"]:
            if not item["ok"]:
                print(f"- {item['name']}: {item['detail']}")
    elif comparison["verdict"] == "candidate_slower":
        print(
            "REGRESSION GATE: candidate slower "
            f"({comparison['ratio_candidate_over_baseline']}x, "
            f"limit 1+{args.max_regression:g})"
        )
    else:
        print(
            "REGRESSION GATE: PASS "
            f"({comparison['verdict']}, ratio "
            f"{comparison['ratio_candidate_over_baseline']})"
        )
    if not valid:
        return 2
    return 3 if comparison["verdict"] == "candidate_slower" else 0


def _cmd_demo(args: argparse.Namespace) -> int:
    from .demo import run_demo

    return run_demo(args.out, fmt=args.format)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="benchreceipt",
        description=(
            "Evidence and verification for benchmark runs. BenchReceipt records "
            "timings and hashes, commits a manifest, and verifies it. It does "
            "not tune or optimize the workload."
        ),
    )
    parser.add_argument(
        "--version", action="version", version=f"{PRODUCT_NAME} {VERSION}"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    run = sub.add_parser("run", help="run a command and record a report")
    run.add_argument("command", nargs=argparse.REMAINDER)
    run.add_argument("--run-id", help="stable run identifier")
    run.add_argument("--note", help="free-text note")
    run.add_argument("--cwd", help="working directory")
    run.add_argument("--runs", type=int, default=5, help="measured runs (default 5)")
    run.add_argument(
        "--warmup-runs", type=int, default=1, help="warmup runs (default 1)"
    )
    run.add_argument(
        "--timeout", type=float, default=60.0, help="per-run timeout seconds"
    )
    run.add_argument("--target-ms", type=float, help="optional target milliseconds")
    run.add_argument("--env", action="append", help="KEY=VALUE for the command")
    run.add_argument(
        "--input", action="append", help="LABEL=PATH input file to hash"
    )
    run.add_argument(
        "--output", action="append", help="LABEL=PATH output file to hash"
    )
    run.add_argument(
        "--format",
        choices=("text", "json", "md"),
        default="text",
        help="stdout format (default text)",
    )
    run.add_argument("--output-json", help="write the report to this path (0600)")
    run.add_argument("--output-md", help="write a Markdown report to this path")
    run.set_defaults(func=_cmd_run)

    verify = sub.add_parser("verify", help="verify a report or comparison")
    verify.add_argument("report", help="path to a BenchReceipt JSON report")
    verify.add_argument(
        "--check-files",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="check input/output files against hashes (default true)",
    )
    verify.add_argument(
        "--format",
        choices=("text", "json", "md"),
        default="text",
        help="output format (default text)",
    )
    verify.set_defaults(func=_cmd_verify)

    compare = sub.add_parser("compare", help="compare two reports")
    compare.add_argument("baseline", help="baseline report JSON")
    compare.add_argument("candidate", help="candidate report JSON")
    compare.add_argument(
        "--tolerance",
        type=float,
        default=0.10,
        help="relative tolerance (default 0.10)",
    )
    compare.add_argument(
        "--check-files",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="check input/output files against hashes (default true)",
    )
    compare.add_argument(
        "--baseline-report",
        help="optional path to the baseline report for source linkage",
    )
    compare.add_argument(
        "--candidate-report",
        help="optional path to the candidate report for source linkage",
    )
    compare.add_argument(
        "--format",
        choices=("text", "json", "md"),
        default="text",
        help="output format (default text)",
    )
    compare.add_argument("--output", help="write the comparison to this path")
    compare.set_defaults(func=_cmd_compare)

    gate = sub.add_parser("gate", help="CI regression gate: fail on a slowdown")
    gate.add_argument("baseline", help="baseline report JSON")
    gate.add_argument("candidate", help="candidate report JSON")
    gate.add_argument(
        "--max-regression",
        type=float,
        default=0.05,
        help="allowed relative slowdown (default 0.05 = 5%%)",
    )
    gate.add_argument(
        "--check-files",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="check input/output files against hashes (default true)",
    )
    gate.add_argument(
        "--baseline-report",
        help="optional path to the baseline report for source linkage",
    )
    gate.add_argument(
        "--candidate-report",
        help="optional path to the candidate report for source linkage",
    )
    gate.add_argument(
        "--format",
        choices=("text", "json", "md"),
        default="text",
        help="output format (default text)",
    )
    gate.add_argument("--report", help="write the comparison to this path")
    gate.set_defaults(func=_cmd_gate)

    demo = sub.add_parser("demo", help="run the synthetic evidence demo")
    demo.add_argument("--out", default="demo-out", help="output directory")
    demo.add_argument(
        "--format", choices=("both", "json", "md"), default="both"
    )
    demo.set_defaults(func=_cmd_demo)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except ProductError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    except OSError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())