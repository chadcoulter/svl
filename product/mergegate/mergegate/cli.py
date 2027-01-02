"""Command line interface for MergeGate."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .constants import LIMITS, PRODUCT_NAME, ProductError, SCHEMA, VERSION


def _cmd_check(args: argparse.Namespace) -> int:
    from .core import check_files, report_to_markdown, summary_line

    try:
        report, code = check_files(
            args.base,
            args.patched,
            out=args.out,
            fmt=args.format,
            indent=args.indent,
        )
    except ProductError as exc:
        error_report = {
            "schema": SCHEMA,
            "product": PRODUCT_NAME,
            "version": VERSION,
            "ok": False,
            "warning": False,
            "decision": "error",
            "verdict": "INVALID_INPUT",
            "exit_code": 2,
            "reason": str(exc),
            "inputs": {},
            "scope": "Self-contained SVL entry point.",
            "limitations": list(LIMITS),
            "receipt": None,
        }
        print(json.dumps(error_report, indent=args.indent), file=sys.stdout)
        return 2

    print(summary_line(report), file=sys.stderr)
    if args.out is not None:
        print(f"report: {args.out}", file=sys.stderr)
    elif args.format == "md":
        print(report_to_markdown(report))
    else:
        print(json.dumps(report, indent=args.indent))
    return int(code)


def _cmd_demo(args: argparse.Namespace) -> int:
    from .demo import run_demo

    try:
        return int(
            run_demo(
                out_dir=args.out,
                fmt=args.format,
                indent=args.indent,
            )
        )
    except (OSError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="mergegate",
        description=(
            "Refuse a build when an SVL edit changes observable behavior. "
            "Exit codes: 0 allow, 1 block, 2 invalid input, 3 internal error."
        ),
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"{PRODUCT_NAME} {VERSION}",
    )

    sub = parser.add_subparsers(dest="command", required=True)

    check = sub.add_parser(
        "check",
        help="check a base and patched SVL source",
        description=(
            "Run the compile gate and the reference/compiled behavior receipt. "
            "Without --out, the report goes to stdout (JSON by default)."
        ),
    )
    check.add_argument("base", help="base .svl source")
    check.add_argument("patched", help="patched .svl source")
    check.add_argument(
        "--out",
        help="write the report to this path instead of stdout",
    )
    check.add_argument(
        "--format",
        choices=("json", "md"),
        default="json",
        help="report format for stdout/--out (default: json)",
    )
    check.add_argument("--indent", type=int, default=2, help="JSON indent (default: 2)")
    check.set_defaults(func=_cmd_check)

    demo = sub.add_parser(
        "demo",
        help="run the example matrix and write reports",
        description=(
            "Allow a no-op rename, block a canonical behavior change, and block "
            "a static type error. Exits nonzero if the matrix changes."
        ),
    )
    demo.add_argument(
        "--out",
        help="output directory (default: the package examples directory)",
    )
    demo.add_argument(
        "--format",
        choices=("json", "md", "both"),
        default="both",
        help="report format for the demo (default: both)",
    )
    demo.add_argument("--indent", type=int, default=2, help="JSON indent (default: 2)")
    demo.set_defaults(func=_cmd_demo)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except ModuleNotFoundError as exc:
        print(
            json.dumps(
                {
                    "schema": SCHEMA,
                    "product": PRODUCT_NAME,
                    "version": VERSION,
                    "ok": False,
                    "warning": False,
                    "decision": "error",
                    "verdict": "RUNTIME_MISSING",
                    "exit_code": 2,
                    "reason": f"SVL runtime not importable: {exc}",
                    "inputs": {},
                    "scope": "Self-contained SVL entry point.",
                    "limitations": list(LIMITS),
                    "receipt": None,
                },
                indent=2,
            )
        )
        return 2
    except ProductError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    except BrokenPipeError:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
