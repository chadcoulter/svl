"""Regression test for the SVL RIPEMD-160.

Drives examples/ripemd160.svl through its independent hashlib oracle and its
negative control.
"""

import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import ripemd160_harness as harness  # noqa: E402


def test_ripemd160_vectors_match_hashlib():
    harness.check()