"""WeakNonceAudit demo: a weak-nonce control and a full-nonce control.

The demo generates two synthetic secp256k1 wallets, signs messages with weak
(nonzero nonces below 2^bits) and full-entropy nonces, and audits both.  The weak
case is expected to recover at a 224- or 240-bit bound; the full case is expected
to show no recovery at those bounds.  The demo writes reports and never writes a
private key.
"""

from __future__ import annotations

import json
import random
from pathlib import Path
from typing import Any

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION, ProductError
from .core import (
    N,
    G,
    _hash_z,
    _point_mul,
    _uncompressed_hex,
    audit,
    report_to_markdown,
)


def _sign(d: int, message: bytes, k: int) -> tuple[int, int, int]:
    z = _hash_z(message)
    point = _point_mul(k)
    if point is None:
        raise RuntimeError("invalid nonce produced a point at infinity")
    r = point[0] % N
    if r == 0:
        raise RuntimeError("invalid nonce produced r=0")
    s = pow(k, -1, N) * (z + r * d) % N
    if s == 0:
        raise RuntimeError("invalid nonce produced s=0")
    return z, r, s


def generate_case(
    *, nonce_bits: int, count: int, seed: int
) -> tuple[str, list[dict[str, str]]]:
    """Generate a synthetic public key and signature set.

    The private key is intentionally local to the demo/test and is not returned in
    the report.  Nonces are in [1, 2^nonce_bits) (or [1, N) for a 256-bit bound).
    """
    if not (1 <= nonce_bits <= 256):
        raise ValueError("nonce_bits must be in [1, 256]")
    if count < 1:
        raise ValueError("count must be positive")
    rng = random.Random(seed)
    d = rng.randrange(1, N)
    Q = _point_mul(d)
    if Q is None:
        raise RuntimeError("failed to derive a public key")

    high = 1 << nonce_bits if nonce_bits < 256 else N
    signatures: list[dict[str, str]] = []
    for index in range(count):
        message = f"walletaudit-demo-{seed}-{index}".encode("utf-8")
        k = rng.randrange(1, high)
        _z, r, s = _sign(d, message, k)
        signatures.append(
            {
                "message": message.decode("utf-8"),
                "r": f"{r:064x}",
                "s": f"{s:064x}",
            }
        )
    return _uncompressed_hex(Q), signatures


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )


def run_demo(out_dir: str | Path = "./walletaudit-demo", *, fmt: str = "both") -> int:
    out = Path(out_dir)
    if out.exists() and any(out.iterdir()):
        raise ProductError(f"demo output directory is not empty: {out}")
    out.mkdir(parents=True, exist_ok=True)

    weak_key, weak_sigs = generate_case(nonce_bits=240, count=20, seed=1)
    full_key, full_sigs = generate_case(nonce_bits=256, count=20, seed=2)

    weak_report = audit(weak_key, weak_sigs, [224, 240])
    full_report = audit(full_key, full_sigs, [224, 240])

    ok = (
        weak_report["verdict"] == "at_risk"
        and full_report["verdict"] == "no_recovery_observed"
    )

    cases = [
        {
            "name": "weak-20-sigs-240-bit-nonces",
            "signer_nonce_bits": 240,
            "signatures": weak_report["signature_count"],
            "public_key_fingerprint": weak_report["public_key_fingerprint"],
            "verdict": weak_report["verdict"],
            "results": weak_report["results"],
        },
        {
            "name": "full-nonce-20-sigs",
            "signer_nonce_bits": 256,
            "signatures": full_report["signature_count"],
            "public_key_fingerprint": full_report["public_key_fingerprint"],
            "verdict": full_report["verdict"],
            "results": full_report["results"],
        },
    ]
    summary = {
        "schema": SCHEMA,
        "product": PRODUCT_NAME,
        "version": VERSION,
        "demo": "weak-nonce positive control and full-nonce negative control",
        "ok": ok,
        "cases": cases,
        "scope": (
            "Synthetic secp256k1 demo. The weak case uses nonces below 2^240; the "
            "full case uses full-entropy nonces. The demo does not write a private key."
        ),
        "limitations": list(LIMITS),
    }

    if fmt in ("json", "both"):
        _write_json(out / "weak_report.json", weak_report)
        _write_json(out / "full_report.json", full_report)
        _write_json(out / "demo_report.json", summary)
    if fmt in ("md", "both"):
        (out / "weak_report.md").write_text(report_to_markdown(weak_report), encoding="utf-8")
        (out / "full_report.md").write_text(report_to_markdown(full_report), encoding="utf-8")
        lines = [
            "# WeakNonceAudit demo",
            "",
            f"- Result: **{'PASS' if ok else 'FAIL'}**",
            f"- Weak case (20 sigs, 240-bit nonces): **{weak_report['verdict']}**",
            f"- Full case (20 sigs, 256-bit nonces): **{full_report['verdict']}**",
            "",
            "The weak case is the positive control: the lattice attack should recover "
            "the key candidate. The full case is the negative control: it should show "
            "no recovery at the tested bounds. Neither report contains a private key.",
            "",
            "## Cases",
            "",
            "| Case | Verdict |",
            "|---|---|",
        ]
        for case in cases:
            lines.append(f"| {case['name']} | {case['verdict']} |")
        lines += [
            "",
            "## Reproduce",
            "",
            "```bash",
            f"walletaudit demo --out {out} --format both",
            "```",
            "",
        ]
        (out / "demo_report.md").write_text("\n".join(lines), encoding="utf-8")

    return 0 if ok else 1