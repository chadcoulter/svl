#!/usr/bin/env python3
"""Differential harness: run the SVL nmap core vs the Python reference on nmap
inputs and report byte-level mismatches.  Usage:
  python3 tools/nmap_diff.py [case_file ...]     (default: all tools/nmap_cases/*)
Exit 0 if all cases match, 1 otherwise.  Prints per-case PASS/FAIL and a diff."""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SVl = os.path.join(HERE, "nmap_core.svl")
HOST = os.path.join(HERE, "nmap_host.py")
REF = os.path.join(HERE, "nmap_ref.py")


def run_svl(text):
    p = subprocess.run([sys.executable, HOST, SVl], input=text.encode(),
                       capture_output=True)
    return p.stdout, p.stderr


def run_ref(text):
    p = subprocess.run([sys.executable, REF], input=text.encode(),
                       capture_output=True)
    return p.stdout, p.stderr


def main():
    cases = sys.argv[1:]
    if not cases:
        d = os.path.join(HERE, "nmap_cases")
        cases = [os.path.join(d, f) for f in sorted(os.listdir(d)) if f.endswith(".txt")]
    fails = 0
    for c in cases:
        text = open(c, encoding="utf-8").read()
        so, se = run_svl(text)
        ro, re_ = run_ref(text)
        if se or re_:
            print(f"[ERR] {os.path.basename(c)}: svl_stderr={se[:200]!r} ref_stderr={re_[:200]!r}")
            fails += 1
            continue
        if so == ro:
            print(f"PASS {os.path.basename(c)}  ({len(so)} bytes)")
        else:
            fails += 1
            print(f"FAIL {os.path.basename(c)}  ({len(so)} vs {len(ro)} bytes)")
            # show first difference
            for i in range(min(len(so), len(ro))):
                if so[i] != ro[i]:
                    print(f"  first diff at byte {i}:")
                    print(f"    svl: ...{so[max(0,i-40):i+80]!r}")
                    print(f"    ref: ...{ro[max(0,i-40):i+80]!r}")
                    break
            else:
                print(f"  prefix equal; svl extra={so[len(ro):][:120]!r} ref extra={ro[len(so):][:120]!r}")
    print(f"\n{len(cases)-fails}/{len(cases)} passed")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()