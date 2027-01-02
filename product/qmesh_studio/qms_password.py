#!/usr/bin/env python3
"""Password hashing for QMinSky host accounts.

Passwords are never stored in the accounts file. Each entry keeps a scrypt hash
with a per-password salt, so a leaked file cannot be replayed and the same
password in two accounts does not share a hash.

Format:
    scrypt$n$r$p$<salt_hex>$<hash_hex>

The parameters are pinned in the string so a future change can verify old
hashes and rehash them when policy changes. Verify with constant-time compare.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets

_SCRYPT_N = 2 ** 14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SCRYPT_SALT_BYTES = 16


def hash_password(password: str) -> str:
    """Return a self-describing scrypt hash for *password*."""
    if not isinstance(password, str) or not password:
        raise ValueError("password must be a non-empty string")
    salt = secrets.token_bytes(_SCRYPT_SALT_BYTES)
    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P, dklen=_SCRYPT_DKLEN,
    )
    return "scrypt${}${}${}${}${}".format(
        _SCRYPT_N, _SCRYPT_R, _SCRYPT_P,
        salt.hex(), dk.hex(),
    )


def verify_password(password: str, stored: str | None) -> bool:
    """Return True when *password* matches the stored scrypt hash."""
    if not isinstance(password, str) or not isinstance(stored, str):
        return False
    try:
        parts = stored.split("$")
        if len(parts) != 6 or parts[0] != "scrypt":
            return False
        n, r, p = int(parts[1]), int(parts[2]), int(parts[3])
        salt = bytes.fromhex(parts[4])
        expected = bytes.fromhex(parts[5])
        if n < 1024 or r < 1 or p < 1 or len(salt) < 8 or len(expected) < 16:
            return False
        dk = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt, n=n, r=r, p=p, dklen=len(expected),
        )
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(dk, expected)


def password_is_configured(account: dict) -> bool:
    return bool((account or {}).get("password_hash"))


def password_policy_error(password: str) -> str | None:
    """Reject empty/very short passwords with a human-readable reason."""
    if not isinstance(password, str) or not password:
        return "password is required"
    if len(password) < 8:
        return "password must be at least 8 characters"
    if len(password.encode("utf-8")) > 1024:
        return "password is too long"
    return None


def password_source_env() -> str:
    """Name of the env var the CLI can read a password from (documented)."""
    return "QMS_ACCOUNT_PASSWORD"