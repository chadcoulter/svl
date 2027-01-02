"""BenchReceipt: evidence and verification for benchmark runs."""

from .constants import VERSION
from .core import (
    BenchmarkSpec,
    ProductError,
    compare_reports,
    read_comparison,
    read_report,
    report_to_markdown,
    run_benchmark,
    verification_to_markdown,
    verify_comparison,
    verify_report,
    write_report,
)

__all__ = [
    "BenchmarkSpec",
    "ProductError",
    "compare_reports",
    "read_comparison",
    "read_report",
    "report_to_markdown",
    "run_benchmark",
    "verification_to_markdown",
    "verify_comparison",
    "verify_report",
    "write_report",
]

__version__ = VERSION