"""BuildReceipt product constants with no dependency on the SVL runtime.

Keeping these in a lightweight module lets ``buildreceipt --version`` and
``--help`` work before the SVL compiler/runtime is importable.
"""

PRODUCT_NAME = "buildreceipt"
VERSION = "0.1.0"
SCHEMA = "buildreceipt/receipt/1"
SIGNATURE_ALG = "RSASSA-PSS-SHA256"

LIMITS: tuple[str, ...] = (
    "Single-file build units: SVL imports are not resolved in v0.1.0.",
    "The receipt attests reproducible build hashes and verification layers, not the identity or intent of the builder.",
    "Signing is optional at build time; an unsigned receipt is not trusted by verify unless --allow-unsigned is used.",
    "Theorem verification is reported; a theorem failure produces a warning, not a build block.",
    "No build cache, no incremental build, and no multi-file project resolution.",
    "Attestation-only mode checks the signature and file hashes; it does not rebuild, run SVL layers, or verify the embedded attestation.",
    "SVL-only: this is not a general build-system attestation.",
)


class ProductError(ValueError):
    """Invalid product usage, a missing runtime, or an unwritable report path."""