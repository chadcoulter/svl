"""MZI Forge: design-time synthesis and validation for 4-mode real MZI meshes."""

from .core import (
    PRODUCT_NAME,
    VERSION,
    Report,
    load_target,
    report_to_markdown,
    summary_line,
    synthesize,
    validate,
    write_report,
)
from .demo import run_demo

__all__ = [
    "PRODUCT_NAME",
    "VERSION",
    "Report",
    "load_target",
    "report_to_markdown",
    "summary_line",
    "synthesize",
    "validate",
    "write_report",
    "run_demo",
]

__version__ = VERSION