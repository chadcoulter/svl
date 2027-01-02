"""Command line interface for BuildReceipt."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .constants import LIMITS, PRODUCT_NAME, ProductError, SCHEMA, VERSION


def _error_report(verdict: str, reason: str, exit_code: int) -> dict[str, object]:
    return {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "decision": "error",
        "ok": False,
        "warning": False,
        "exit_code": exit_code,
        "verdict": verdict,
        "reason": reason,
        "build_dir": None,
        "receipt": None,
        "checks": [],
        "errors": [reason],
        "verified_with_key": None,
        "scope": (
            "Single-file SVL build unit. BuildReceipt attests reproducible hashes and "
            "the SVL verification layers; it is not a behavior gate."
        ),
        "limitations": list(LIMITS),
    }


def _print_error(report: dict[str, object], indent: int) -> None:
    print(json.dumps(report, indent=indent))


def _cmd_build(args: argparse.Namespace) -> int:
    from .core import BuildError, build_source, summary_line, write_build

    try:
        source = Path(args.source).read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        report = _error_report(
            "INVALID_INPUT", f"could not read source: {type(exc).__name__}: {exc}", 2
        )
        _print_error(report, args.indent)
        return 2

    try:
        receipt, artifacts = build_source(
            source,
            name=args.name,
            version=args.version,
            signing_key=args.signing_key,
        )
        paths = write_build(
            receipt,
            artifacts,
            args.out,
            fmt=args.format,
            indent=args.indent,
            force=args.force,
        )
    except BuildError as exc:
        report = _error_report("BUILD_ERROR", str(exc), exc.exit_code)
        _print_error(report, args.indent)
        return exc.exit_code
    except ProductError as exc:
        report = _error_report("INVALID_INPUT", str(exc), 2)
        _print_error(report, args.indent)
        return 2

    print(summary_line(receipt))
    print(f"build: {args.out}")
    for path in paths:
        print(f"  {path}")
    if receipt["signature"] is None:
        print(
            "warning: unsigned receipt; verify will refuse it unless --allow-unsigned is used",
            file=sys.stderr,
        )
    return 0 if receipt["decision"].startswith("allow") else 1


def _cmd_verify(args: argparse.Namespace) -> int:
    from .core import report_to_markdown, verify_build_dir, write_report

    try:
        result = verify_build_dir(
            args.build_dir,
            public_key=args.public_key,
            allow_unsigned=args.allow_unsigned,
            mode=args.mode.replace("-", "_"),
        )
    except ProductError as exc:
        report = _error_report("INVALID_INPUT", str(exc), 2)
        if args.out is not None:
            try:
                write_report(report, args.out, args.format, args.indent)
            except ProductError as write_exc:
                print(f"ERROR: {write_exc}", file=sys.stderr)
                return 2
        _print_error(report, args.indent)
        return 2

    if args.out is not None:
        out = Path(args.out)
        if args.format == "both":
            if out.exists() and out.is_file():
                print(
                    "ERROR: --out must be a directory when --format both",
                    file=sys.stderr,
                )
                return 2
            out.mkdir(parents=True, exist_ok=True)
            write_report(result, out / "verify_report.json", "json", args.indent)
            write_report(result, out / "verify_report.md", "md")
            print(
                f"reports: {out / 'verify_report.json'}, {out / 'verify_report.md'}",
                file=sys.stderr,
            )
        else:
            write_report(result, out, args.format, args.indent)
            print(f"report: {out}", file=sys.stderr)
    elif args.format == "json":
        print(json.dumps(result, indent=args.indent))
    elif args.format == "md":
        print(report_to_markdown(result))
    else:
        print(json.dumps(result, indent=args.indent))
        print()
        print(report_to_markdown(result))
    return int(result["exit_code"])


def _cmd_demo(args: argparse.Namespace) -> int:
    from .demo import run_demo

    try:
        result = int(run_demo(out_dir=args.out, fmt=args.format, indent=args.indent))
    except (OSError, ProductError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    report_dir = Path(args.out)
    report_path = report_dir / "demo_report.md"
    if report_path.is_file():
        print(report_path.read_text(encoding="utf-8"), end="")
    else:
        report_json = report_dir / "demo_report.json"
        if report_json.is_file():
            print(
                json.dumps(json.loads(report_json.read_text(encoding="utf-8")), indent=args.indent)
            )
    return result


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="buildreceipt",
        description=(
            "Build and verify a signed, reproducible SVL build attestation. "
            "Exit codes: 0 allow, 1 block, 2 invalid input/runtime missing."
        ),
    )
    parser.add_argument(
        "--version",
        action="version",
        version=f"{PRODUCT_NAME} {VERSION}",
    )

    sub = parser.add_subparsers(dest="command", required=True)

    build = sub.add_parser(
        "build",
        help="build a source file and write a signed build receipt",
        description=(
            "Compile the source twice, verify the attested artifact and the SVL "
            "syntax/type/theorem layers, and write source, interface, WASM, WAT, "
            "and receipt files. Without --signing-key the receipt is unsigned."
        ),
    )
    build.add_argument("source", help="single-file .svl source")
    build.add_argument("--name", required=True, help="package name")
    build.add_argument("--version", default="0.1.0", help="package version")
    build.add_argument("--out", required=True, help="output build directory")
    build.add_argument(
        "--signing-key",
        help="path to an unencrypted RSA private key PEM; omit for an unsigned receipt",
    )
    build.add_argument(
        "--format",
        choices=("json", "both"),
        default="both",
        help="write the Markdown report alongside the JSON receipt (default: both)",
    )
    build.add_argument("--indent", type=int, default=2, help="JSON indent (default: 2)")
    build.add_argument(
        "--force",
        action="store_true",
        help="replace a non-empty output directory",
    )
    build.set_defaults(func=_cmd_build)

    verify = sub.add_parser(
        "verify",
        help="verify a build directory against its receipt and a public key",
        description=(
            "Check the receipt digest/signature, source/interface/artifact/WAT hashes, "
            "the embedded svl.attest section, the SVL verification layers, and a fresh "
            "rebuild. Exit 0 only for an allow decision. --mode attestation-only checks "
            "the signature and file hashes without importing SVL or wasmtime; it does "
            "not rebuild or check the embedded attestation/layers."
        ),
    )
    verify.add_argument("build_dir", help="directory written by buildreceipt build")
    verify.add_argument(
        "--public-key",
        help="path to the publisher's RSA public key PEM (required for signed receipts)",
    )
    verify.add_argument(
        "--mode",
        choices=("full", "attestation-only"),
        default="full",
        help="full (default): signature, hashes, embedded attestation, SVL layers, and "
             "rebuild; attestation-only: signature and file hashes only, no SVL/wasmtime",
    )
    verify.add_argument(
        "--allow-unsigned",
        action="store_true",
        help="accept an unsigned receipt for local inspection (not a trust decision)",
    )
    verify.add_argument(
        "--format",
        choices=("json", "md", "both"),
        default="json",
        help="report format for stdout/--out (default: json)",
    )
    verify.add_argument("--out", help="write the report to this path/directory")
    verify.add_argument("--indent", type=int, default=2, help="JSON indent (default: 2)")
    verify.set_defaults(func=_cmd_verify)

    demo = sub.add_parser(
        "demo",
        help="run the allow/block demonstration matrix",
        description=(
            "Build a signed example package, verify it, tamper with the artifact, "
            "source, interface, and receipt, and show that each tamper is refused. "
            "Also shows that an unsigned receipt is refused by default but accepted "
            "with --allow-unsigned."
        ),
    )
    demo.add_argument(
        "--out",
        default="./buildreceipt-demo",
        help="output directory for demo artifacts and reports (default: ./buildreceipt-demo)",
    )
    demo.add_argument(
        "--format",
        choices=("json", "md", "both"),
        default="both",
        help="demo report format (default: both)",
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
                _error_report(
                    "RUNTIME_MISSING",
                    f"SVL/wasmtime runtime not importable: {exc}",
                    2,
                ),
                indent=2,
            )
        )
        return 2
    except BrokenPipeError:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())