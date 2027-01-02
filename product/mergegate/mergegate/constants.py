"""Product constants with no dependency on the SVL runtime.

Keeping these in a lightweight module lets ``mergegate --version`` and
``--help`` work before the SVL compiler/runtime is importable.
"""

PRODUCT_NAME = "mergegate"
VERSION = "0.1.0"
SCHEMA = "mergegate/receipt/1"

LIMITS: tuple[str, ...] = (
    "Differential execution over the entry point, not an equivalence proof.",
    "Only paths the entry point executes and inputs the program itself uses are compared.",
    "Uncalled helpers, unexercised branches, and inputs outside the pinned corpus are invisible.",
    "No external input corpus is supplied; self-contained SVL programs only.",
    "No built-in execution timeout; the caller must supply a CI watchdog.",
    "SVL-only: this is not a general-language change gate.",
)


class ProductError(ValueError):
    """Invalid product usage or an unwritable report path."""
