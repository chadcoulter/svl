#!/usr/bin/env python3
"""Differential tests for tools/py2svl.py.

Each positive case is a small Python program; the harness converts it to SVL,
runs the result with examples/run_example.py, and compares stdout against the
original Python program. Each negative case must be rejected by the converter.

Run:  python3 tools/py2svl_test.py
"""
from __future__ import annotations

import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONVERTER = ROOT / "tools" / "py2svl.py"
RUNNER = ROOT / "examples" / "run_example.py"
CASES = Path(__file__).resolve().parent / "py2svl_cases"
MARKER = "[py2svl_main()"


def run(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True)


def main() -> int:
    failures: list[tuple[str, str, str]] = []
    passed = 0

    for src in sorted(CASES.glob("*.py")):
        with tempfile.TemporaryDirectory() as td:
            svl = Path(td) / (src.stem + ".svl")
            conv = run([sys.executable, str(CONVERTER), str(src), "-o", str(svl)])
            if conv.returncode != 0:
                failures.append((src.name, "conversion failed", conv.stderr.strip()))
                continue
            exec_res = run([sys.executable, str(RUNNER), str(svl)])
            if exec_res.returncode != 0:
                failures.append(
                    (src.name, "SVL run failed", (exec_res.stderr or exec_res.stdout).strip())
                )
                continue
            svl_out = exec_res.stdout.split(MARKER, 1)[0]
            py = run([sys.executable, str(src)])
            if py.returncode != 0:
                failures.append((src.name, "python failed", py.stderr.strip()))
                continue
            if svl_out != py.stdout:
                failures.append(
                    (
                        src.name,
                        "output mismatch",
                        f"python: {py.stdout!r}\nsvl:    {svl_out!r}",
                    )
                )
            else:
                passed += 1

    for src in sorted((CASES / "negative").glob("*.py")):
        conv = run([sys.executable, str(CONVERTER), str(src)])
        if conv.returncode == 0:
            failures.append((src.name, "should have been rejected", "conversion succeeded"))
        else:
            passed += 1

    for name, kind, detail in failures:
        print(f"FAIL {name}: {kind}")
        print(detail)
        print()

    total = passed + len(failures)
    print(f"{passed}/{total} passed")
    if failures:
        print(f"{len(failures)} failure(s)")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())