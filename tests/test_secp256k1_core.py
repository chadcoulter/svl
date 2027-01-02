"""Regression test for the SVL secp256k1 core.

The core is the SVL deliverable; this test drives its independent Python
oracle (examples/secp256k1_core_harness.py) and its negative control.
"""

import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import secp256k1_core_harness as core  # noqa: E402


def test_core_public_keys_and_ecdsa():
    core.check(core.PROGRAM, "secp256k1_core")


def test_core_negative_control():
    core.negative_control()