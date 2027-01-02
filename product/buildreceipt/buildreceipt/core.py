"""BuildReceipt product API.

BuildReceipt takes one SVL source file, builds an attested WASM artifact twice to
prove determinism, runs the SVL syntax/type/theorem layers, and writes a signed
receipt bound to the source, interface, artifact, and rebuild hashes.  Verification
re-reads the build directory, checks the signature and every hash, re-runs the
verification layers, and recompiles the source before deciding.

The product is deliberately narrow:

* single-file SVL build units.  Imports are not resolved in v0.1.0.
* it is a build attestation, not a behavior gate.  It does not execute the program
  or compare patched/base behavior; that is MergeGate's job.
* signing is optional at build time, but an unsigned receipt is not trusted by
  :func:`verify_build_dir` unless the caller explicitly allows it.
"""

from __future__ import annotations

import hashlib
import json
import platform
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION, ProductError
from .signing import (
    compute_receipt_sha256,
    key_fingerprint,
    load_private_key,
    load_public_key,
    sign_receipt,
    verify_receipt_signature,
)

_SCOPE = (
    "Single-file SVL build unit. BuildReceipt attests reproducible source/interface/artifact "
    "hashes and the SVL verification layers. It is not an equivalence proof, not a "
    "differential execution, and not a general build-system attestation."
)

_ATTESTATION_ONLY_SCOPE = (
    "Single-file SVL build unit. Attestation-only mode checks the receipt signature and "
    "the source/interface/artifact/WAT hashes against the signed receipt. It does not "
    "re-parse the source, verify the embedded attestation or interface surface, assemble "
    "WAT, rebuild, or run SVL verification layers."
)


class BuildError(ProductError):
    """A build-time error with the exit code the CLI should use."""

    def __init__(self, message: str, exit_code: int = 2) -> None:
        super().__init__(message)
        self.exit_code = exit_code


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_text(text: str) -> str:
    return _sha256_bytes(text.encode("utf-8"))


def _json_bytes(value: Any, indent: int = 2) -> bytes:
    return (json.dumps(value, indent=indent, sort_keys=True) + "\n").encode("utf-8")


def _compile_attested(source: str):
    from svl.attest import compile_attested

    return compile_attested(source, strict=True)


def _content_hash(binary: bytes) -> str:
    from svl.attest import content_hash

    return content_hash(binary)


def _verify_attestation(binary: bytes):
    from svl.attest import verify_attestation

    return verify_attestation(binary)


def _verify_interface(source: str, interface: dict[str, Any]) -> list[str]:
    from svl.interface import verify_against_interface

    return verify_against_interface(source, interface)


def _verification_layers(source: str) -> dict[str, bool]:
    """Run the same three layers the SVL package manager uses for a package."""
    from svl.syntax_layer import SyntaxVerificationConfig, verify_syntax
    from svl.theorem_layer import TheoremVerificationConfig, verify_theorem_layer
    from svl.type_layer import TypeVerificationConfig, verify_type

    syntax_config = SyntaxVerificationConfig(
        verify_golden_refs=False, run_mutation_tests=False
    )
    type_config = TypeVerificationConfig(verify_golden_refs=False)
    theorem_config = TheoremVerificationConfig(
        verify_syntax_first=True,
        verify_types_first=True,
        verify_golden_refs=False,
    )

    syntax_result = verify_syntax(source, syntax_config)
    type_result = verify_type(source, type_config)
    theorem_result = verify_theorem_layer(source, theorem_config)
    return {
        "syntax": bool(syntax_result.passed),
        "types": bool(
            syntax_result.passed
            and type_result.mod5_consistency
            and type_result.z2_consistency
        ),
        "theorem": bool(theorem_result.passed),
    }


def build_source(
    source: str,
    *,
    name: str,
    version: str,
    signing_key: str | bytes | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build a receipt and its artifacts in memory.

    Returns ``(receipt, artifacts)``.  Raises :class:`BuildError` when the source is
    invalid, the build is not reproducible, or the syntax/type layers fail.  A theorem
    failure is recorded and produces a warning decision.

    ``signing_key`` may be a path to an unencrypted RSA private key PEM or the PEM
    bytes.  When it is omitted the receipt is unsigned; :func:`verify_build_dir`
    refuses an unsigned receipt unless :func:`verify_build_dir` is called with
    ``allow_unsigned=True``.
    """
    from svl import __version__ as svl_version
    from svl.interface import generate_interface

    if not isinstance(source, str) or not source.strip():
        raise BuildError("source must be a non-empty string", 2)
    if not isinstance(name, str) or not name.strip():
        raise BuildError("name must be a non-empty string", 2)
    if not isinstance(version, str) or not version.strip():
        raise BuildError("version must be a non-empty string", 2)

    source_bytes = source.encode("utf-8")
    source_hash = _sha256_bytes(source_bytes)

    try:
        interface = generate_interface(source)
        interface_problems = _verify_interface(source, interface)
    except Exception as exc:  # noqa: BLE001 - invalid input is a build error, not a traceback
        raise BuildError(
            f"source parse/interface failed: {type(exc).__name__}: {exc}", 2
        ) from exc
    if interface_problems:
        raise BuildError(
            "generated interface does not match the source: " + "; ".join(interface_problems),
            2,
        )
    interface_text = json.dumps(interface, indent=2, sort_keys=True) + "\n"
    interface_hash = _sha256_text(interface_text)

    try:
        first_wat, first_binary, first_payload = _compile_attested(source)
        second_wat, second_binary, second_payload = _compile_attested(source)
    except Exception as exc:  # noqa: BLE001 - the CLI turns this into a build error
        raise BuildError(f"compile/attest failed: {type(exc).__name__}: {exc}", 2) from exc

    if first_binary != second_binary or first_payload != second_payload:
        raise BuildError("build is not deterministic across two attestations", 1)

    attestation_ok, attestation_details = _verify_attestation(first_binary)
    if not attestation_ok:
        raise BuildError(
            "attested artifact failed self-verification: "
            f"{attestation_details.get('error', 'unknown error')}",
            1,
        )
    if _content_hash(first_binary) != first_payload.get("content_sha256"):
        raise BuildError("attestation content hash does not match the artifact", 1)
    if first_payload.get("source_sha256") != source_hash:
        raise BuildError("attestation source hash does not match the source", 1)

    verification = _verification_layers(source)
    if not verification["syntax"] or not verification["types"]:
        raise BuildError(
            "build verification failed: "
            f"syntax={verification['syntax']} types={verification['types']}",
            1,
        )

    all_verified = all(verification.values())
    signed = signing_key is not None
    if signed:
        decision = "allow" if all_verified else "allow_with_warning"
    else:
        decision = "allow_unsigned" if all_verified else "allow_with_warning_unsigned"

    built_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    receipt: dict[str, Any] = {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "built_at_utc": built_at,
        "decision": decision,
        "package": {"name": name, "version": version},
        "source": {
            "path": "source.svl",
            "sha256": source_hash,
            "bytes": len(source_bytes),
        },
        "interface": {
            "path": "source.svli",
            "sha256": interface_hash,
            "source_hash": interface["source_hash"],
            "functions": len(interface.get("functions", {})),
            "structs": len(interface.get("structs", {})),
            "consts": len(interface.get("consts", {})),
        },
        "artifact": {
            "path": "module.wasm",
            "format": "wasm-binary",
            "sha256": _sha256_bytes(first_binary),
            "content_sha256": first_payload["content_sha256"],
            "bytes": len(first_binary),
            "attested": True,
            "attestation_verified": True,
            "wat_path": "module.wat",
            "wat_sha256": _sha256_text(first_wat),
            "wat_bytes": len(first_wat.encode("utf-8")),
        },
        "ast": {
            "ast_sha256": first_payload["ast_sha256"],
            "gate231": list(first_payload["gate231"]),
            "source_sha256": first_payload["source_sha256"],
        },
        "build": {
            "deterministic": True,
            "compile_runs": 2,
            "compiler": f"svl {svl_version}",
            "python": platform.python_version(),
            "tool": f"{PRODUCT_NAME} {VERSION}",
        },
        "verification": verification,
        "scope": _SCOPE,
        "limitations": list(LIMITS),
        "signer": None,
        "signature": None,
        "receipt_sha256": None,
    }

    if signed:
        private_key = load_private_key(signing_key)
        receipt = sign_receipt(receipt, private_key)
    else:
        receipt["receipt_sha256"] = compute_receipt_sha256(receipt)

    artifacts = {
        "source": source,
        "interface": interface,
        "interface_text": interface_text,
        "attested_wat": first_wat,
        "attested_binary": first_binary,
        "verification": verification,
        "deterministic": True,
        "compile_runs": 2,
    }
    return receipt, artifacts


def write_build(
    receipt: dict[str, Any],
    artifacts: dict[str, Any],
    out_dir: str | Path,
    *,
    fmt: str = "both",
    indent: int = 2,
    force: bool = False,
) -> list[Path]:
    """Write a build directory: source, interface, attested WASM/WAT, receipt."""
    out = Path(out_dir)
    if out.exists() and any(out.iterdir()) and not force:
        raise ProductError(f"output directory is not empty: {out} (use --force to replace it)")
    try:
        out.mkdir(parents=True, exist_ok=True)
        (out / "source.svl").write_text(artifacts["source"], encoding="utf-8")
        (out / "source.svli").write_text(artifacts["interface_text"], encoding="utf-8")
        (out / "module.wasm").write_bytes(artifacts["attested_binary"])
        (out / "module.wat").write_text(artifacts["attested_wat"], encoding="utf-8")
        (out / "build_receipt.json").write_bytes(
            _json_bytes(receipt, indent=indent)
        )
        written = [
            out / "source.svl",
            out / "source.svli",
            out / "module.wasm",
            out / "module.wat",
            out / "build_receipt.json",
        ]
        if fmt in ("md", "both"):
            md_path = out / "build_receipt.md"
            md_path.write_text(report_to_markdown(receipt), encoding="utf-8")
            written.append(md_path)
        return written
    except OSError as exc:
        raise ProductError(f"could not write build directory {out}: {exc}") from exc


def _base_result(
    *,
    decision: str,
    exit_code: int,
    reason: str,
    receipt: dict[str, Any] | None = None,
    checks: list[dict[str, Any]] | None = None,
    errors: list[str] | None = None,
    build_dir: str | Path | None = None,
    verified_with_key: str | None = None,
    mode: str = "full",
) -> dict[str, Any]:
    return {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "decision": decision,
        "ok": decision.startswith("allow"),
        "warning": "warning" in decision,
        "exit_code": exit_code,
        "reason": reason,
        "build_dir": str(build_dir) if build_dir is not None else None,
        "receipt": receipt,
        "checks": checks or [],
        "errors": errors or [],
        "verified_with_key": verified_with_key,
        "mode": mode,
        "scope": _SCOPE if mode == "full" else _ATTESTATION_ONLY_SCOPE,
        "limitations": list(LIMITS),
    }


def _read_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as fh:
        value = json.load(fh)
    if not isinstance(value, dict):
        raise ValueError("receipt is not a JSON object")
    return value


def _attestation_only_checks(
    root: Path,
    receipt: dict[str, Any],
    add,
) -> bool:
    """Check the facts that do not require the SVL toolchain or wasmtime.

    These are the signed receipt's binding facts: the four build files exist, the
    source/interface/artifact/WAT hashes and the source size match the receipt, and
    the build is marked deterministic.  It deliberately does not re-parse the
    source, verify the embedded attestation, assemble WAT, rebuild, or run the
    SVL layers; those are full-mode checks.
    """
    ok = True
    required = (
        ("source", "source.svl"),
        ("interface", "source.svli"),
        ("artifact", "module.wasm"),
        ("wat", "module.wat"),
    )
    for label, filename in required:
        path = root / filename
        present = path.is_file()
        if not add(f"{label}_present", present, f"missing {filename}" if not present else f"{filename} present"):
            ok = False
    if not ok:
        return False

    source_path = root / "source.svl"
    interface_path = root / "source.svli"
    artifact_path = root / "module.wasm"
    wat_path = root / "module.wat"
    try:
        source = source_path.read_text(encoding="utf-8")
        source_hash = _sha256_text(source)
        if not add(
            "source_hash",
            source_hash == receipt.get("source", {}).get("sha256", ""),
            f"source sha256 {source_hash[:16]}... receipt "
            f"{str(receipt.get('source', {}).get('sha256', ''))[:16]}...",
        ):
            ok = False
        if not add(
            "source_size",
            source_path.stat().st_size == receipt.get("source", {}).get("bytes"),
            f"source bytes {source_path.stat().st_size} receipt "
            f"{receipt.get('source', {}).get('bytes')}",
        ):
            ok = False

        interface_text = interface_path.read_text(encoding="utf-8")
        interface_hash = _sha256_text(interface_text)
        if not add(
            "interface_hash",
            interface_hash == receipt.get("interface", {}).get("sha256", ""),
            f"interface sha256 {interface_hash[:16]}... receipt "
            f"{str(receipt.get('interface', {}).get('sha256', ''))[:16]}...",
        ):
            ok = False

        binary = artifact_path.read_bytes()
        artifact_hash = _sha256_bytes(binary)
        if not add(
            "artifact_hash",
            artifact_hash == receipt.get("artifact", {}).get("sha256", ""),
            f"artifact sha256 {artifact_hash[:16]}... receipt "
            f"{str(receipt.get('artifact', {}).get('sha256', ''))[:16]}...",
        ):
            ok = False

        wat_text = wat_path.read_text(encoding="utf-8")
        wat_hash = _sha256_text(wat_text)
        if not add(
            "wat_hash",
            wat_hash == receipt.get("artifact", {}).get("wat_sha256", ""),
            f"wat sha256 {wat_hash[:16]}... receipt "
            f"{str(receipt.get('artifact', {}).get('wat_sha256', ''))[:16]}...",
        ):
            ok = False

        if not add(
            "deterministic",
            receipt.get("build", {}).get("deterministic") is True,
            f"deterministic flag: {receipt.get('build', {}).get('deterministic')}",
        ):
            ok = False
    except (OSError, UnicodeError) as exc:
        if not add("attestation_only_read", False, str(exc)):
            ok = False
    return ok


def verify_build_dir(
    build_dir: str | Path,
    *,
    public_key: str | bytes | Path | None = None,
    allow_unsigned: bool = False,
    mode: str = "full",
) -> dict[str, Any]:
    """Verify a BuildReceipt build directory.

    Returns a result dict with ``decision`` (``allow``, ``allow_with_warning``,
    ``allow_unsigned``, ``allow_with_warning_unsigned``, ``allow_attestation_only``,
    or ``block``), ``checks``, ``errors``, and the parsed ``receipt``.  Exit codes
    are 0 for allow, 1 for block, 2 for invalid input/malformed receipt.

    ``mode="attestation_only"`` checks the signature and the source/interface/
    artifact/WAT hashes without importing SVL or wasmtime.  It is for a verifier
    that only receives the receipt and files; it does not rebuild or check the
    embedded attestation or the SVL layers.  Full mode is the default.
    """
    root = Path(build_dir)
    if mode not in {"full", "attestation_only"}:
        return _base_result(
            decision="block",
            exit_code=2,
            reason=f"unknown verify mode: {mode!r}",
            mode="error",
        )
    checks: list[dict[str, Any]] = []
    errors: list[str] = []
    receipt: dict[str, Any] | None = None

    def add(name: str, ok: bool, detail: str = "") -> bool:
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
        if not ok:
            errors.append(detail or name)
        return bool(ok)

    if not root.is_dir():
        return _base_result(
            decision="block",
            exit_code=2,
            reason=f"build directory not found: {root}",
            checks=checks,
            errors=[f"build directory not found: {root}"],
            build_dir=root,
        )

    receipt_path = root / "build_receipt.json"
    if not receipt_path.is_file():
        return _base_result(
            decision="block",
            exit_code=1,
            reason="build_receipt.json is missing",
            build_dir=root,
            checks=checks,
            errors=["build_receipt.json is missing"],
        )
    try:
        receipt = _read_json(receipt_path)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        return _base_result(
            decision="block",
            exit_code=2,
            reason=f"could not read build_receipt.json: {type(exc).__name__}: {exc}",
            build_dir=root,
            checks=checks,
            errors=[f"could not read build_receipt.json: {type(exc).__name__}: {exc}"],
        )

    if not add("schema", receipt.get("schema") == SCHEMA, f"schema={receipt.get('schema')!r}"):
        return _base_result(
            decision="block",
            exit_code=1,
            reason="receipt schema mismatch",
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
        )
    if not add("product", receipt.get("product") == PRODUCT_NAME, f"product={receipt.get('product')!r}"):
        return _base_result(
            decision="block",
            exit_code=1,
            reason="receipt product mismatch",
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
        )

    unsigned = receipt.get("signature") is None
    verified_with_key: str | None = None
    if unsigned:
        if not allow_unsigned:
            add(
                "signature",
                False,
                "receipt is unsigned; supply --public-key or --allow-unsigned",
            )
            return _base_result(
                decision="block",
                exit_code=1,
                reason="unsigned receipt refused by default",
                receipt=receipt,
                checks=checks,
                errors=errors,
                build_dir=root,
            )
        add("signature", True, "unsigned receipt accepted explicitly")
    else:
        if public_key is None:
            add("signature", False, "receipt is signed but no --public-key was supplied")
            return _base_result(
                decision="block",
                exit_code=1,
                reason="signed receipt requires a public key",
                receipt=receipt,
                checks=checks,
                errors=errors,
                build_dir=root,
            )
        try:
            public_key_obj = load_public_key(public_key)
        except ProductError as exc:
            add("signature", False, str(exc))
            return _base_result(
                decision="block",
                exit_code=2,
                reason=f"could not load public key: {exc}",
                receipt=receipt,
                checks=checks,
                errors=errors,
                build_dir=root,
            )
        verified_with_key = key_fingerprint(public_key_obj)
        ok, detail = verify_receipt_signature(receipt, public_key_obj)
        if not add("signature", ok, detail):
            return _base_result(
                decision="block",
                exit_code=1,
                reason="receipt signature or digest check failed",
                receipt=receipt,
                checks=checks,
                errors=errors,
                build_dir=root,
                verified_with_key=verified_with_key,
            )

    receipt_decision = receipt.get("decision")
    if receipt_decision not in {
        "allow",
        "allow_with_warning",
        "allow_unsigned",
        "allow_with_warning_unsigned",
    }:
        add("receipt_decision", False, f"unsupported decision: {receipt_decision!r}")
        return _base_result(
            decision="block",
            exit_code=1,
            reason="receipt has an unsupported decision",
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
            verified_with_key=verified_with_key,
        )

    if mode == "attestation_only":
        if not _attestation_only_checks(root, receipt, add):
            return _base_result(
                decision="block",
                exit_code=1,
                reason=(
                    "attestation-only verification failed: "
                    + "; ".join(errors[-3:])
                ),
                receipt=receipt,
                checks=checks,
                errors=errors,
                build_dir=root,
                verified_with_key=verified_with_key,
                mode="attestation_only",
            )
        decision = (
            "allow_attestation_only_unsigned" if unsigned else "allow_attestation_only"
        )
        return _base_result(
            decision=decision,
            exit_code=0,
            reason=(
                "attestation-only: signature and file hashes match; SVL interface/"
                "attestation/WAT/rebuild/layers not checked"
            ),
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
            verified_with_key=verified_with_key,
            mode="attestation_only",
        )

    source_path = root / "source.svl"
    interface_path = root / "source.svli"
    wasm_path = root / "module.wasm"
    wat_path = root / "module.wat"
    for label, path in (
        ("source", source_path),
        ("interface", interface_path),
        ("artifact", wasm_path),
        ("wat", wat_path),
    ):
        if not path.is_file():
            add(f"{label}_present", False, f"missing {path.name}")
            return _base_result(
                decision="block",
                exit_code=1,
                reason=f"required build file is missing: {path.name}",
                receipt=receipt,
                checks=checks,
                errors=errors,
                build_dir=root,
                verified_with_key=verified_with_key,
            )

    try:
        source = source_path.read_text(encoding="utf-8")
        source_hash = _sha256_text(source)
        receipt_source = receipt.get("source", {}).get("sha256", "")
        add(
            "source_hash",
            source_hash == receipt_source,
            f"source sha256 {source_hash[:16]}... receipt {receipt_source[:16]}...",
        )
        source_bytes = source_path.read_bytes()
        add(
            "source_size",
            len(source_bytes) == receipt.get("source", {}).get("bytes"),
            f"source bytes {len(source_bytes)} receipt {receipt.get('source', {}).get('bytes')}",
        )
    except (OSError, UnicodeError) as exc:
        add("source_read", False, str(exc))
        return _base_result(
            decision="block",
            exit_code=1,
            reason="could not read source",
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
            verified_with_key=verified_with_key,
        )

    interface: dict[str, Any]
    try:
        interface_text = interface_path.read_text(encoding="utf-8")
        interface = json.loads(interface_text)
        interface_hash_actual = _sha256_text(interface_text)
        interface_hash_expected = receipt.get("interface", {}).get("sha256", "")
        add(
            "interface_hash",
            interface_hash_actual == interface_hash_expected,
            f"interface sha256 {interface_hash_actual[:16]}... receipt {interface_hash_expected[:16]}...",
        )
        interface_problems = _verify_interface(source, interface)
        add(
            "interface_surface",
            not interface_problems,
            "interface matches source"
            if not interface_problems
            else "; ".join(interface_problems),
        )
        interface_source_hash = interface.get("source_hash")
        add(
            "interface_source_hash",
            interface_source_hash == source_hash,
            f"interface source_hash {str(interface_source_hash)[:16]}... source {source_hash[:16]}...",
        )
    except (OSError, UnicodeError, ValueError) as exc:
        add("interface_read", False, str(exc))
        return _base_result(
            decision="block",
            exit_code=1,
            reason="could not read/parse interface",
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
            verified_with_key=verified_with_key,
        )

    try:
        binary = wasm_path.read_bytes()
        artifact_hash = _sha256_bytes(binary)
        artifact_hash_expected = receipt.get("artifact", {}).get("sha256", "")
        add(
            "artifact_hash",
            artifact_hash == artifact_hash_expected,
            f"artifact sha256 {artifact_hash[:16]}... receipt {artifact_hash_expected[:16]}...",
        )
        attested_ok, attestation_details = _verify_attestation(binary)
        add(
            "attestation",
            attested_ok,
            "svl.attest verifies"
            if attested_ok
            else str(attestation_details.get("error", "attestation failed")),
        )
        payload = attestation_details.get("payload") or {}
        content_hash_actual = _content_hash(binary)
        content_hash_expected = receipt.get("artifact", {}).get("content_sha256", "")
        add(
            "artifact_content_hash",
            content_hash_actual == content_hash_expected,
            f"canonical sha256 {content_hash_actual[:16]}... receipt {content_hash_expected[:16]}...",
        )
        binding_ok = (
            payload.get("source_sha256") == receipt.get("source", {}).get("sha256")
            and payload.get("ast_sha256") == receipt.get("ast", {}).get("ast_sha256")
            and list(payload.get("gate231", [])) == list(receipt.get("ast", {}).get("gate231", []))
        )
        add(
            "attestation_binding",
            binding_ok,
            f"attestation source/AST/gate match: {binding_ok}",
        )
    except (OSError, ValueError) as exc:
        add("artifact_read", False, str(exc))
        return _base_result(
            decision="block",
            exit_code=1,
            reason="could not read/verify artifact",
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
            verified_with_key=verified_with_key,
        )

    try:
        from wasmtime import wat2wasm

        wat_text = wat_path.read_text(encoding="utf-8")
        wat_roundtrip_ok = wat2wasm(wat_text) == binary
        add(
            "wat_roundtrip",
            wat_roundtrip_ok,
            f"module.wat assembles to attested binary: {wat_roundtrip_ok}",
        )
        add(
            "wat_hash",
            _sha256_text(wat_text) == receipt.get("artifact", {}).get("wat_sha256"),
            f"wat sha256 {_sha256_text(wat_text)[:16]}... receipt "
            f"{str(receipt.get('artifact', {}).get('wat_sha256'))[:16]}...",
        )
    except (OSError, UnicodeError, ValueError) as exc:
        add("wat_read", False, str(exc))
        return _base_result(
            decision="block",
            exit_code=1,
            reason="could not read/assemble WAT",
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
            verified_with_key=verified_with_key,
        )

    rebuild_error: str | None = None
    try:
        _, rebuilt_binary, rebuilt_payload = _compile_attested(source)
        rebuilt_hash = _sha256_bytes(rebuilt_binary)
        rebuild_expected = receipt.get("artifact", {}).get("sha256", "")
        rebuild_ok = rebuilt_hash == rebuild_expected and _content_hash(
            rebuilt_binary
        ) == receipt.get("artifact", {}).get("content_sha256")
        add(
            "rebuild",
            rebuild_ok,
            f"rebuilt sha256 {rebuilt_hash[:16]}... receipt {rebuild_expected[:16]}...",
        )
        binding_ok = (
            rebuilt_payload.get("source_sha256") == receipt.get("source", {}).get("sha256")
            and rebuilt_payload.get("ast_sha256") == receipt.get("ast", {}).get("ast_sha256")
        )
        add(
            "rebuild_binding",
            binding_ok,
            f"rebuild source/AST binding: {binding_ok}",
        )
    except Exception as exc:  # noqa: BLE001 - a failed rebuild is a block
        rebuild_error = f"{type(exc).__name__}: {exc}"
        add("rebuild", False, rebuild_error)

    try:
        layers = _verification_layers(source)
        add(
            "verification_layers",
            layers == receipt.get("verification"),
            "verification layers reproduce the receipt"
            if layers == receipt.get("verification")
            else f"layers differ: {layers} != {receipt.get('verification')}",
        )
    except Exception as exc:  # noqa: BLE001
        add("verification_layers", False, f"{type(exc).__name__}: {exc}")

    add(
        "deterministic",
        receipt.get("build", {}).get("deterministic") is True,
        f"deterministic flag: {receipt.get('build', {}).get('deterministic')}",
    )

    failed = [check for check in checks if not check["ok"]]
    if failed:
        return _base_result(
            decision="block",
            exit_code=1,
            reason="verification failed: " + "; ".join(errors[:3]),
            receipt=receipt,
            checks=checks,
            errors=errors,
            build_dir=root,
            verified_with_key=verified_with_key,
        )

    verification = receipt.get("verification") or {}
    all_verified = all(verification.values()) if isinstance(verification, dict) else False
    if unsigned:
        final = "allow_unsigned" if all_verified else "allow_with_warning_unsigned"
    else:
        final = "allow" if all_verified else "allow_with_warning"
    warning = not all_verified
    reason = (
        "signature, hashes, interface, attestation, WAT round-trip, rebuild, and "
        "verification layers all match"
        + ("; theorem verification failed (warning)" if warning else "")
    )
    return _base_result(
        decision=final,
        exit_code=0,
        reason=reason,
        receipt=receipt,
        checks=checks,
        errors=errors,
        build_dir=root,
        verified_with_key=verified_with_key,
    )


def summary_line(result: dict[str, Any]) -> str:
    exit_code = result.get("exit_code")
    if exit_code is None:
        exit_code = 0 if str(result.get("decision", "error")).startswith("allow") else 1
    return (
        f"BUILD RECEIPT {result.get('version', VERSION)}: "
        f"{str(result.get('decision', 'error')).upper()} "
        f"exit={exit_code}"
    )


def _receipt_view(result: dict[str, Any]) -> dict[str, Any]:
    receipt = result.get("receipt")
    if isinstance(receipt, dict):
        return receipt
    return {}


def report_to_markdown(result: dict[str, Any]) -> str:
    """Render a build/verify result or a bare receipt as Markdown."""
    receipt = _receipt_view(result)
    checks = result.get("checks") or []
    errors = result.get("errors") or []

    lines = [
        "# BuildReceipt",
        "",
        f"- Product: `{result.get('product', PRODUCT_NAME)} {result.get('version', VERSION)}`",
        f"- Schema: `{result.get('schema', SCHEMA)}`",
        f"- Decision: **{str(result.get('decision', 'error')).upper()}**",
        f"- OK: {result.get('ok', False)}",
        f"- Warning: {result.get('warning', False)}",
        f"- Exit code: {result.get('exit_code', 2)}",
        f"- Reason: {result.get('reason', '')}",
    ]
    if result.get("build_dir"):
        lines.append(f"- Build directory: `{result['build_dir']}`")
    if result.get("verified_with_key"):
        lines.append(f"- Verified signer: `{result['verified_with_key']}`")
    elif receipt.get("signature") is None:
        lines.append("- Signature: unsigned")

    if receipt:
        lines += [
            "",
            "## Package and hashes",
            "",
            "| Item | Value |",
            "|---|---|",
            f"| Package | `{receipt.get('package', {}).get('name')}@{receipt.get('package', {}).get('version')}` |",
            f"| Built at (UTC) | `{receipt.get('built_at_utc', 'n/a')}` |",
            f"| Source SHA-256 | `{receipt.get('source', {}).get('sha256', 'n/a')}` |",
            f"| Interface SHA-256 | `{receipt.get('interface', {}).get('sha256', 'n/a')}` |",
            f"| Artifact SHA-256 | `{receipt.get('artifact', {}).get('sha256', 'n/a')}` |",
            f"| Artifact canonical hash | `{receipt.get('artifact', {}).get('content_sha256', 'n/a')}` |",
            f"| AST SHA-256 | `{receipt.get('ast', {}).get('ast_sha256', 'n/a')}` |",
            f"| Receipt digest | `{receipt.get('receipt_sha256', 'n/a')}` |",
            f"| Deterministic | {receipt.get('build', {}).get('deterministic')} |",
            "",
            "## Verification layers",
            "",
            "| Layer | Result |",
            "|---|---|",
        ]
        for layer, value in (receipt.get("verification") or {}).items():
            lines.append(f"| {layer} | {value} |")

    if checks:
        lines += [
            "",
            "## Checks",
            "",
            "| Check | OK | Detail |",
            "|---|---|---|",
        ]
        for check in checks:
            lines.append(
                f"| {check.get('name')} | {check.get('ok')} | "
                f"{str(check.get('detail', '')).replace('|', '/')} |"
            )

    if errors:
        lines += ["", "## Errors", ""]
        lines += [f"- {error}" for error in errors]

    lines += [
        "",
        "## Scope",
        "",
        result.get("scope") or receipt.get("scope") or _SCOPE,
        "",
        "## Limitations",
        "",
    ]
    lines += [f"- {item}" for item in result.get("limitations") or LIMITS]
    lines += [
        "",
        "The full machine-readable result, including every check and the parsed receipt, "
        "is the JSON report.",
        "",
    ]
    return "\n".join(lines)


def write_report(
    result: dict[str, Any],
    out: str | Path,
    fmt: str = "json",
    indent: int = 2,
) -> Path:
    """Write a build/verify result as JSON or Markdown."""
    path = Path(out)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if fmt == "json":
            path.write_bytes(_json_bytes(result, indent=indent))
        elif fmt == "md":
            path.write_text(report_to_markdown(result), encoding="utf-8")
        else:
            raise ProductError(f"unknown report format: {fmt}")
    except OSError as exc:
        raise ProductError(f"could not write report {path}: {exc}") from exc
    return path