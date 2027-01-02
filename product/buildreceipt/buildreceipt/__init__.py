"""BuildReceipt: a signed, reproducible build attestation for SVL packages.

The product answers one question: given a build directory containing a source file,
its interface artifact, and an attested WASM binary, can a verifier independently
re-derive the hashes, re-run the compiler, and trust the result without trusting
the build machine or the build metadata?

The receipt is signed with an RSA-PSS/SHA-256 key. Verification requires the
publisher's public key; an unsigned receipt is not trusted by default. The
verifier re-runs the SVL verification layers and recompiles the source, then checks
every hash and the embedded ``svl.attest`` section.
"""

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION

__all__ = [
    "LIMITS",
    "PRODUCT_NAME",
    "SCHEMA",
    "VERSION",
    "build_source",
    "verify_build_dir",
    "write_build",
    "report_to_markdown",
    "write_report",
    "summary_line",
    "run_demo",
    "ProductError",
]

__version__ = VERSION


def __getattr__(name: str):
    """Import the SVL-dependent engine lazily so --version/--help need no runtime."""
    if name in {
        "build_source",
        "verify_build_dir",
        "write_build",
        "report_to_markdown",
        "write_report",
        "summary_line",
    }:
        from . import core

        return getattr(core, name)
    if name == "run_demo":
        from . import demo

        return demo.run_demo
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")