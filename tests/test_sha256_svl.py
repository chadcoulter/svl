"""Regression test for the SVL SHA-256.

Drives examples/sha256.svl through its independent hashlib oracle and its
negative control.
"""

import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import sha256_harness as harness  # noqa: E402


def test_sha256_vectors_match_hashlib():
    harness.check()