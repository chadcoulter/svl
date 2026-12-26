"""Regression tests for the gematria profiler (step 3) and engine (step 2).

examples/gematria_profiler.svl — string input + a codepoint->value "profile"
(array) -> int (sums the word's gematria).
examples/gematria_engine.svl  — same core, but returns a capturable
"word = value" STRING (str_concat/str_int), demonstrating a library-style
result rather than a printed int.

Both are run through every backend that supports them and must agree,
including non-ASCII (Greek) input.  These lock in the UTF-8 string builtins:
  * str_len/str_at index UTF-8 CODEPOINTS (not bytes) — a Greek word must sum
    correctly (αβγ=6, not 0); this catches the Go runner's byte-shift
    truncation bug in str_at decoding.
  * str_concat/str_int build strings in-wasm and the engine returns them.
"""
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
EX = REPO / "examples"
PY_RUNNER = EX / "run_example.py"
GO_DIR = REPO / "go"

PROFILER_EXPECT = [
    "hello english = 52",
    "cat english = 24",
    "αβγ greek = 6",
    "ω greek = 800",
    "τ greek = 300",
    "ψ greek = 700",
    "σις greek = 410",  # sigma(200)+iota(10)+final sigma(200)
]
ENGINE_EXPECT = [
    "hello = 52",
    "cat = 24",
    "αβγ = 6",
    "σις = 410",
    "hello = 52 / cat = 24",  # str_concat of two returned strings
]


@pytest.fixture(scope="module")
def go_bin(tmp_path_factory):
    b = tmp_path_factory.mktemp("bin") / "svlc"
    subprocess.run(["go", "build", "-o", str(b), "./cmd/svlc"], cwd=GO_DIR, check=True)
    return b


def run_python(example):
    return subprocess.run(
        [sys.executable, str(PY_RUNNER), str(example)],
        capture_output=True, text=True, timeout=60,
    )


def run_go(example, go_bin):
    return subprocess.run(
        [str(go_bin), "run", str(example)],
        cwd=GO_DIR, capture_output=True, text=True, timeout=120,
    )


@pytest.mark.parametrize("example,expect", [
    ("gematria_profiler.svl", PROFILER_EXPECT),
    ("gematria_engine.svl", ENGINE_EXPECT),
])
def test_python_backend(example, expect):
    p = run_python(EX / example)
    assert p.returncode == 0, p.stderr
    for line in expect:
        assert line in p.stdout, f"missing {line!r} in python output:\n{p.stdout}"


@pytest.mark.parametrize("example,expect", [
    ("gematria_profiler.svl", PROFILER_EXPECT),
    ("gematria_engine.svl", ENGINE_EXPECT),
])
def test_go_backend(example, expect, go_bin):
    p = run_go(EX / example, go_bin)
    assert p.returncode == 0, p.stderr
    for line in expect:
        assert line in p.stdout, f"missing {line!r} in go output:\n{p.stdout}"


def test_greek_sums_nonzero_on_go(go_bin):
    """The specific regression: Go str_at must decode UTF-8 (αβγ=6, not 0)."""
    p = run_go(EX / "gematria_profiler.svl", go_bin)
    assert "αβγ greek = 6" in p.stdout, p.stdout
    assert "σις greek = 410" in p.stdout, p.stdout
