"""MergeGate product API.

MergeGate is a thin product surface around the measured SVL semantic receipt:
it takes a base and a patched SVL source, runs the compile gate and the
reference/compiled execution comparison, and returns a machine-readable
receipt with a build decision.

The product is deliberately narrow:

* SVL-only, self-contained entry points. The current receipt has no external
  input corpus; the program's own execution is the compared workload.
* It is differential execution, not an equivalence proof. Uncalled helpers,
  unexercised branches, and inputs the program does not read are outside the
  verdict. The limitations are repeated in every report so they cannot be
  lost in a summary.
* It does not replace the compile gate. The gate is still run and reported on
  both sides; the receipt is an additional execution check.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION, ProductError
from svl.semantic_receipt import receipt as _receipt

_SCOPE = (
    "Self-contained SVL entry point: compares the program's own execution with its "
    "own inputs. Not an equivalence proof; paths not reached by the entry point and "
    "inputs not read by the program are outside the receipt."
)



def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _reason(verdict: str) -> str:
    return {
        "emits": "Both sides pass the gate, execute on both backends, and produce identical observable results.",
        "emits_with_unverified_base": "The patch passes and is behaviorally unchanged, but the base side did not pass the gate.",
        "refuse_verification": "The patched side failed the compile gate; the receipt refuses before execution comparison.",
        "refuse_execution_error": "At least one side failed to execute or the backends could not be compared; the receipt does not assert equivalence.",
        "refuse_incomparable": "The reference and compiled backends disagreed on a side; the receipt is incomparable, not a clean equal.",
        "refuse_behavior_change": "The patch passes the gate and executes, but its observable result differs from the base.",
        "INVALID_INPUT": "One or both inputs are missing, unreadable, or empty; no behavior comparison was run.",
        "INTERNAL_ERROR": "The receipt engine raised an unexpected error; no behavior comparison was completed.",
    }.get(verdict, "Unknown receipt verdict.")


def _base_report(
    verdict: str,
    *,
    error: str | None = None,
    exit_code: int,
    decision: str,
    base_source: str | None = None,
    patched_source: str | None = None,
    base_path: str | None = None,
    patched_path: str | None = None,
    receipt: dict[str, Any] | None = None,
) -> dict[str, Any]:
    inputs: dict[str, Any] = {}
    if base_source is not None:
        inputs["base"] = {"sha256": _sha256(base_source), "bytes": len(base_source.encode("utf-8"))}
    elif base_path is not None:
        inputs["base"] = {"path": str(base_path)}
    if patched_source is not None:
        inputs["patched"] = {"sha256": _sha256(patched_source), "bytes": len(patched_source.encode("utf-8"))}
    elif patched_path is not None:
        inputs["patched"] = {"path": str(patched_path)}

    return {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "ok": False,
        "warning": False,
        "decision": decision,
        "verdict": verdict,
        "exit_code": exit_code,
        "reason": _reason(verdict) if error is None else error,
        "inputs": inputs,
        "scope": _SCOPE,
        "limitations": list(LIMITS),
        "receipt": receipt,
    }


def _wrap(raw: dict[str, Any], base_source: str, patched_source: str) -> dict[str, Any]:
    verdict = raw["verdict"]
    if verdict == "emits":
        decision, ok, warning, exit_code = "allow", True, False, 0
    elif verdict == "emits_with_unverified_base":
        decision, ok, warning, exit_code = "allow_with_warning", True, True, 0
    else:
        decision, ok, warning, exit_code = "block", False, False, 1

    return {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "ok": ok,
        "warning": warning,
        "decision": decision,
        "verdict": verdict,
        "exit_code": exit_code,
        "reason": _reason(verdict),
        "inputs": {
            "base": {"sha256": _sha256(base_source), "bytes": len(base_source.encode("utf-8"))},
            "patched": {"sha256": _sha256(patched_source), "bytes": len(patched_source.encode("utf-8"))},
        },
        "scope": raw.get("scope", _SCOPE),
        "limitations": list(LIMITS),
        "build": raw.get("build"),
        "receipt": raw,
    }


def _write_report(report: dict[str, Any], out: str | Path, fmt: str, indent: int) -> Path:
    p = Path(out)
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        if fmt == "json":
            p.write_text(json.dumps(report, indent=indent) + "\n", encoding="utf-8")
        elif fmt == "md":
            p.write_text(report_to_markdown(report), encoding="utf-8")
        else:
            raise ProductError(f"unknown report format: {fmt}")
    except OSError as exc:
        raise ProductError(f"could not write report {p}: {exc}") from exc
    return p


def check_source(
    base_source: str,
    patched_source: str,
    *,
    out: str | Path | None = None,
    fmt: str = "json",
    indent: int = 2,
) -> tuple[dict[str, Any], int]:
    """Run the receipt on source strings and return ``(report, exit_code)``.

    Exit codes: 0 allow (including allow-with-warning), 1 block, 2 invalid
    input, 3 internal error.
    """
    if not isinstance(base_source, str) or not isinstance(patched_source, str):
        report = _base_report(
            "INVALID_INPUT",
            error="base and patched sources must be strings",
            exit_code=2,
            decision="error",
        )
        if out is not None:
            _write_report(report, out, fmt, indent)
        return report, 2
    if not base_source.strip() or not patched_source.strip():
        report = _base_report(
            "INVALID_INPUT",
            error="base and patched sources must be non-empty",
            exit_code=2,
            decision="error",
            base_source=base_source,
            patched_source=patched_source,
        )
        if out is not None:
            _write_report(report, out, fmt, indent)
        return report, 2

    try:
        raw = _receipt(base_source, patched_source)
    except BaseException as exc:  # noqa: BLE001 - the product must not crash the build
        report = _base_report(
            "INTERNAL_ERROR",
            error=f"receipt engine failed: {type(exc).__name__}: {exc}",
            exit_code=3,
            decision="error",
            base_source=base_source,
            patched_source=patched_source,
        )
        if out is not None:
            _write_report(report, out, fmt, indent)
        return report, 3

    report = _wrap(raw, base_source, patched_source)
    if out is not None:
        _write_report(report, out, fmt, indent)
    return report, int(report["exit_code"])


def check_files(
    base: str | Path,
    patched: str | Path,
    *,
    out: str | Path | None = None,
    fmt: str = "json",
    indent: int = 2,
) -> tuple[dict[str, Any], int]:
    """Read base/patched files and run :func:`check_source`."""
    try:
        base_source = Path(base).read_text(encoding="utf-8")
        patched_source = Path(patched).read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        report = _base_report(
            "INVALID_INPUT",
            error=f"could not read input: {type(exc).__name__}: {exc}",
            exit_code=2,
            decision="error",
            base_path=str(base),
            patched_path=str(patched),
        )
        if out is not None:
            _write_report(report, out, fmt, indent)
        return report, 2
    return check_source(
        base_source,
        patched_source,
        out=out,
        fmt=fmt,
        indent=indent,
    )


def write_report(report: dict[str, Any], out: str | Path, fmt: str = "json", indent: int = 2) -> Path:
    """Write a report as JSON or Markdown."""
    return _write_report(report, out, fmt, indent)


def summary_line(report: dict[str, Any]) -> str:
    return (
        f"MERGEGATE {report.get('version', VERSION)}: "
        f"{str(report.get('decision', 'error')).upper()} "
        f"{report.get('verdict', 'INVALID_INPUT')} "
        f"exit={report.get('exit_code', 2)}"
    )


def report_to_markdown(report: dict[str, Any]) -> str:
    receipt = report.get("receipt") or {}
    old = receipt.get("old") or {}
    new = receipt.get("new") or {}
    comparison = receipt.get("comparison") or {}

    lines = [
        "# MergeGate receipt",
        "",
        f"- Product: `{report.get('product', PRODUCT_NAME)} {report.get('version', VERSION)}`",
        f"- Schema: `{report.get('schema', SCHEMA)}`",
        f"- Decision: **{report.get('decision', 'error').upper()}**",
        f"- Verdict: `{report.get('verdict', 'INVALID_INPUT')}`",
        f"- Exit code: {report.get('exit_code', 2)}",
        f"- OK: {report.get('ok', False)}",
        f"- Warning: {report.get('warning', False)}",
        f"- Reason: {report.get('reason', '')}",
    ]

    inputs = report.get("inputs") or {}
    if "base" in inputs:
        lines.append(f"- Base SHA-256: `{inputs['base'].get('sha256', 'n/a')}`")
    if "patched" in inputs:
        lines.append(f"- Patched SHA-256: `{inputs['patched'].get('sha256', 'n/a')}`")

    if receipt:
        lines += [
            "",
            "## Gate and execution",
            "",
            "| Check | Base | Patched |",
            "|---|---|---|",
            f"| Compile gate passed | {old.get('gate', {}).get('passed', 'n/a')} | {new.get('gate', {}).get('passed', 'n/a')} |",
            f"| Gate problems | {old.get('gate', {}).get('problem_count', 'n/a')} | {new.get('gate', {}).get('problem_count', 'n/a')} |",
            f"| Reference executed | {old.get('reference', {}).get('ok', 'n/a')} | {new.get('reference', {}).get('ok', 'n/a')} |",
            f"| WASM executed | {old.get('wasm', {}).get('ok', 'n/a')} | {new.get('wasm', {}).get('ok', 'n/a')} |",
            f"| Reference result equal | {comparison.get('reference_result_equal', 'n/a')} |  |",
            f"| Reference output equal | {comparison.get('reference_output_equal', 'n/a')} |  |",
            f"| Native backends agree | {comparison.get('native_backend_equal', 'n/a')} |  |",
            f"| Behavior equal | {comparison.get('behavior_equal', 'n/a')} |  |",
        ]

    lines += [
        "",
        "## Scope",
        "",
        report.get("scope", _SCOPE),
        "",
        "## Limitations",
        "",
    ]
    lines += [f"- {item}" for item in report.get("limitations", LIMITS)]
    lines += [
        "",
        "The full machine-readable receipt, including the base/patched WAT and WASM",
        "hashes and gate/execution details, is the JSON report.",
        "",
    ]
    return "\n".join(lines)
