"""BenchReceipt product constants.

BenchReceipt records and verifies evidence for a benchmark run: the command,
working directory, selected environment, input/output hashes, repetition
timings, exit status, and a manifest commitment. It does not tune, optimize,
or guarantee that a result will reproduce on another machine.
"""

from __future__ import annotations

SCHEMA = "benchreceipt/report/1"
COMPARISON_SCHEMA = "benchreceipt/comparison/1"
PRODUCT_NAME = "benchreceipt"
VERSION = "0.1.0"

LIMITS: tuple[str, ...] = (
    "Run only commands you are authorized to execute in the target environment. "
    "Benchmark reports can include paths, command lines, and selected environment "
    "values; treat them as potentially sensitive.",
    "BenchReceipt records and compares evidence; it does not tune, optimize, or "
    "guarantee that a result will reproduce on another machine or workload.",
    "Timings are environment-specific. A valid report proves the recorded run and "
    "manifest are internally consistent, not that the same number will appear elsewhere.",
    "Do not compare reports from different commands, inputs, working directories, "
    "or environments without checking the evidence. A comparison is only as good as "
    "the two reports and their source links.",
    "This is not a substitute for a representative workload, a profiler, or a "
    "statistical study. Use enough repetitions and report the distribution, not "
    "just the minimum.",
)