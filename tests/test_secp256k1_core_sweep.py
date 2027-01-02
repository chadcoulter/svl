"""Test for the SVL secp256k1 public-key differential sweep."""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
EXAMPLES = os.path.join(os.path.dirname(HERE), "examples")
sys.path.insert(0, EXAMPLES)

import secp256k1_core_sweep_harness as sweep  # noqa: E402


def test_core_public_key_sweep():
    assert sweep.check() == 32
