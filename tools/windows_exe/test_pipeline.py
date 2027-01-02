#!/usr/bin/env python3
"""End-to-end test for build_windows_exe.py.

Builds hello, negative-int, Collatz, and fib SVL programs; each must produce:
  - the same stdout from WASM, the Linux C build, and the Windows .exe
  - a PE32+ x86-64 executable
  - no libwinpthread-1.dll dependency
  - a successful Windows run (via WSL/Windows interop) with matching output

Usage: python3 test_pipeline.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

TOOL = Path(__file__).resolve().with_name("build_windows_exe.py")

COLLATZ = """module collatz {
  func steps(n: int) type int {
    let c: int = 0
    let x: int = n
    while x != 1 {
      if (x & 1) == 1 then {
        x = 3 * x + 1
      } else {
        x = x / 2
      }
      c += 1
    }
    return c
  }
  func main() type int {
    let total: int = 0
    let n: int = 2
    while n <= 100000 {
      total += steps(n)
      n += 1
    }
    print_int(total)
    return 0
  }
}
"""

CASES = {
    "hello": (
        "module hello {\n  func main() type int {\n    print_int(42)\n    return 0\n  }\n}\n",
        "42",
    ),
    "negative": (
        "module neg {\n  func main() type int {\n    print_int(-42)\n    return 0\n  }\n}\n",
        "-42",
    ),
    "collatz": (COLLATZ, "10753840"),
    "fib": (
        "module fib {\n"
        "  func fib(n: int) type int {\n"
        "    if n < 2 then {\n"
        "      return n\n"
        "    } else {\n"
        "      return fib(n - 1) + fib(n - 2)\n"
        "    }\n"
        "  }\n"
        "  func main() type int {\n"
        "    print_int(fib(30))\n"
        "    return 0\n"
        "  }\n"
        "}\n",
        "832040",
    ),
}


def main() -> int:
    tmp = Path(tempfile.mkdtemp(prefix="svl_exe_test_"))
    failures: list[str] = []

    for name, (source, expected) in CASES.items():
        print(f"=== {name} ===")
        svl = tmp / f"{name}.svl"
        exe = tmp / f"{name}.exe"
        report_path = tmp / f"{name}.json"
        svl.write_text(source)

        p = subprocess.run(
            [
                sys.executable,
                str(TOOL),
                str(svl),
                "-o",
                str(exe),
                "--json",
                str(report_path),
            ],
            capture_output=True,
            text=True,
        )
        print(p.stdout.strip())
        if p.returncode != 0:
            failures.append(f"{name}: build tool exited {p.returncode}")
            if p.stderr.strip():
                print(p.stderr.strip())
            continue

        r = json.loads(report_path.read_text())
        if r.get("wasm_output") != expected:
            failures.append(f"{name}: WASM output {r.get('wasm_output')!r} != {expected!r}")
        if r.get("linux_output") != expected:
            failures.append(f"{name}: Linux C output {r.get('linux_output')!r} != {expected!r}")
        win = r.get("windows_run") or {}
        if win.get("status") != "ran":
            failures.append(f"{name}: Windows run did not execute ({win.get('status')})")
        elif win.get("stdout") != expected:
            failures.append(f"{name}: Windows output {win.get('stdout')!r} != {expected!r}")
        pe = r.get("pe") or {}
        if not (pe.get("pe32_plus") and pe.get("x86_64")):
            failures.append(f"{name}: not PE32+ x86-64: {pe}")
        bad_dlls = [d for d in r.get("dlls", []) if "libwinpthread" in d.lower()]
        if bad_dlls:
            failures.append(f"{name}: libwinpthread dependency: {bad_dlls}")
        print(f"checks: wasm/linux/windows={expected!r}, PE32+={pe.get('pe32_plus')}, dlls={r.get('dlls')}")

    print()
    if failures:
        print(f"FAIL ({len(failures)})")
        for f in failures:
            print(f"  - {f}")
        return 1
    print(f"PASS ({len(CASES)} cases: WASM, Linux C, Windows exe, PE/imports)")
    return 0


if __name__ == "__main__":
    sys.exit(main())