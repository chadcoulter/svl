"""Regression test for the multi-vector ECDSA SVL example.

The example signs five (d, k, z) triples (D_RANDOM, d=N-1, d=2), verifies
each signature, tampers s, and requires the tampered signature to fail.
This test drives the example through its independent Python oracle
(examples/secp256k1_ecdsa_multi_harness.py), its negative control, and a
fixed-seed randomized differential sweep.
"""

import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import secp256k1_ecdsa_multi_harness as multi  # noqa: E402


def test_ecdsa_multi_vectors():
    multi.check(multi.PROGRAM, "secp256k1_ecdsa_multi")


def test_ecdsa_multi_randomized():
    multi.check_random()


def test_ecdsa_multi_negative_control():
    multi.negative_control()
