"""Product-surface tests for BuildReceipt.

The measured claims are engineering checks from this repository, not market
evidence: a signed build verifies, a body-only source change is blocked, a
tampered artifact/interface/receipt is blocked, the wrong key is refused, and the
unsigned receipt is refused by default but accepted only with an explicit override.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from buildreceipt.constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION
from buildreceipt.core import (
    BuildError,
    build_source,
    report_to_markdown,
    verify_build_dir,
    write_build,
)
from buildreceipt.signing import (
    compute_receipt_sha256,
    generate_private_key,
    key_fingerprint,
    load_public_key,
    private_key_pem,
    public_key_pem,
    sign_receipt,
)

HERE = Path(__file__).resolve()
PRODUCT_DIR = HERE.parents[1]
REPO = HERE.parents[3]
EXAMPLE = PRODUCT_DIR / "buildreceipt" / "examples" / "lib.svl"
SOURCE = EXAMPLE.read_text(encoding="utf-8")


def _keys(tmp_path: Path):
    private_key = generate_private_key()
    private_path = tmp_path / "private.pem"
    public_path = tmp_path / "public.pem"
    private_path.write_text(private_key_pem(private_key), encoding="utf-8")
    public_path.write_text(public_key_pem(private_key.public_key()), encoding="utf-8")
    return private_key, private_path, public_path


def _write_build(tmp_path: Path, *, signed: bool = True, private_path: Path | None = None):
    receipt, artifacts = build_source(
        SOURCE,
        name="mathx",
        version="1.0.0",
        signing_key=str(private_path) if signed and private_path else None,
    )
    build_dir = tmp_path / "build"
    write_build(receipt, artifacts, build_dir, fmt="both", indent=2)
    return build_dir, receipt


def _copy_build(src: Path, dst: Path) -> Path:
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)
    return dst


def _verify(build_dir: Path, public_key: Path | None, **kwargs):
    return verify_build_dir(
        build_dir,
        public_key=str(public_key) if public_key else None,
        **kwargs,
    )


def _block_svl(monkeypatch):
    """Make any later `import svl` fail, to prove attestation-only needs no SVL."""
    for name in [name for name in list(sys.modules) if name == "svl" or name.startswith("svl.")]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.setitem(sys.modules, "svl", None)


class TestBuildAndVerify:
    def test_build_allow_and_receipt(self, tmp_path):
        private_key, private_path, public_path = _keys(tmp_path)
        build_dir, receipt = _write_build(tmp_path, private_path=private_path)

        assert receipt["schema"] == SCHEMA
        assert receipt["product"] == PRODUCT_NAME
        assert receipt["version"] == VERSION
        assert receipt["decision"] == "allow"
        assert receipt["verification"] == {"syntax": True, "theorem": True, "types": True}
        assert receipt["artifact"]["attested"] is True
        assert receipt["artifact"]["attestation_verified"] is True
        assert receipt["build"]["deterministic"] is True
        assert receipt["receipt_sha256"] == compute_receipt_sha256(receipt)
        assert receipt["signature"]["key_fingerprint"] == key_fingerprint(
            load_public_key(public_path)
        )

        for name in (
            "source.svl",
            "source.svli",
            "module.wasm",
            "module.wat",
            "build_receipt.json",
            "build_receipt.md",
        ):
            assert (build_dir / name).is_file(), name

        result = _verify(build_dir, public_path)
        assert result["decision"] == "allow"
        assert result["exit_code"] == 0
        assert result["ok"] is True
        assert result["warning"] is False
        assert all(check["ok"] for check in result["checks"])
        assert result["verified_with_key"] == receipt["signature"]["key_fingerprint"]

    def test_verify_attestation_only_without_svl(self, tmp_path, monkeypatch):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)

        _block_svl(monkeypatch)
        result = verify_build_dir(
            build_dir, public_key=public_path, mode="attestation_only"
        )
        assert result["decision"] == "allow_attestation_only"
        assert result["mode"] == "attestation_only"
        assert result["exit_code"] == 0
        assert all(check["ok"] for check in result["checks"])
        names = {check["name"] for check in result["checks"]}
        assert {
            "source_hash",
            "source_size",
            "interface_hash",
            "artifact_hash",
            "wat_hash",
            "deterministic",
        } <= names

    @pytest.mark.parametrize(
        "filename,mutate",
        (
            ("module.wasm", lambda path: path.write_bytes(path.read_bytes() + b"\0")),
            ("source.svl", lambda path: path.write_text(path.read_text() + "\n")),
        ),
    )
    def test_attestation_only_rejects_tamper(self, tmp_path, monkeypatch, filename, mutate):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        mutate(build_dir / filename)

        _block_svl(monkeypatch)
        result = verify_build_dir(
            build_dir, public_key=public_path, mode="attestation_only"
        )
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        failed = {check["name"] for check in result["checks"] if not check["ok"]}
        assert ({"artifact_hash"} if filename == "module.wasm" else {"source_hash"}) <= failed

    def test_verify_rejects_missing_public_key(self, tmp_path):
        _, private_path, _ = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        result = verify_build_dir(build_dir)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        assert any(
            check["name"] == "signature" and not check["ok"]
            for check in result["checks"]
        )

    def test_unsigned_refused_by_default_and_allowed_explicitly(self, tmp_path):
        _, _, public_path = _keys(tmp_path)
        build_dir, receipt = _write_build(tmp_path, signed=False)
        assert receipt["signature"] is None
        assert receipt["decision"] == "allow_unsigned"

        refused = _verify(build_dir, public_path)
        assert refused["decision"] == "block"
        assert refused["exit_code"] == 1
        assert any(
            check["name"] == "signature" and not check["ok"]
            for check in refused["checks"]
        )

        allowed = _verify(build_dir, public_path, allow_unsigned=True)
        assert allowed["decision"] == "allow_unsigned"
        assert allowed["exit_code"] == 0

    def test_deterministic_builds(self, tmp_path):
        _, private_path, _ = _keys(tmp_path)
        first, first_artifacts = build_source(
            SOURCE,
            name="mathx",
            version="1.0.0",
            signing_key=str(private_path),
        )
        second, second_artifacts = build_source(
            SOURCE,
            name="mathx",
            version="1.0.0",
            signing_key=str(private_path),
        )
        assert first_artifacts["attested_binary"] == second_artifacts["attested_binary"]
        assert first["artifact"]["sha256"] == second["artifact"]["sha256"]
        assert first["ast"]["ast_sha256"] == second["ast"]["ast_sha256"]
        assert first["build"]["deterministic"] is True

    def test_markdown_report(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        result = _verify(build_dir, public_path)
        markdown = report_to_markdown(result)
        assert "ALLOW" in markdown
        assert "## Checks" in markdown
        assert "## Limitations" in markdown
        assert "Single-file SVL build unit" in markdown


class TestTamperNegativeControls:
    def test_source_body_change_blocks(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        tampered = _copy_build(build_dir, tmp_path / "tamper-source")
        source = tampered / "source.svl"
        source.write_text(
            source.read_text(encoding="utf-8").replace("return a + b", "return a - b"),
            encoding="utf-8",
        )
        result = _verify(tampered, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        failed = {check["name"] for check in result["checks"] if not check["ok"]}
        assert {"source_hash", "rebuild"} <= failed
        assert result["receipt"]["package"]["name"] == "mathx"

    def test_interface_change_blocks(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        tampered = _copy_build(build_dir, tmp_path / "tamper-interface")
        interface_path = tampered / "source.svli"
        interface = json.loads(interface_path.read_text(encoding="utf-8"))
        interface["functions"]["add"]["return"] = "string"
        interface_path.write_text(
            json.dumps(interface, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        result = _verify(tampered, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        failed = {check["name"] for check in result["checks"] if not check["ok"]}
        assert "interface_surface" in failed or "interface_hash" in failed

    def test_artifact_tamper_blocks(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        tampered = _copy_build(build_dir, tmp_path / "tamper-artifact")
        artifact = tampered / "module.wasm"
        data = bytearray(artifact.read_bytes())
        # Flip a byte inside the WASM code section so the canonical content hash,
        # the embedded svl.attest section, and the rebuild all see a real change.
        from svl.attest import _iter_sections

        for sid, _payload, start, _end in _iter_sections(bytes(data)):
            if sid == 10:  # code section
                data[start] ^= 0x01
                break
        else:
            raise AssertionError("test artifact has no WASM code section")
        artifact.write_bytes(data)
        result = _verify(tampered, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        failed = {check["name"] for check in result["checks"] if not check["ok"]}
        assert {
            "artifact_hash",
            "attestation",
            "artifact_content_hash",
            "wat_roundtrip",
        } <= failed

    def test_receipt_tamper_blocks(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        tampered = _copy_build(build_dir, tmp_path / "tamper-receipt")
        receipt_path = tampered / "build_receipt.json"
        receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
        receipt["package"]["version"] = "9.9.9"
        receipt_path.write_text(
            json.dumps(receipt, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        result = _verify(tampered, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        assert any(
            check["name"] == "signature" and not check["ok"]
            for check in result["checks"]
        )

    def test_wrong_key_blocks(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        other_key = generate_private_key()
        other_public = tmp_path / "other.pem"
        other_public.write_text(public_key_pem(other_key.public_key()), encoding="utf-8")
        result = _verify(build_dir, other_public)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        assert any(
            check["name"] == "signature" and not check["ok"]
            for check in result["checks"]
        )

    def test_missing_artifact_blocks(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        (build_dir / "module.wasm").unlink()
        result = _verify(build_dir, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        assert any("module.wasm" in error for error in result["errors"])

    def test_missing_receipt_blocks(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        (build_dir / "build_receipt.json").unlink()
        result = _verify(build_dir, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1

    def test_malformed_receipt_is_invalid(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir, _ = _write_build(tmp_path, private_path=private_path)
        (build_dir / "build_receipt.json").write_text("{not json", encoding="utf-8")
        result = _verify(build_dir, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 2

    def test_bad_signed_schema_blocks(self, tmp_path):
        private_key, private_path, public_path = _keys(tmp_path)
        build_dir, receipt = _write_build(tmp_path, private_path=private_path)
        receipt["schema"] = "not/buildreceipt"
        receipt = sign_receipt(receipt, private_key)
        (build_dir / "build_receipt.json").write_text(
            json.dumps(receipt, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        result = _verify(build_dir, public_path)
        assert result["decision"] == "block"
        assert result["exit_code"] == 1
        assert any(
            check["name"] == "schema" and not check["ok"]
            for check in result["checks"]
        )

    def test_build_error_is_machine_readable(self, tmp_path):
        bad = tmp_path / "bad.svl"
        bad.write_text("this is not SVL\n", encoding="utf-8")
        with pytest.raises(BuildError) as excinfo:
            build_source(
                bad.read_text(encoding="utf-8"),
                name="bad",
                version="1.0.0",
            )
        assert excinfo.value.exit_code == 2
        assert "source parse/interface failed" in str(excinfo.value)


class TestCli:
    def _env(self):
        env = os.environ.copy()
        env["PYTHONPATH"] = os.pathsep.join(
            str(path) for path in (PRODUCT_DIR, REPO) if path
        )
        return env

    def _run(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "-m", "buildreceipt", *args],
            cwd=str(REPO),
            env=self._env(),
            text=True,
            capture_output=True,
            check=False,
        )

    def test_version_help_without_svl(self, tmp_path):
        env = os.environ.copy()
        env["PYTHONPATH"] = str(PRODUCT_DIR)
        result = subprocess.run(
            [sys.executable, "-S", "-m", "buildreceipt", "--version"],
            cwd=str(tmp_path),
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )
        assert result.returncode == 0
        assert f"buildreceipt {VERSION}" in result.stdout
        help_result = subprocess.run(
            [sys.executable, "-S", "-m", "buildreceipt", "--help"],
            cwd=str(tmp_path),
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )
        assert help_result.returncode == 0
        assert "{build,verify,demo}" in help_result.stdout

    def test_cli_build_verify_roundtrip(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir = tmp_path / "cli-build"
        build_result = self._run(
            "build",
            str(EXAMPLE),
            "--name",
            "cli-math",
            "--version",
            "2.0.0",
            "--out",
            str(build_dir),
            "--signing-key",
            str(private_path),
            "--format",
            "both",
        )
        assert build_result.returncode == 0, build_result.stderr
        assert "ALLOW" in build_result.stdout
        assert (build_dir / "build_receipt.json").is_file()

        verify_out = tmp_path / "verify.json"
        verify_result = self._run(
            "verify",
            str(build_dir),
            "--public-key",
            str(public_path),
            "--format",
            "json",
            "--out",
            str(verify_out),
        )
        assert verify_result.returncode == 0, verify_result.stdout + verify_result.stderr
        report = json.loads(verify_out.read_text(encoding="utf-8"))
        assert report["decision"] == "allow"
        assert report["exit_code"] == 0
        assert all(check["ok"] for check in report["checks"])

    def test_cli_attestation_only_without_svl(self, tmp_path):
        _, private_path, public_path = _keys(tmp_path)
        build_dir = tmp_path / "attest-build"
        build_result = self._run(
            "build",
            str(EXAMPLE),
            "--name",
            "attest-only",
            "--version",
            "1.0.0",
            "--out",
            str(build_dir),
            "--signing-key",
            str(private_path),
            "--format",
            "json",
        )
        assert build_result.returncode == 0, build_result.stderr

        env = os.environ.copy()
        env["PYTHONPATH"] = str(PRODUCT_DIR)  # no repository root, so no svl
        result = subprocess.run(
            [
                sys.executable,
                "-m",
                "buildreceipt",
                "verify",
                str(build_dir),
                "--public-key",
                str(public_path),
                "--mode",
                "attestation-only",
            ],
            cwd=str(tmp_path),
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        report = json.loads(result.stdout)
        assert report["decision"] == "allow_attestation_only"
        assert report["mode"] == "attestation_only"
        assert all(check["ok"] for check in report["checks"])

        full = subprocess.run(
            [
                sys.executable,
                "-m",
                "buildreceipt",
                "verify",
                str(build_dir),
                "--public-key",
                str(public_path),
                "--mode",
                "full",
            ],
            cwd=str(tmp_path),
            env=env,
            text=True,
            capture_output=True,
            check=False,
        )
        assert full.returncode == 2
        assert json.loads(full.stdout)["verdict"] == "RUNTIME_MISSING"

    def test_cli_unsigned_and_allow_unsigned(self, tmp_path):
        _, _, public_path = _keys(tmp_path)
        build_dir = tmp_path / "unsigned-build"
        build_result = self._run(
            "build",
            str(EXAMPLE),
            "--name",
            "unsigned",
            "--version",
            "1.0.0",
            "--out",
            str(build_dir),
        )
        assert build_result.returncode == 0, build_result.stderr
        assert "unsigned receipt" in build_result.stderr

        refused = self._run(
            "verify",
            str(build_dir),
            "--public-key",
            str(public_path),
        )
        assert refused.returncode == 1
        assert json.loads(refused.stdout)["decision"] == "block"

        allowed = self._run(
            "verify",
            str(build_dir),
            "--public-key",
            str(public_path),
            "--allow-unsigned",
        )
        assert allowed.returncode == 0
        assert json.loads(allowed.stdout)["decision"] == "allow_unsigned"

    def test_cli_invalid_source_exit_two(self, tmp_path):
        bad = tmp_path / "bad.svl"
        bad.write_text("not svl\n", encoding="utf-8")
        result = self._run(
            "build",
            str(bad),
            "--name",
            "bad",
            "--out",
            str(tmp_path / "bad-build"),
        )
        assert result.returncode == 2
        report = json.loads(result.stdout)
        assert report["verdict"] == "BUILD_ERROR"
        assert report["exit_code"] == 2

    def test_cli_demo_matrix(self, tmp_path):
        demo_dir = tmp_path / "demo"
        result = self._run("demo", "--out", str(demo_dir), "--format", "json")
        assert result.returncode == 0, result.stdout + result.stderr
        assert "allow/block matrix" in result.stdout
        assert "case_count" in result.stdout
        report = json.loads((demo_dir / "demo_report.json").read_text(encoding="utf-8"))
        assert report["ok"] is True
        assert report["case_count"] == 7
        assert all(case["ok"] for case in report["cases"])

    def test_demo_api(self, tmp_path):
        from buildreceipt.demo import run_demo

        demo_dir = tmp_path / "api-demo"
        assert run_demo(demo_dir, fmt="both", indent=2) == 0
        report = json.loads((demo_dir / "demo_report.json").read_text(encoding="utf-8"))
        assert report["ok"] is True
        assert (demo_dir / "public.pem").is_file()
        assert (demo_dir / "build" / "build_receipt.json").is_file()