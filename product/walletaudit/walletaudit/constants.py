"""WeakNonceAudit product constants.

The product is an authorized audit of a supplied secp256k1 ECDSA public key and
signature set.  It tests whether the standard biased-nonce lattice attack recovers
the private key candidate, and emits a report.  It does not write the private key
unless the caller explicitly opts in with --emit-key-file and --i-own-this-key.
"""

from __future__ import annotations

SCHEMA = "walletaudit/receipt/1"
PRODUCT_NAME = "walletaudit"
VERSION = "0.1.0"

class ProductError(ValueError):
    """Invalid product usage or an unwritable output path."""


LIMITS: tuple[str, ...] = (
    "Authorized audit only: use on public keys and signature sets you own or are "
    "explicitly authorized to audit. Do not use on live third-party wallets.",
    "The tool tests the standard biased-nonce lattice model. No recovery observed "
    "is not proof of full-entropy nonces; it only means this attack did not recover "
    "the key at the tested bounds.",
    "Default reports do not contain the private key. --emit-key-file writes the "
    "recovered key only with an explicit --i-own-this-key consent and 0600 permissions.",
    "The product is not a general ECDSA library, a wallet, a key-recovery service, "
    "or a substitute for a full cryptographic review.",
)