"""Signing and canonicalization for BuildReceipt receipts.

The receipt is signed over a canonical JSON payload that excludes only the
``signature`` field.  A separate ``receipt_sha256`` field covers everything except
the signature and the digest itself, so a verifier can check the digest and then the
signature with one canonicalization path.

Trust is deliberately explicit: the verifier supplies the publisher's public key.
The receipt records the signer's key fingerprint, but it is not self-authenticating.
"""

from __future__ import annotations

import base64
import copy
import hashlib
import json
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from .constants import SIGNATURE_ALG, ProductError

_PSS = padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=padding.PSS.MAX_LENGTH)


def _pem_bytes(source: str | bytes | Path) -> bytes:
    if isinstance(source, bytes):
        return source
    if isinstance(source, Path):
        return source.read_bytes()
    text = str(source)
    path = Path(text)
    if path.is_file():
        return path.read_bytes()
    return text.encode("utf-8")


def load_private_key(source: str | bytes | Path) -> rsa.RSAPrivateKey:
    try:
        key = serialization.load_pem_private_key(_pem_bytes(source), password=None)
    except Exception as exc:  # noqa: BLE001 - report a product error, not a traceback
        raise ProductError(f"could not load RSA private key: {exc}") from exc
    if not isinstance(key, rsa.RSAPrivateKey):
        raise ProductError("BuildReceipt signing key must be an RSA private key in PEM form")
    return key


def load_public_key(source: str | bytes | Path) -> rsa.RSAPublicKey:
    try:
        key = serialization.load_pem_public_key(_pem_bytes(source))
    except Exception as exc:  # noqa: BLE001
        raise ProductError(f"could not load RSA public key: {exc}") from exc
    if not isinstance(key, rsa.RSAPublicKey):
        raise ProductError("BuildReceipt verification key must be an RSA public key in PEM form")
    return key


def generate_private_key(bits: int = 2048) -> rsa.RSAPrivateKey:
    return rsa.generate_private_key(public_exponent=65537, key_size=bits)


def public_key_pem(public_key: rsa.RSAPublicKey) -> str:
    return public_key.public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    ).decode("ascii")


def private_key_pem(private_key: rsa.RSAPrivateKey) -> str:
    return private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("ascii")


def key_fingerprint(public_key: rsa.RSAPublicKey) -> str:
    der = public_key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return "sha256:" + hashlib.sha256(der).hexdigest()


def _canonical(receipt: dict[str, Any]) -> bytes:
    payload = {k: v for k, v in receipt.items() if k != "signature"}
    return json.dumps(
        payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")


def compute_receipt_sha256(receipt: dict[str, Any]) -> str:
    """Digest over everything except the signature and the digest itself."""
    payload = {
        k: v
        for k, v in receipt.items()
        if k not in ("signature", "receipt_sha256")
    }
    canonical = json.dumps(
        payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def sign_receipt(receipt: dict[str, Any], private_key: rsa.RSAPrivateKey) -> dict[str, Any]:
    """Return a signed copy of *receipt* (the input is not mutated)."""
    out = copy.deepcopy(receipt)
    out.pop("signature", None)
    out.pop("receipt_sha256", None)
    public_key = private_key.public_key()
    fingerprint = key_fingerprint(public_key)
    out["signer"] = {
        "algorithm": SIGNATURE_ALG,
        "key_fingerprint": fingerprint,
        "key_type": "RSA",
    }
    out["receipt_sha256"] = compute_receipt_sha256(out)
    signature = private_key.sign(_canonical(out), _PSS, hashes.SHA256())
    out["signature"] = {
        "algorithm": SIGNATURE_ALG,
        "key_fingerprint": fingerprint,
        "value": base64.b64encode(signature).decode("ascii"),
    }
    return out


def verify_receipt_signature(
    receipt: dict[str, Any], public_key: rsa.RSAPublicKey
) -> tuple[bool, str]:
    """Check the receipt digest and the RSA-PSS signature."""
    if not isinstance(receipt.get("signature"), dict):
        return False, "receipt is unsigned"
    if receipt.get("receipt_sha256") != compute_receipt_sha256(receipt):
        return False, "receipt digest mismatch"
    signature = receipt["signature"]
    if signature.get("algorithm") != SIGNATURE_ALG:
        return False, f"unsupported signature algorithm: {signature.get('algorithm')!r}"
    fingerprint = key_fingerprint(public_key)
    if signature.get("key_fingerprint") != fingerprint:
        return False, (
            "signer fingerprint does not match the supplied public key: "
            f"{signature.get('key_fingerprint')} != {fingerprint}"
        )
    try:
        public_key.verify(
            base64.b64decode(signature["value"]),
            _canonical(receipt),
            _PSS,
            hashes.SHA256(),
        )
    except Exception:  # noqa: BLE001 - any verification failure is a block
        return False, "signature verification failed"
    return True, "ok"