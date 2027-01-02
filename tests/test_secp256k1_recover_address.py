"""Regression tests for compact-signature recovery -> signer P2PKH address.

The example recovers the exact signer from (r, s, v, z) and derives the
signer's P2PKH address in SVL.  ECDSA recovery alone is ambiguous between
two y-parity keys; the recovery id v selects the signer.  These tests check
the static signer/twin distinction, a fixed-seed randomized differential of
fresh keys, and the negative controls (wrong v and tampered s).
"""

import sys
from pathlib import Path

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"
sys.path.insert(0, str(EXAMPLES))

import secp256k1_address_harness as ah  # noqa: E402
import secp256k1_recover_address_harness as ra  # noqa: E402


def test_recover_address_static_and_twin():
    signer, twin = ra.check_static()
    assert signer == "1MKroFF25V1sFGesPc8VZtBDLN8moDmWwQ"
    assert twin == "16nqpLL4RokfKZZJJKvdnY8bad9wUyWd7M"
    assert twin != signer


def test_recover_address_randomized():
    for i in range(3):
        ra.check_random_case(i, 0x5EED)


def test_recover_address_high_x_branch():
    found = ra.check_high_x_branch()
    assert set(found) == {0, 1}
    assert all(found.values())


def test_recover_address_negative_controls():
    ra.check_wrong_v()
    signer_addr = ah.address_for_d(ra.D)
    ra.check_tampered(signer_addr)