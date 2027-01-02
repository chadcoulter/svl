"""Synthetic found/not-found demo for ForensicReceipt.

The demo uses a tiny wordlist that contains the found plaintext and a target
that is absent. It does not run a cracker; it builds and writes two evidence
reports plus a summary, so the report format, manifest, and no-plaintext
default can be inspected without an attack run.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION
from .core import Case, build_report, report_to_markdown, write_report

_FIXED_CREATED = "2026-12-08T00:00:00Z"
_WORDLIST = b"alpha\nbeta\ncorrect horse battery staple\ngamma\n"
_PLAINTEXT = "correct horse battery staple"
_MISSED_TARGET = "not-in-the-demo-wordlist"


def _sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def _sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _write_json(path: Path, data: dict[str, Any], *, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        os.fchmod(fd, mode)
        os.write(fd, (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("utf-8"))
    finally:
        os.close(fd)


def _summary_case(report: dict[str, Any]) -> dict[str, Any]:
    return {
        "case_id": report["case_id"],
        "result": report["result"],
        "manifest_sha256": report["manifest_sha256"],
        "plaintext_included": "plaintext" in report,
    }


def run_demo(out: str | os.PathLike[str], *, fmt: str = "both") -> int:
    """Write the demo reports and summary. Returns 0 if the controls behave as expected."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    wordlist_sha = _sha256_bytes(_WORDLIST)
    found_target = _sha256_text(_PLAINTEXT)
    missed_target = _sha256_text(_MISSED_TARGET)

    found_case = Case(
        case_id="demo-found-001",
        target_hash=found_target,
        attack_mode="wordlist",
        wordlist_name="words.txt",
        wordlist_sha256=wordlist_sha,
        candidate_count=len(_WORDLIST.splitlines()),
        elapsed_s=0.012,
        found=True,
        plaintext=_PLAINTEXT,
        note="Synthetic found control: the wordlist contains the recovered plaintext.",
        created_utc=_FIXED_CREATED,
    )
    missed_case = Case(
        case_id="demo-missed-002",
        target_hash=missed_target,
        attack_mode="wordlist",
        wordlist_name="words.txt",
        wordlist_sha256=wordlist_sha,
        candidate_count=len(_WORDLIST.splitlines()),
        elapsed_s=0.009,
        found=False,
        note="Synthetic not-found control: the target is not in the wordlist.",
        created_utc=_FIXED_CREATED,
    )

    found_report = build_report(
        found_case, include_plaintext=False, created_utc=_FIXED_CREATED
    )
    missed_report = build_report(
        missed_case, include_plaintext=False, created_utc=_FIXED_CREATED
    )
    summary = {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "demo": "found and not-found evidence controls",
        "ok": found_report["result"] == "found"
        and missed_report["result"] == "not_found",
        "cases": [
            _summary_case(found_report),
            _summary_case(missed_report),
        ],
        "scope": (
            "Synthetic ForensicReceipt demo. The demo does not run a recovery "
            "attack and does not write a plaintext. The found report includes "
            "only the plaintext SHA-256."
        ),
        "limitations": list(LIMITS),
    }

    write_report(out / "found_report.json", found_report)
    write_report(out / "missed_report.json", missed_report)
    _write_json(out / "demo_report.json", summary)

    if fmt in ("md", "both"):
        (out / "found_report.md").write_text(
            report_to_markdown(found_report), encoding="utf-8"
        )
        (out / "missed_report.md").write_text(
            report_to_markdown(missed_report), encoding="utf-8"
        )
        lines = [
            "# ForensicReceipt demo",
            "",
            f"- Result: **{'PASS' if summary['ok'] else 'FAIL'}**",
            "",
            "| Case | Result | Manifest |",
            "|---|---|---|",
        ]
        for case in summary["cases"]:
            lines.append(
                f"| `{case['case_id']}` | {case['result']} | `{case['manifest_sha256']}` |"
            )
        lines.extend(
            [
                "",
                "The found case is the positive control; the missed case is the "
                "negative control. Neither report includes the recovered plaintext.",
                "",
            ]
        )
        (out / "demo_report.md").write_text("\n".join(lines), encoding="utf-8")

    return 0 if summary["ok"] else 1