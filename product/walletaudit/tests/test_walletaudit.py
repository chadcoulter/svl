"""Product-surface tests for WeakNonceAudit.

The measured claims are engineering checks from this repository: a synthetic
weak-nonce wallet is detected as at_risk, a full-nonce wallet is not, the default
report contains no private key, the key-file path requires explicit consent, and
the benchmark produces the expected rows.  These are not evidence about any real
wallet.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from walletaudit.core import (
    AuditError,
    audit,
    audit_parsed,
    compress_public_key,
    parse_signatures,
)
from walletaudit.demo import generate_case, run_demo

PRODUCT_DIR = Path(__file__).resolve().parents[1]


def _run_cli(*args: str | Path) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(PRODUCT_DIR)
    return subprocess.run(
        [sys.executable, "-m", "walletaudit", *map(str, args)],
        cwd=str(PRODUCT_DIR),
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


def _write_sigs(path: Path, sigs: list[dict[str, str]]) -> None:
    path.write_text(json.dumps(sigs, indent=2) + "\n", encoding="utf-8")


def test_demo_matrix_passes_and_has_no_private_key(tmp_path: Path):
    out = tmp_path / "demo"
    assert run_demo(out, fmt="both") == 0

    summary = json.loads((out / "demo_report.json").read_text(encoding="utf-8"))
    assert summary["ok"] is True
    assert [case["verdict"] for case in summary["cases"]] == [
        "at_risk",
        "no_recovery_observed",
    ]
    assert [case["signer_nonce_bits"] for case in summary["cases"]] == [240, 256]
    assert [case["signatures"] for case in summary["cases"]] == [20, 20]
    for name in ("weak_report.json", "full_report.json", "demo_report.json"):
        text = (out / name).read_text(encoding="utf-8")
        assert "private_key" not in text.lower()
    weak = json.loads((out / "weak_report.json").read_text(encoding="utf-8"))
    assert weak["key_emitted"] is False
    assert weak["key_file"] is None


def test_weak_control_is_at_risk():
    key, sigs = generate_case(nonce_bits=240, count=20, seed=7)
    report = audit(key, sigs, [240])
    assert report["verdict"] == "at_risk"
    assert report["results"][0]["status"] == "recovered"
    assert report["results"][0]["candidate_matches_public_key"] is True
    assert report["key_emitted"] is False
    assert "private_key" not in json.dumps(report).lower()


def test_full_nonce_control_is_not_detected():
    key, sigs = generate_case(nonce_bits=256, count=20, seed=8)
    report = audit(key, sigs, [224, 240])
    assert report["verdict"] == "no_recovery_observed"
    assert all(
        result["status"] == "no_recovery" for result in report["results"]
    )


def test_tampered_signature_is_not_at_risk():
    key, sigs = generate_case(nonce_bits=240, count=20, seed=9)
    sigs[0]["s"] = f"{int(sigs[0]['s'], 16) ^ 1:064x}"
    report = audit(key, sigs, [240])
    assert report["verdict"] != "at_risk"


def test_compressed_public_key_is_accepted():
    key, sigs = generate_case(nonce_bits=240, count=20, seed=10)
    compressed = compress_public_key(key)
    assert len(compressed) == 66
    assert compressed.startswith(("02", "03"))
    report = audit(compressed, sigs, [240])
    assert report["verdict"] == "at_risk"


def test_key_file_requires_consent_and_writes_0600(tmp_path: Path):
    key, sigs = generate_case(nonce_bits=240, count=20, seed=11)
    sig_path = tmp_path / "sigs.json"
    _write_sigs(sig_path, sigs)
    key_path = tmp_path / "recovered.key"
    report_path = tmp_path / "report.json"

    refused = _run_cli(
        "audit",
        "--public-key",
        key,
        "--signatures",
        sig_path,
        "--bounds",
        "240",
        "--emit-key-file",
        key_path,
        "--out",
        report_path,
    )
    assert refused.returncode == 2
    assert not key_path.exists()

    ok = _run_cli(
        "audit",
        "--public-key",
        key,
        "--signatures",
        sig_path,
        "--bounds",
        "240",
        "--emit-key-file",
        key_path,
        "--i-own-this-key",
        "--out",
        report_path,
    )
    assert ok.returncode == 0, ok.stdout + ok.stderr
    assert key_path.exists()
    assert (key_path.stat().st_mode & 0o777) == 0o600
    key_text = key_path.read_text(encoding="utf-8").strip()
    assert len(key_text) == 64
    report_text = report_path.read_text(encoding="utf-8")
    assert key_text not in report_text
    report = json.loads(report_text)
    assert report["verdict"] == "at_risk"
    assert report["key_emitted"] is True
    assert report["key_file"] == str(key_path)


def test_audit_parsed_matches_audit():
    key, sigs = generate_case(nonce_bits=240, count=20, seed=12)
    parsed = parse_signatures(sigs)
    from_raw = audit(key, sigs, [240])
    from_parsed = audit_parsed(key, parsed, [240])
    assert from_raw["verdict"] == from_parsed["verdict"] == "at_risk"
    assert from_raw["public_key_fingerprint"] == from_parsed["public_key_fingerprint"]


def test_invalid_inputs_exit_two(tmp_path: Path):
    key, sigs = generate_case(nonce_bits=240, count=20, seed=13)
    sig_path = tmp_path / "sigs.json"
    _write_sigs(sig_path, sigs)

    missing_key = _run_cli(
        "audit", "--signatures", sig_path, "--bounds", "240"
    )
    assert missing_key.returncode == 2
    assert json.loads(missing_key.stdout)["verdict"] == "INVALID_INPUT"

    bad = json.loads(json.dumps(sigs))
    bad[0]["r"] = 0
    bad_path = tmp_path / "bad.json"
    _write_sigs(bad_path, bad)
    invalid = _run_cli(
        "audit",
        "--public-key",
        key,
        "--signatures",
        bad_path,
        "--bounds",
        "240",
    )
    assert invalid.returncode == 2
    assert "r/s" in invalid.stdout


def test_fail_at_risk_exit_code(tmp_path: Path):
    key, sigs = generate_case(nonce_bits=240, count=20, seed=14)
    sig_path = tmp_path / "sigs.json"
    _write_sigs(sig_path, sigs)

    at_risk = _run_cli(
        "audit",
        "--public-key",
        key,
        "--signatures",
        sig_path,
        "--bounds",
        "240",
        "--fail-at-risk",
    )
    assert at_risk.returncode == 10

    full_key, full_sigs = generate_case(nonce_bits=256, count=20, seed=15)
    full_path = tmp_path / "full.json"
    _write_sigs(full_path, full_sigs)
    safe = _run_cli(
        "audit",
        "--public-key",
        full_key,
        "--signatures",
        full_path,
        "--bounds",
        "240,224",
        "--fail-at-risk",
    )
    assert safe.returncode == 0


def test_benchmark_rows(tmp_path: Path):
    out = tmp_path / "bench.jsonl"
    result = _run_cli(
        "benchmark",
        "--sigs",
        "20",
        "--nonce-bits",
        "240",
        "--bounds",
        "240",
        "--cases",
        "2",
        "--seed",
        "1",
        "--out",
        out,
    )
    assert result.returncode == 0, result.stderr
    rows = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines()]
    assert len(rows) == 2
    assert all(row["verdict"] == "at_risk" for row in rows)
    assert all(row["signer_nonce_bits"] == 240 for row in rows)


def test_cli_demo(tmp_path: Path):
    out = tmp_path / "demo"
    result = _run_cli("demo", "--out", out, "--format", "both")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "PASS" in result.stdout
    assert (out / "demo_report.json").is_file()
    assert (out / "weak_report.md").is_file()


def test_version_works_without_crypto_imports():
    result = _run_cli("--version")
    assert result.returncode == 0
    assert "walletaudit 0.1.0" in result.stdout


def test_audit_rejects_bad_bounds():
    key, sigs = generate_case(nonce_bits=240, count=20, seed=16)
    with pytest.raises(AuditError):
        audit(key, sigs, [0])
    with pytest.raises(AuditError):
        audit(key, sigs, [257])