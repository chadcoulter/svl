"""MergeGate: refuse a build when an SVL edit changes observable behavior."""

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION

__all__ = [
    "LIMITS",
    "PRODUCT_NAME",
    "SCHEMA",
    "VERSION",
    "check_files",
    "check_source",
    "report_to_markdown",
    "run_demo",
    "summary_line",
    "write_report",
]

__version__ = VERSION


def __getattr__(name: str):
    """Import the receipt engine lazily so --version/--help need no SVL runtime."""
    if name in {
        "check_files",
        "check_source",
        "report_to_markdown",
        "summary_line",
        "write_report",
    }:
        from . import core

        return getattr(core, name)
    if name == "run_demo":
        from .demo import run_demo

        return run_demo
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
