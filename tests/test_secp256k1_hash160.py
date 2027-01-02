"""Regression test for the SVL secp256k1 hash160 example.

Drives examples/secp256k1_hash160.svl through the cryptography-based EC +
SHA-256 + RIPEMD-160 oracle, its d+1 negative control, and a fixed-seed
10-key sweep that includes d=2, d=N-1, and random keys.
"""

import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import secp256k1_hash160_harness as harness  # noqa: E402


def test_hash160_ec_sha256_ripemd160():
    harness.check()