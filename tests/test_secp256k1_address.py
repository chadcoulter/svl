"""Tests for the SVL secp256k1 P2PKH Base58Check address pipeline."""

import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
EXAMPLES = os.path.join(os.path.dirname(HERE), "examples")
sys.path.insert(0, EXAMPLES)

import secp256k1_address_harness as addr  # noqa: E402

STATIC_ADDRESS = "1MKroFF25V1sFGesPc8VZtBDLN8moDmWwQ"


def test_static_address_matches_oracle():
    assert addr.check_static() == STATIC_ADDRESS


def test_multi_key_addresses_match_oracle():
    assert addr.check_multi() == 10
