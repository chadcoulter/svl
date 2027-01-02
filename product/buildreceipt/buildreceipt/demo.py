"""Run the BuildReceipt allow/block demonstration matrix.

The demo builds a signed example package, verifies it, then copies the build and
tampers with the artifact, source, interface, and receipt.  Each copy must be
refused.  It also shows that an unsigned receipt is refused by default and accepted
only with an explicit --allow-unsigned.

The private key is kept in an ephemeral temporary directory and removed when the
demo exits; only the public key and the signed builds are written to the output
directory.
"""

from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path
from typing import Any, Callable

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION, ProductError
from .core import build_source, verify_build_dir, write_build
from .signing import generate_private_key, private_key_pem, public_key_pem

_HERE = Path(__file__).resolve().parent
EXAMPLE_SOURCE = _HERE / "examples" / "lib.svl"


def _copy_build(src: Path, dst: Path) -> None:
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(src, dst)


def _tamper_artifact(build_dir: Path) -> None:
    path = build_dir / "module.wasm"
    data = bytearray(path.read_bytes())
    if len(data) < 64:
        raise ProductError("demo artifact is too small to tamper with")
    # Flip a byte in the WASM code section so the canonical content hash and the
    # embedded svl.attest section both see a real change.  Fall back to the tail
    # if the artifact has no code section (it still changes the artifact hash).
    from svl.attest import _iter_sections

    for sid, _payload, start, _end in _iter_sections(bytes(data)):
        if sid == 10:  # code section
            data[start] ^= 0x01
            break
    else:
        data[-20] ^= 0x01
    path.write_bytes(data)


def _tamper_source(build_dir: Path) -> None:
    path = build_dir / "source.svl"
    text = path.read_text(encoding="utf-8")
    if "return a + b" not in text:
        raise ProductError("demo source no longer contains the expected body")
    path.write_text(text.replace("return a + b", "return a - b"), encoding="utf-8")


def _tamper_interface(build_dir: Path) -> None:
    path = build_dir / "source.svli"
    interface = json.loads(path.read_text(encoding="utf-8"))
    interface["functions"]["add"]["return"] = "string"
    path.write_text(
        json.dumps(interface, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def _tamper_receipt(build_dir: Path) -> None:
    path = build_dir / "build_receipt.json"
    receipt = json.loads(path.read_text(encoding="utf-8"))
    receipt["package"]["version"] = "9.9.9"
    path.write_text(
        json.dumps(receipt, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def _row(
    case: str,
    path: Path,
    result: dict[str, Any],
    *,
    expected: str,
    expected_exit: int,
    public_key: bool,
    allow_unsigned: bool = False,
) -> dict[str, Any]:
    ok = result.get("decision") == expected and int(result.get("exit_code", -1)) == expected_exit
    return {
        "case": case,
        "path": str(path),
        "public_key": public_key,
        "allow_unsigned": allow_unsigned,
        "expected_decision": expected,
        "expected_exit_code": expected_exit,
        "decision": result.get("decision"),
        "exit_code": result.get("exit_code"),
        "ok": ok,
    }


def run_demo(
    out_dir: str | Path = "./buildreceipt-demo",
    *,
    fmt: str = "both",
    indent: int = 2,
) -> int:
    """Run the demo matrix. Returns 0 when every expected decision matches."""
    out = Path(out_dir)
    if out.exists() and any(out.iterdir()):
        raise ProductError(f"demo output directory is not empty: {out}")
    out.mkdir(parents=True, exist_ok=True)

    source = EXAMPLE_SOURCE.read_text(encoding="utf-8")
    rows: list[dict[str, Any]] = []

    with tempfile.TemporaryDirectory(prefix="buildreceipt-demo-keys-") as key_dir:
        key_path = Path(key_dir)
        private_path = key_path / "private.pem"
        public_path = key_path / "public.pem"
        private_path.write_text(private_key_pem(generate_private_key()), encoding="utf-8")
        # The public key is regenerated from the same key; load the private key so
        # the build and the demo share one signer.
        from .signing import load_private_key

        private_key = load_private_key(private_path)
        public_key = public_path
        public_key.write_text(public_key_pem(private_key.public_key()), encoding="utf-8")

        receipt, artifacts = build_source(
            source,
            name="demo",
            version="1.0.0",
            signing_key=str(private_path),
        )
        write_build(receipt, artifacts, out / "build", fmt="json", indent=indent)
        shutil.copyfile(public_path, out / "public.pem")

        good = verify_build_dir(out / "build", public_key=out / "public.pem")
        rows.append(
            _row(
                "signed build verifies",
                out / "build",
                good,
                expected="allow",
                expected_exit=0,
                public_key=True,
            )
        )

        tamper_cases: list[tuple[str, str, Callable[[Path], None]]] = [
            ("artifact tampered", "tamper-artifact", _tamper_artifact),
            ("source body changed", "tamper-source", _tamper_source),
            ("interface changed", "tamper-interface", _tamper_interface),
            ("receipt changed", "tamper-receipt", _tamper_receipt),
        ]
        for case_name, dir_name, mutator in tamper_cases:
            dst = out / dir_name
            _copy_build(out / "build", dst)
            mutator(dst)
            result = verify_build_dir(dst, public_key=out / "public.pem")
            rows.append(
                _row(
                    case_name,
                    dst,
                    result,
                    expected="block",
                    expected_exit=1,
                    public_key=True,
                )
            )

        unsigned_receipt, unsigned_artifacts = build_source(
            source, name="demo", version="1.0.0"
        )
        write_build(
            unsigned_receipt,
            unsigned_artifacts,
            out / "unsigned",
            fmt="json",
            indent=indent,
        )
        refused = verify_build_dir(out / "unsigned", public_key=out / "public.pem")
        rows.append(
            _row(
                "unsigned receipt refused by default",
                out / "unsigned",
                refused,
                expected="block",
                expected_exit=1,
                public_key=True,
            )
        )
        allowed = verify_build_dir(
            out / "unsigned",
            public_key=out / "public.pem",
            allow_unsigned=True,
        )
        rows.append(
            _row(
                "unsigned receipt accepted with --allow-unsigned",
                out / "unsigned",
                allowed,
                expected="allow_unsigned",
                expected_exit=0,
                public_key=True,
                allow_unsigned=True,
            )
        )

    all_ok = all(row["ok"] for row in rows)
    report: dict[str, Any] = {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "demo": "buildreceipt allow/block matrix",
        "ok": all_ok,
        "case_count": len(rows),
        "passed_count": sum(1 for row in rows if row["ok"]),
        "cases": rows,
        "public_key": str(out / "public.pem"),
        "build": str(out / "build"),
        "scope": (
            "Single-file SVL build-unit demo. The matrix proves the refusal paths, "
            "not a market claim or a general build-system guarantee."
        ),
        "limitations": list(LIMITS),
    }

    if fmt in ("json", "both"):
        (out / "demo_report.json").write_bytes(
            (json.dumps(report, indent=indent, sort_keys=True) + "\n").encode("utf-8")
        )
    if fmt in ("md", "both"):
        lines = [
            "# BuildReceipt demo",
            "",
            f"- Product: `{PRODUCT_NAME} {VERSION}`",
            f"- Result: **{'PASS' if all_ok else 'FAIL'}**",
            f"- Cases: {report['passed_count']}/{report['case_count']} passed",
            f"- Public key: `{out / 'public.pem'}`",
            f"- Signed build: `{out / 'build'}`",
            "",
            "| Case | Expected | Actual | Exit | OK |",
            "|---|---|---|---|---|",
        ]
        for row in rows:
            lines.append(
                f"| {row['case']} | {row['expected_decision']} / {row['expected_exit_code']} "
                f"| {row['decision']} / {row['exit_code']} | {row['ok']} |"
            )
        lines += [
            "",
            "## Reproduce",
            "",
            "```bash",
            f"buildreceipt verify {out / 'build'} --public-key {out / 'public.pem'}",
            f"buildreceipt verify {out / 'tamper-artifact'} --public-key {out / 'public.pem'}",
            f"buildreceipt verify {out / 'unsigned'} --public-key {out / 'public.pem'}",
            f"buildreceipt verify {out / 'unsigned'} --public-key {out / 'public.pem'} --allow-unsigned",
            "```",
            "",
            "The private key is ephemeral and is not written to the output directory.",
            "",
        ]
        (out / "demo_report.md").write_text("\n".join(lines), encoding="utf-8")

    return 0 if all_ok else 1