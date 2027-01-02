"""ForensicReceipt: auditable hash-recovery evidence reports.

The product does not run the attack. It takes a result from an authorized
runner (wordlist or mask over SHA-256), records the evidence, commits to it
with a SHA-256 manifest, and verifies that the manifest still matches. The
recovered plaintext is not included by default; only its SHA-256 is.

Public API:
    build_report(case, include_plaintext=False, created_utc=None) -> dict
    verify_report(report, plaintext=None) -> dict
    report_to_markdown(report) -> str
    case_from_dict(data) -> Case
    write_report(path, report)
    read_report(path) -> dict
"""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, cast

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION


class ProductError(ValueError):
    """Invalid case, report, or output path."""


CASE_FIELDS = {
    "case_id",
    "target_hash",
    "algorithm",
    "attack_mode",
    "wordlist_name",
    "wordlist_sha256",
    "mask",
    "candidate_count",
    "elapsed_s",
    "found",
    "plaintext",
    "note",
    "created_utc",
}


@dataclass
class Case:
    case_id: str
    target_hash: str
    attack_mode: str = "wordlist"
    algorithm: str = "sha256"
    wordlist_name: str | None = None
    wordlist_sha256: str | None = None
    mask: str | None = None
    candidate_count: int = 0
    elapsed_s: float = 0.0
    found: bool = False
    plaintext: str | None = None
    note: str | None = None
    created_utc: str | None = None


def _hex64(value: Any, name: str) -> str:
    if not isinstance(value, str) or len(value) != 64:
        raise ProductError(f"{name} must be a 64-character hex string")
    try:
        int(value, 16)
    except ValueError as exc:
        raise ProductError(f"{name} must be hex") from exc
    return value.lower()


def _sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _sha256_json(value: Any) -> str:
    payload = json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _validate_case(case: Case) -> Case:
    if not isinstance(case, Case):
        raise ProductError("case must be a Case")
    if not isinstance(case.case_id, str) or not case.case_id.strip():
        raise ProductError("case_id must be a non-empty string")
    case.case_id = case.case_id.strip()
    case.target_hash = _hex64(case.target_hash, "target_hash")
    if case.algorithm != "sha256":
        raise ProductError("only SHA-256 is supported")
    if case.attack_mode not in ("wordlist", "mask"):
        raise ProductError("attack_mode must be 'wordlist' or 'mask'")
    if case.attack_mode == "wordlist":
        if not case.wordlist_name:
            raise ProductError("wordlist mode requires wordlist_name")
    else:
        if not case.mask:
            raise ProductError("mask mode requires mask")
    if not isinstance(case.candidate_count, int) or isinstance(
        case.candidate_count, bool
    ):
        raise ProductError("candidate_count must be an integer")
    if case.candidate_count < 0:
        raise ProductError("candidate_count must be non-negative")
    if not isinstance(case.elapsed_s, (int, float)) or isinstance(
        case.elapsed_s, bool
    ):
        raise ProductError("elapsed_s must be a number")
    if case.elapsed_s < 0:
        raise ProductError("elapsed_s must be non-negative")
    if not isinstance(case.found, bool):
        raise ProductError("found must be a boolean")
    if case.found:
        if case.candidate_count < 1:
            raise ProductError("a found result needs candidate_count >= 1")
        if case.plaintext is None:
            raise ProductError("a found result requires the plaintext")
        if not isinstance(case.plaintext, str):
            raise ProductError("plaintext must be a string")
        if _sha256_text(case.plaintext) != case.target_hash:
            raise ProductError(
                "target_hash must be the SHA-256 of the plaintext for a found result"
            )
    else:
        if case.plaintext is not None:
            raise ProductError("a not-found result must not include plaintext")
    if case.wordlist_sha256 is not None:
        case.wordlist_sha256 = _hex64(case.wordlist_sha256, "wordlist_sha256")
    if case.mask is not None and not isinstance(case.mask, str):
        raise ProductError("mask must be a string")
    if case.note is not None and not isinstance(case.note, str):
        raise ProductError("note must be a string")
    if case.created_utc is not None and not isinstance(case.created_utc, str):
        raise ProductError("created_utc must be a string")
    return case


def _manifest_input(
    *,
    case_id: str,
    created_utc: str,
    target_hash: str,
    algorithm: str,
    attack_mode: str,
    wordlist_name: str | None,
    wordlist_sha256: str | None,
    mask: str | None,
    candidate_count: int,
    elapsed_s: float,
    found: bool,
    plaintext_sha256: str | None,
    note: str | None,
) -> dict[str, Any]:
    return {
        "case_id": case_id,
        "created_utc": created_utc,
        "target_hash": target_hash,
        "algorithm": algorithm,
        "attack_mode": attack_mode,
        "wordlist_name": wordlist_name,
        "wordlist_sha256": wordlist_sha256,
        "mask": mask,
        "candidate_count": candidate_count,
        "elapsed_s": elapsed_s,
        "found": found,
        "plaintext_sha256": plaintext_sha256,
        "note": note,
    }


def build_report(
    case: Case,
    *,
    include_plaintext: bool = False,
    created_utc: str | None = None,
) -> dict[str, Any]:
    """Build a verified evidence report.

    ``include_plaintext`` is opt-in and puts the recovered value in the report.
    The default includes only ``plaintext_sha256``. ``created_utc`` exists for
    reproducible fixtures; otherwise the current UTC time is used.
    """
    case = _validate_case(case)
    if created_utc is not None and not isinstance(created_utc, str):
        raise ProductError("created_utc must be a string")
    created = created_utc or case.created_utc or (
        datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    )
    plaintext_sha = _sha256_text(case.plaintext) if case.plaintext is not None else None
    manifest_input = _manifest_input(
        case_id=case.case_id,
        created_utc=created,
        target_hash=case.target_hash,
        algorithm=case.algorithm,
        attack_mode=case.attack_mode,
        wordlist_name=case.wordlist_name,
        wordlist_sha256=case.wordlist_sha256,
        mask=case.mask,
        candidate_count=case.candidate_count,
        elapsed_s=round(float(case.elapsed_s), 6),
        found=case.found,
        plaintext_sha256=plaintext_sha,
        note=case.note,
    )
    report: dict[str, Any] = {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "case_id": case.case_id,
        "created_utc": created,
        "result": "found" if case.found else "not_found",
        "evidence": {
            "target_hash": case.target_hash,
            "algorithm": case.algorithm,
            "attack_mode": case.attack_mode,
            "wordlist_name": case.wordlist_name,
            "wordlist_sha256": case.wordlist_sha256,
            "mask": case.mask,
            "candidate_count": case.candidate_count,
            "elapsed_s": round(float(case.elapsed_s), 6),
            "found": case.found,
            "plaintext_sha256": plaintext_sha,
            "note": case.note,
        },
        "limits": list(LIMITS),
        "scope": (
            "Authorized hash-recovery evidence. This report records a result; it "
            "does not run the attack. The default report does not include the "
            "recovered plaintext."
        ),
        "manifest_sha256": _sha256_json(manifest_input),
    }
    if include_plaintext and case.plaintext is not None:
        report["plaintext"] = case.plaintext
    return report


def _manifest_from_report(report: dict[str, Any]) -> str:
    ev = report.get("evidence", {})
    if not isinstance(ev, dict):
        raise ProductError("evidence must be an object")
    return _sha256_json(
        _manifest_input(
            case_id=report.get("case_id", ""),
            created_utc=report.get("created_utc", ""),
            target_hash=ev.get("target_hash", ""),
            algorithm=ev.get("algorithm", ""),
            attack_mode=ev.get("attack_mode", ""),
            wordlist_name=ev.get("wordlist_name"),
            wordlist_sha256=ev.get("wordlist_sha256"),
            mask=ev.get("mask"),
            candidate_count=cast(int, ev.get("candidate_count")),
            elapsed_s=cast(float, ev.get("elapsed_s")),
            found=cast(bool, ev.get("found")),
            plaintext_sha256=ev.get("plaintext_sha256"),
            note=ev.get("note"),
        )
    )


def verify_report(report: dict[str, Any], *, plaintext: str | None = None) -> dict[str, Any]:
    """Verify a report's schema, manifest, counts, and optional plaintext hash.

    A missing plaintext is not a failure: the default report intentionally
    withholds it. Callers with the recovered plaintext should pass it (or use a
    report created with ``include_plaintext=True``) to check the hash.
    """
    checks: list[dict[str, Any]] = []

    def check(name: str, ok: bool, detail: str = "") -> bool:
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
        return bool(ok)

    if not isinstance(report, dict):
        return {"ok": False, "checks": [{"name": "schema", "ok": False, "detail": "report is not an object"}]}

    check("schema", report.get("schema") == SCHEMA, f"schema={report.get('schema')!r}")
    check("product", report.get("product") == PRODUCT_NAME, f"product={report.get('product')!r}")
    check(
        "result",
        report.get("result") in ("found", "not_found"),
        f"result={report.get('result')!r}",
    )

    ev = report.get("evidence")
    if not isinstance(ev, dict):
        check("evidence", False, "evidence must be an object")
        ev = {}
    else:
        check("evidence", True, "evidence is an object")

    manifest_ok = False
    try:
        manifest_ok = _manifest_from_report(report) == report.get("manifest_sha256")
    except ProductError as exc:
        manifest_ok = False
        checks.append({"name": "manifest", "ok": False, "detail": str(exc)})
    if manifest_ok:
        checks.append({"name": "manifest", "ok": True, "detail": "manifest matches evidence"})
    else:
        checks.append({"name": "manifest", "ok": False, "detail": "manifest does not match evidence"})

    target = ev.get("target_hash")
    check("target_hash", _is_hex64(target), "target_hash is 64 hex characters")

    algorithm_ok = ev.get("algorithm") == "sha256"
    check("algorithm", algorithm_ok, "algorithm is sha256")

    mode = ev.get("attack_mode")
    mode_ok = mode in ("wordlist", "mask")
    check("attack_mode", mode_ok, "attack_mode is wordlist or mask")

    count = ev.get("candidate_count")
    count_ok = (
        isinstance(count, int)
        and not isinstance(count, bool)
        and count >= 0
        and (not ev.get("found") or count >= 1)
    )
    check("candidate_count", count_ok, "candidate_count is a non-negative integer (>=1 if found)")

    elapsed = ev.get("elapsed_s")
    elapsed_ok = isinstance(elapsed, (int, float)) and not isinstance(elapsed, bool) and elapsed >= 0
    check("elapsed_s", elapsed_ok, "elapsed_s is a non-negative number")

    found = ev.get("found")
    check("found", isinstance(found, bool), "found is a boolean")
    if isinstance(found, bool):
        check(
            "result_matches_evidence",
            report.get("result") == ("found" if found else "not_found"),
            "result matches evidence.found",
        )
        if found:
            check(
                "found_has_hash",
                isinstance(ev.get("plaintext_sha256"), str)
                and len(ev.get("plaintext_sha256", "")) == 64,
                "found result has plaintext_sha256",
            )
        else:
            check(
                "not_found_has_no_hash",
                ev.get("plaintext_sha256") is None,
                "not-found result has no plaintext hash",
            )

    wordlist_hash = ev.get("wordlist_sha256")
    check(
        "wordlist_sha256",
        wordlist_hash is None
        or (
            isinstance(wordlist_hash, str)
            and len(wordlist_hash) == 64
            and _is_hex(wordlist_hash)
        ),
        "wordlist_sha256 is 64 hex characters or null",
    )

    plaintext_to_check = plaintext
    if plaintext_to_check is None and isinstance(report.get("plaintext"), str):
        plaintext_to_check = report["plaintext"]
    if isinstance(found, bool) and found:
        if plaintext_to_check is None:
            checks.append(
                {
                    "name": "plaintext_hash",
                    "ok": True,
                    "detail": "not checked: plaintext not supplied",
                }
            )
        else:
            actual = _sha256_text(plaintext_to_check)
            check(
                "plaintext_hash",
                actual == ev.get("plaintext_sha256"),
                "plaintext SHA-256 matches the report",
            )
    else:
        checks.append(
            {
                "name": "plaintext_hash",
                "ok": True,
                "detail": "not applicable: result is not_found",
            }
        )

    if isinstance(found, bool) and found:
        if plaintext_to_check is not None:
            actual = _sha256_text(plaintext_to_check)
            check(
                "plaintext_matches_target",
                actual == target,
                "plaintext SHA-256 matches target_hash",
            )
        check(
            "plaintext_hash_matches_target",
            ev.get("plaintext_sha256") == target,
            "plaintext_sha256 matches target_hash",
        )

    return {"ok": all(item["ok"] for item in checks), "checks": checks}


def _is_hex(value: str) -> bool:
    try:
        int(value, 16)
        return True
    except ValueError:
        return False


def _is_hex64(value: Any) -> bool:
    return isinstance(value, str) and len(value) == 64 and _is_hex(value)


def report_to_markdown(report: dict[str, Any]) -> str:
    ev = report.get("evidence", {})
    lines = [
        "# ForensicReceipt report",
        "",
        f"- Case: `{report.get('case_id', '')}`",
        f"- Result: **{report.get('result', '')}**",
        f"- Created: `{report.get('created_utc', '')}`",
        f"- Manifest: `{report.get('manifest_sha256', '')}`",
        "",
        "## Evidence",
        "",
        "| Field | Value |",
        "|---|---|",
    ]
    for key in (
        "target_hash",
        "algorithm",
        "attack_mode",
        "wordlist_name",
        "wordlist_sha256",
        "mask",
        "candidate_count",
        "elapsed_s",
        "found",
        "plaintext_sha256",
        "note",
    ):
        lines.append(f"| {key} | `{ev.get(key)}` |")
    if "plaintext" in report:
        lines.extend(
            [
                "",
                "## Recovered plaintext (included)",
                "",
                "```",
                str(report["plaintext"]),
                "```",
            ]
        )
    lines.extend(
        [
            "",
            "## Verify",
            "",
            "Run `forensicreceipt verify --report <path>` to check the manifest and, "
            "with the recovered plaintext, the plaintext hash.",
            "",
            "## Limits",
            "",
        ]
    )
    lines.extend(f"- {item}" for item in report.get("limits", []))
    lines.append("")
    return "\n".join(lines)


def verification_to_markdown(result: dict[str, Any]) -> str:
    lines = [
        "# ForensicReceipt verification",
        "",
        f"- Result: **{'PASS' if result.get('ok') else 'FAIL'}**",
        "",
        "| Check | OK | Detail |",
        "|---|---|---|",
    ]
    for item in result.get("checks", []):
        lines.append(
            f"| {item.get('name')} | {'yes' if item.get('ok') else 'NO'} | "
            f"{item.get('detail', '')} |"
        )
    lines.append("")
    return "\n".join(lines)


def case_from_dict(data: dict[str, Any]) -> Case:
    if not isinstance(data, dict):
        raise ProductError("case must be a JSON object")
    unknown = set(data) - CASE_FIELDS
    if unknown:
        raise ProductError(
            "unknown case field(s): " + ", ".join(sorted(unknown))
        )
    return _validate_case(Case(**{key: data[key] for key in CASE_FIELDS if key in data}))


def read_report(path: str | os.PathLike[str]) -> dict[str, Any]:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise ProductError(f"report not found: {path}") from exc
    except json.JSONDecodeError as exc:
        raise ProductError(f"report is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise ProductError("report must be a JSON object")
    if data.get("schema") != SCHEMA:
        raise ProductError(f"unexpected report schema: {data.get('schema')!r}")
    return data


def write_report(path: str | os.PathLike[str], report: dict[str, Any]) -> None:
    if not isinstance(report, dict) or report.get("schema") != SCHEMA:
        raise ProductError("refusing to write a report with the wrong schema")
    payload = json.dumps(report, indent=2, sort_keys=True) + "\n"
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, payload.encode("utf-8"))
    finally:
        os.close(fd)