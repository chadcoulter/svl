"""Command line interface for WeakNonceAudit."""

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
        "verdict": verdict,
        "exit_code": exit_code,
        "reason": reason,
        "scope": "Authorized audit of a supplied public key and signature set.",
        "limitations": list(LIMITS),
    }


def _print_error(report: dict[str, object], indent: int) -> None:
    print(json.dumps(report, indent=indent))


def _bounds(text: str) -> list[int]:
    values: list[int] = []
    for part in text.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            values.append(int(part, 0))
        except ValueError as exc:
            raise ProductError(f"invalid nonce bound: {part!r}") from exc
    if not values:
        raise ProductError("at least one nonce bound is required")
    return sorted(set(values))


def _cmd_audit(args: argparse.Namespace) -> int:
    from .core import (
        AuditError,
        audit_parsed,
        load_public_key_file,
        load_signatures_file,
        report_to_markdown,
    )

    if args.public_key and args.public_key_file:
        print("ERROR: use either --public-key or --public-key-file, not both", file=sys.stderr)
        return 2
    try:
        if args.public_key_file:
            public_key = load_public_key_file(args.public_key_file)
        elif args.public_key:
            public_key = args.public_key
        else:
            raise ProductError("one of --public-key or --public-key-file is required")
        signatures = load_signatures_file(args.signatures)
        report = audit_parsed(
            public_key,
            signatures,
            _bounds(args.bounds),
            key_file=args.emit_key_file,
            own_key=args.i_own_this_key,
        )
    except (AuditError, ProductError, OSError, UnicodeError) as exc:
        report = _error_report("INVALID_INPUT", str(exc), 2)
        _print_error(report, args.indent)
        return 2

    if args.out is not None:
        target = Path(args.out)
        target.parent.mkdir(parents=True, exist_ok=True)
        if args.format == "md":
            target.write_text(report_to_markdown(report), encoding="utf-8")
        else:
            target.write_text(
                json.dumps(report, indent=args.indent, sort_keys=True) + "\n",
                encoding="utf-8",
            )
        print(
            f"WALLET AUDIT {report['verdict']} "
            f"signatures={report['signature_count']} "
            f"bounds={','.join(str(b) for b in report['bounds_tested'])} "
            f"report={target}",
            file=sys.stderr,
        )
    else:
        if args.format == "md":
            print(report_to_markdown(report), end="")
        else:
            print(json.dumps(report, indent=args.indent, sort_keys=True))

    if args.fail_at_risk and report.get("verdict") == "at_risk":
        return 10
    return 0


def _cmd_benchmark(args: argparse.Namespace) -> int:
    import json

    from .demo import generate_case
    from .core import audit

    try:
        bounds = _bounds(args.bounds)
        rows: list[dict[str, object]] = []
        for index in range(args.cases):
            seed = args.seed + index
            key, signatures = generate_case(
                nonce_bits=args.nonce_bits, count=args.sigs, seed=seed
            )
            report = audit(key, signatures, bounds)
            rows.append(
                {
                    "seed": seed,
                    "signer_nonce_bits": args.nonce_bits,
                    "signatures": args.sigs,
                    "bounds_tested": report["bounds_tested"],
                    "verdict": report["verdict"],
                    "results": report["results"],
                    "duration_s": report["duration_s"],
                }
            )
    except (ValueError, ProductError, OSError, UnicodeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    if args.out is None:
        for row in rows:
            print(json.dumps(row, sort_keys=True))
    else:
        target = Path(args.out)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(
            "".join(json.dumps(row, sort_keys=True) + "\n" for row in rows),
            encoding="utf-8",
        )
        print(f"benchmark rows: {target}", file=sys.stderr)
    return 0


def _cmd_demo(args: argparse.Namespace) -> int:
    from .demo import run_demo
    from .core import report_to_markdown

    try:
        result = int(run_demo(args.out, fmt=args.format))
    except (OSError, ProductError, ValueError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2

    report_path = Path(args.out) / "demo_report.md"
    if report_path.is_file():
        print(report_path.read_text(encoding="utf-8"), end="")
    else:
        report_path = Path(args.out) / "demo_report.json"
        if report_path.is_file():
            print(
                json.dumps(
                    json.loads(report_path.read_text(encoding="utf-8")),
                    indent=args.indent,
                    sort_keys=True,
                )
            )
    return result


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="walletaudit",
        description=(
            "Authorized secp256k1 ECDSA biased-nonce audit. "
            "Exit 0 on a completed audit, 10 with --fail-at-risk when the attack recovers, 2 on invalid input."
        ),
    )
    parser.add_argument(
        "--version", action="version", version=f"{PRODUCT_NAME} {VERSION}"
    )

    sub = parser.add_subparsers(dest="command", required=True)

    audit = sub.add_parser(
        "audit",
        help="audit a public key and signature set",
        description=(
            "Test whether the standard biased-nonce lattice attack recovers the "
            "private key candidate from the supplied signatures at the requested "
            "bounds. Default output contains no private key."
        ),
    )
    audit.add_argument(
        "--public-key",
        help="public key hex: 64-byte x||y, 65-byte uncompressed 0x04, or 33-byte compressed",
    )
    audit.add_argument(
        "--public-key-file",
        help="file containing a hex public key or a JSON object with public_key",
    )
    audit.add_argument(
        "--signatures",
        required=True,
        help="JSON array/object/JSONL file of signatures with message/message_hex/z, r, s",
    )
    audit.add_argument(
        "--bounds",
        default="224,240",
        help="comma-separated nonce bounds in bits (default: 224,240)",
    )
    audit.add_argument(
        "--out",
        help="write the report to this file instead of stdout",
    )
    audit.add_argument(
        "--format",
        choices=("json", "md"),
        default="json",
        help="report format (default: json)",
    )
    audit.add_argument(
        "--indent",
        type=int,
        default=2,
        help="JSON indent (default: 2)",
    )
    audit.add_argument(
        "--fail-at-risk",
        action="store_true",
        help="exit 10 when the audit verdict is at_risk (useful in a gate)",
    )
    audit.add_argument(
        "--emit-key-file",
        help="write the recovered private key to this 0600 file if the attack succeeds",
    )
    audit.add_argument(
        "--i-own-this-key",
        action="store_true",
        help="required with --emit-key-file; confirms you own or are authorized for this key",
    )
    audit.set_defaults(func=_cmd_audit)

    demo = sub.add_parser(
        "demo",
        help="run the weak/non-recovery synthetic demo",
        description=(
            "Generate a weak-nonce wallet and a full-nonce wallet, audit both, and "
            "write reports. The demo never writes a private key."
        ),
    )
    demo.add_argument(
        "--out",
        default="./walletaudit-demo",
        help="output directory (default: ./walletaudit-demo)",
    )
    demo.add_argument(
        "--format",
        choices=("json", "md", "both"),
        default="both",
        help="demo report format (default: both)",
    )
    demo.add_argument("--indent", type=int, default=2, help="JSON indent (default: 2)")
    demo.set_defaults(func=_cmd_demo)

    benchmark = sub.add_parser(
        "benchmark",
        help="run a small synthetic audit matrix",
        description=(
            "Generate synthetic wallets with a chosen signer nonce-bit bound and "
            "audit them at the requested attack bounds. Writes one JSON row per case."
        ),
    )
    benchmark.add_argument(
        "--sigs",
        type=int,
        default=20,
        help="signatures per synthetic wallet (default: 20)",
    )
    benchmark.add_argument(
        "--nonce-bits",
        type=int,
        default=240,
        help="signer nonce bound in bits (default: 240)",
    )
    benchmark.add_argument(
        "--bounds",
        default="240,224",
        help="comma-separated attack bounds in bits (default: 240,224)",
    )
    benchmark.add_argument(
        "--cases",
        type=int,
        default=3,
        help="number of synthetic wallets (default: 3)",
    )
    benchmark.add_argument("--seed", type=int, default=1, help="starting seed (default: 1)")
    benchmark.add_argument("--out", help="write JSONL to this file instead of stdout")
    benchmark.set_defaults(func=_cmd_benchmark)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except ModuleNotFoundError as exc:
        report = _error_report(
            "RUNTIME_MISSING",
            f"WeakNonceAudit dependency not importable: {exc}",
            2,
        )
        _print_error(report, 2)
        return 2
    except BrokenPipeError:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())