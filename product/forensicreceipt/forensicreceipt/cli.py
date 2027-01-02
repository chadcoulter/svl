"""ForensicReceipt command-line surface.

Commands:
  case     build a report from a case JSON
  verify   check a report's manifest and optional plaintext hash
  demo     write the synthetic found/not-found demo
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .constants import PRODUCT_NAME, VERSION
from .core import (
    ProductError,
    build_report,
    case_from_dict,
    read_report,
    verification_to_markdown,
    verify_report,
    write_report,
)
from .demo import run_demo


def _cmd_case(args: argparse.Namespace) -> int:
    try:
        data = json.loads(args.case.read_text(encoding="utf-8"))
        case = case_from_dict(data)
        report = build_report(case, include_plaintext=args.include_plaintext)
        write_report(args.out, report)
    except (OSError, ProductError, ValueError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    print(
        f"wrote {args.out} ({report['result']}, "
        f"manifest {report['manifest_sha256'][:16]}...)"
    )
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    try:
        if args.plaintext is not None and args.plaintext_file is not None:
            raise ProductError("use only one of --plaintext or --plaintext-file")
        plaintext = None
        if args.plaintext is not None:
            plaintext = args.plaintext
        elif args.plaintext_file is not None:
            plaintext = args.plaintext_file.read_text(encoding="utf-8")
            if plaintext.endswith("\n"):
                plaintext = plaintext[:-1]
        report = read_report(args.report)
        result = verify_report(report, plaintext=plaintext)
    except (OSError, ProductError, ValueError, json.JSONDecodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    if args.format == "json":
        print(json.dumps(result, indent=2, sort_keys=True))
    else:
        print(verification_to_markdown(result), end="")
    return 0 if result["ok"] else 1


def _cmd_demo(args: argparse.Namespace) -> int:
    try:
        return run_demo(args.out, fmt=args.format)
    except (OSError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="forensicreceipt",
        description=(
            "Record and verify an authorized hash-recovery result as an "
            "auditable evidence report. This tool does not run the recovery."
        ),
    )
    parser.add_argument("--version", action="version", version=f"{PRODUCT_NAME} {VERSION}")
    sub = parser.add_subparsers(dest="command", required=True)

    case = sub.add_parser("case", help="build a report from a case JSON")
    case.add_argument("--case", required=True, type=Path, help="case JSON file")
    case.add_argument("--out", required=True, type=Path, help="report JSON path")
    case.add_argument(
        "--include-plaintext",
        action="store_true",
        help="include the recovered plaintext in the report (sensitive)",
    )
    case.set_defaults(func=_cmd_case)

    verify = sub.add_parser("verify", help="verify a report")
    verify.add_argument("--report", required=True, type=Path, help="report JSON path")
    verify.add_argument("--plaintext", help="recovered plaintext (prefer --plaintext-file)")
    verify.add_argument(
        "--plaintext-file",
        type=Path,
        help="file containing the recovered plaintext (one trailing newline stripped)",
    )
    verify.add_argument(
        "--format", choices=("json", "md"), default="json", help="verification output format"
    )
    verify.set_defaults(func=_cmd_verify)

    demo = sub.add_parser("demo", help="write the synthetic found/not-found demo")
    demo.add_argument("--out", required=True, type=Path, help="output directory")
    demo.add_argument(
        "--format", choices=("json", "md", "both"), default="both", help="demo output format"
    )
    demo.set_defaults(func=_cmd_demo)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())