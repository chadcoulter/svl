"""Product-surface tests for ForensicReceipt.

The product is an evidence/report surface, not a cracker. These tests check the
default no-plaintext behavior, the manifest commitment, the optional plaintext
hash check, the CLI, and the synthetic found/not-found demo.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import subprocess
import sys
from dataclasses import asdict
from pathlib import Path

import pytest

from forensicreceipt.core import (
    ProductError,
    build_report,
    case_from_dict,
    read_report,
    verify_report,
    write_report,
)
from forensicreceipt.demo import run_demo

PRODUCT_DIR = Path(__file__).resolve().parents[1]
_PLAINTEXT = "correct horse battery staple"
_WORDLIST = b"alpha\nbeta\ncorrect horse battery staple\ngamma\n"


def _run_cli(*args: str | Path) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(PRODUCT_DIR)
    return subprocess.run(
        [sys.executable, "-m", "forensicreceipt", *map(str, args)],
        cwd=str(PRODUCT_DIR),
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


def _case(
    *,
    case_id: str = "case-001",
    plaintext: str | None = _PLAINTEXT,
    found: bool = True,
    candidate_count: int = 4,
    elapsed_s: float = 0.012,
    attack_mode: str = "wordlist",
    mask: str | None = None,
) -> dict:
    target = hashlib.sha256((plaintext or "not-in-the-wordlist").encode()).hexdigest()
    return {
        "case_id": case_id,
        "target_hash": target,
        "algorithm": "sha256",
        "attack_mode": attack_mode,
        "wordlist_name": "words.txt" if attack_mode == "wordlist" else None,
        "wordlist_sha256": hashlib.sha256(_WORDLIST).hexdigest(),
        "mask": mask,
        "candidate_count": candidate_count,
        "elapsed_s": elapsed_s,
        "found": found,
        "plaintext": plaintext if found else None,
        "note": "test case",
        "created_utc": "2026-12-08T00:00:00Z",
    }


def test_demo_writes_found_and_missed_reports(tmp_path: Path):
    out = tmp_path / "demo"
    assert run_demo(out, fmt="both") == 0

    summary = json.loads((out / "demo_report.json").read_text(encoding="utf-8"))
    assert summary["ok"] is True
    assert [case["result"] for case in summary["cases"]] == ["found", "not_found"]
    assert all(case["plaintext_included"] is False for case in summary["cases"])

    found = read_report(out / "found_report.json")
    missed = read_report(out / "missed_report.json")
    assert found["result"] == "found"
    assert missed["result"] == "not_found"
    assert "plaintext" not in found
    assert "plaintext" not in missed
    assert _PLAINTEXT not in (out / "found_report.json").read_text(encoding="utf-8")

    assert verify_report(found, plaintext=_PLAINTEXT)["ok"] is True
    assert verify_report(missed)["ok"] is True


def test_tampered_report_fails_manifest(tmp_path: Path):
    found = build_report(
        case_from_dict(_case()),
        include_plaintext=False,
        created_utc="2026-12-08T00:00:00Z",
    )
    tampered = copy.deepcopy(found)
    tampered["evidence"]["candidate_count"] += 1
    path = tmp_path / "tampered.json"
    write_report(path, tampered)

    result = verify_report(read_report(path))
    assert result["ok"] is False
    assert any(
        check["name"] == "manifest" and check["ok"] is False
        for check in result["checks"]
    )


def test_wrong_plaintext_fails_and_correct_plaintext_passes():
    found = build_report(
        case_from_dict(_case()),
        include_plaintext=False,
        created_utc="2026-12-08T00:00:00Z",
    )
    assert verify_report(found, plaintext=_PLAINTEXT)["ok"] is True
    wrong = verify_report(found, plaintext="wrong")
    assert wrong["ok"] is False
    assert any(
        check["name"] == "plaintext_hash" and check["ok"] is False
        for check in wrong["checks"]
    )


def test_found_case_requires_target_hash_to_match_plaintext():
    case = _case()
    case["target_hash"] = "00" * 32
    with pytest.raises(ProductError):
        case_from_dict(case)


def test_verify_checks_plaintext_against_target():
    found = build_report(
        case_from_dict(_case()),
        include_plaintext=False,
        created_utc="2026-12-08T00:00:00Z",
    )
    found["evidence"]["target_hash"] = "00" * 32
    result = verify_report(found, plaintext=_PLAINTEXT)
    assert result["ok"] is False
    assert any(
        check["name"] == "plaintext_matches_target" and check["ok"] is False
        for check in result["checks"]
    )
    assert any(
        check["name"] == "plaintext_hash_matches_target" and check["ok"] is False
        for check in result["checks"]
    )


def test_not_found_report_needs_no_plaintext():
    report = build_report(
        case_from_dict(_not_found_case()),
        include_plaintext=False,
        created_utc="2026-12-08T00:00:00Z",
    )
    result = verify_report(report)
    assert result["ok"] is True
    check = next(item for item in result["checks"] if item["name"] == "plaintext_hash")
    assert check["detail"].startswith("not applicable")


def _not_found_case() -> dict:
    return {
        "case_id": "case-002",
        "target_hash": hashlib.sha256(b"not-in-the-wordlist").hexdigest(),
        "algorithm": "sha256",
        "attack_mode": "wordlist",
        "wordlist_name": "words.txt",
        "wordlist_sha256": hashlib.sha256(_WORDLIST).hexdigest(),
        "mask": None,
        "candidate_count": 4,
        "elapsed_s": 0.009,
        "found": False,
        "plaintext": None,
        "note": "negative control",
        "created_utc": "2026-12-08T00:00:00Z",
    }


def test_case_cli_writes_report_and_verifies(tmp_path: Path):
    case_path = tmp_path / "case.json"
    case_path.write_text(json.dumps(_case()), encoding="utf-8")
    report_path = tmp_path / "report.json"
    plain_path = tmp_path / "plain.txt"
    plain_path.write_text(_PLAINTEXT + "\n", encoding="utf-8")

    created = _run_cli("case", "--case", case_path, "--out", report_path)
    assert created.returncode == 0, created.stdout + created.stderr
    assert (report_path.stat().st_mode & 0o777) == 0o600
    report = read_report(report_path)
    assert report["result"] == "found"
    assert "plaintext" not in report

    ok = _run_cli(
        "verify",
        "--report",
        report_path,
        "--plaintext-file",
        plain_path,
        "--format",
        "json",
    )
    assert ok.returncode == 0, ok.stdout + ok.stderr
    assert json.loads(ok.stdout)["ok"] is True

    wrong = _run_cli(
        "verify",
        "--report",
        report_path,
        "--plaintext",
        "wrong",
    )
    assert wrong.returncode == 1
    assert json.loads(wrong.stdout)["ok"] is False


def test_include_plaintext_flag(tmp_path: Path):
    case_path = tmp_path / "case.json"
    case_path.write_text(json.dumps(_case()), encoding="utf-8")
    report_path = tmp_path / "report.json"

    created = _run_cli(
        "case", "--case", case_path, "--out", report_path, "--include-plaintext"
    )
    assert created.returncode == 0, created.stderr
    report = read_report(report_path)
    assert report["plaintext"] == _PLAINTEXT

    verified = _run_cli("verify", "--report", report_path, "--plaintext", _PLAINTEXT)
    assert verified.returncode == 0, verified.stdout + verified.stderr
    assert json.loads(verified.stdout)["ok"] is True


def test_invalid_cases_exit_two(tmp_path: Path):
    base = _case()

    bad_target = dict(base, target_hash="00" * 31)
    _assert_case_cli_rejects(tmp_path, "bad-target.json", bad_target)

    bad_found_target = dict(base, target_hash="00" * 32)
    _assert_case_cli_rejects(tmp_path, "bad-found-target.json", bad_found_target)

    no_plain = dict(base, plaintext=None)
    _assert_case_cli_rejects(tmp_path, "no-plain.json", no_plain)

    negative = dict(base, candidate_count=-1)
    _assert_case_cli_rejects(tmp_path, "negative.json", negative)

    unknown = dict(base, candiate_count=4)
    _assert_case_cli_rejects(tmp_path, "unknown.json", unknown)

    not_found_plain = dict(_case(plaintext=None, found=False), plaintext="secret")
    _assert_case_cli_rejects(tmp_path, "nf-plain.json", not_found_plain)


def _assert_case_cli_rejects(tmp_path: Path, name: str, data: dict) -> None:
    case_path = tmp_path / name
    report_path = tmp_path / (name + ".json")
    case_path.write_text(json.dumps(data), encoding="utf-8")
    result = _run_cli("case", "--case", case_path, "--out", report_path)
    assert result.returncode == 2, (name, result.stdout, result.stderr)
    assert not report_path.exists()


def test_markdown_verification(tmp_path: Path):
    report_path = tmp_path / "report.json"
    report_path.write_text(
        json.dumps(build_report(case_from_dict(_case()), created_utc="2026-12-08T00:00:00Z")),
        encoding="utf-8",
    )
    result = _run_cli(
        "verify", "--report", report_path, "--plaintext", _PLAINTEXT, "--format", "md"
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "PASS" in result.stdout
    assert "manifest" in result.stdout.lower()


def test_demo_cli_json_only(tmp_path: Path):
    out = tmp_path / "demo"
    result = _run_cli("demo", "--out", out, "--format", "json")
    assert result.returncode == 0, result.stdout + result.stderr
    summary = json.loads((out / "demo_report.json").read_text(encoding="utf-8"))
    assert summary["ok"] is True
    assert not (out / "found_report.md").exists()


def test_demo_cli_fails_if_controls_are_wrong(monkeypatch, tmp_path: Path):
    import forensicreceipt.demo as demo

    original = demo.build_report

    def broken(*args, **kwargs):
        report = original(*args, **kwargs)
        if args[0].case_id == "demo-found-001":
            report["result"] = "not_found"
        return report

    monkeypatch.setattr(demo, "build_report", broken)
    assert demo.run_demo(tmp_path, fmt="json") == 1