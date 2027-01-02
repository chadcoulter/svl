"""ForensicReceipt: auditable hash-recovery evidence reports."""

from .constants import LIMITS, PRODUCT_NAME, SCHEMA, VERSION
from .core import (
    Case,
    ProductError,
    build_report,
    case_from_dict,
    read_report,
    report_to_markdown,
    verification_to_markdown,
    verify_report,
    write_report,
)

__all__ = [
    "LIMITS",
    "PRODUCT_NAME",
    "SCHEMA",
    "VERSION",
    "Case",
    "ProductError",
    "build_report",
    "case_from_dict",
    "read_report",
    "report_to_markdown",
    "verification_to_markdown",
    "verify_report",
    "write_report",
]