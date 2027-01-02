"""Regression tests for the ECDSA public-key recovery example.

The example recovers a public key Q from (r, s, z) by trying the four R
candidates and verifying.  ECDSA recovery is ambiguous between the two
y-parities of the correct R: both keys verify the same signature.  The
harness computes the independent valid-key set and requires the SVL output
to be a member.

These tests drive the checked-in demo, a fixed-seed randomized differential
sweep, and a negative control that tampers s.
"""

import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import secp256k1_recover_harness as rec  # noqa: E402


def test_recover_demo():
    nvalid = rec.check_demo()
    assert nvalid == 2


def test_recover_randomized():
    rec.random_sweep()


def test_recover_negative_control():
    rec.negative_control()