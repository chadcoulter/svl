"""Command line interface for MZI Forge."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .core import (
    ProductError,
    VERSION,
    PRODUCT_NAME,
    summary_line,
    synthesize,
    validate,
    write_report,
)


def _add_report_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--out", help="write a report to this path (default: stdout only)")
    parser.add_argument("--format", choices=("json", "md"), default="json",
                        help="report format for --out (default: json)")


def _cmd_synthesize(args) -> int:
    report = synthesize(
        args.target, seed=args.seed, starts=args.starts, tol=args.tol,
        table=args.table,
    )
    print(summary_line(report))
    if args.out:
        try:
            path = write_report(report, args.out, args.format)
        except ProductError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2
        print(f"report: {path}")
    return 0 if report.ok else 1


def _cmd_validate(args) -> int:
    report = validate(
        args.target, args.indices, tol=args.tol, table=args.table
    )
    print(summary_line(report))
    if args.out:
        try:
            path = write_report(report, args.out, args.format)
        except ProductError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 2
        print(f"report: {path}")
    return 0 if report.ok else 1


def _cmd_demo(args) -> int:
    from . import demo

    return demo.run_demo(
        out_dir=args.out,
        fmt=args.format,
        target=args.target,
        table=args.table,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="mzi-forge",
        description="Design-time synthesis and validation for 4-mode real MZI meshes.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    synth = sub.add_parser("synthesize", help="synthesize a 4x4 real SO(4) target")
    synth.add_argument("--target", required=True, help="4x4 CSV or JSON target")
    synth.add_argument("--seed", type=int, default=0, help="synthesis seed (default: 0)")
    synth.add_argument("--starts", type=int, default=8, help="random starts (default: 8)")
    synth.add_argument("--tol", type=float, default=0.02, help="table tolerance (default: 0.02)")
    synth.add_argument("--table", choices=("129", "2pi"), default="129",
                       help="table profile: 129 (shipped 0..pi) or 2pi (257-point extension)")
    _add_report_args(synth)
    synth.set_defaults(func=_cmd_synthesize)

    val = sub.add_parser("validate", help="validate a supplied six-index mesh")
    val.add_argument("--target", required=True, help="4x4 CSV or JSON target")
    val.add_argument("--indices", required=True,
                    help="six comma-separated table indices, e.g. 8,25,41,57,73,90")
    val.add_argument("--tol", type=float, default=0.02, help="target tolerance (default: 0.02)")
    val.add_argument("--table", choices=("129", "2pi"), default="129",
                    help="table profile: 129 (shipped 0..pi) or 2pi (257-point extension)")
    _add_report_args(val)
    val.set_defaults(func=_cmd_validate)

    demo = sub.add_parser("demo", help="run a target and write reports")
    demo.add_argument("--target", default=None,
                      help="target CSV/JSON (default: the shipped example)")
    demo.add_argument("--out", help="output directory (default: product/examples)")
    demo.add_argument("--format", choices=("json", "md"), default="md",
                      help="human-readable report format (default: md)")
    demo.add_argument("--table", choices=("129", "2pi"), default="129",
                      help="table profile: 129 (shipped 0..pi) or 2pi (257-point extension)")
    demo.set_defaults(func=_cmd_demo)

    parser.add_argument("--version", action="version", version=f"{PRODUCT_NAME} {VERSION}")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except ProductError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())