#!/usr/bin/env python3
"""Deterministic reader-facing summary for a mutation_study run.

Prints one canonical table from the JSONL so the numbers cannot drift from
the artifact, and prints the study's own scope/limitations next to them.

Usage: python3 tools/summarize_study.py reports/mutation_study_all.jsonl
"""
from __future__ import annotations

import collections
import json
import sys

LABELS = ("CAUGHT", "MISSED", "NO_EFFECT", "GATE_REFUSED", "EXEC_ERROR", "TIMEOUT", "ERROR")


def main(path: str) -> int:
    with open(path, encoding="utf-8") as fh:
        rows = [json.loads(line) for line in fh if line.strip()]

    if not rows:
        print(f"{path}: no rows", file=sys.stderr)
        return 1

    print(f"file: {path}")
    print(f"rows: {len(rows)}   bases: {len({r['base'] for r in rows})}")
    print()

    counts = collections.Counter(r["classification"] for r in rows)
    print("classifications")
    for label in LABELS:
        if counts.get(label):
            print(f"  {label:<12}{counts[label]:>6}")
    print(f"  {'TOTAL':<12}{sum(counts.values()):>6}")
    print()

    # A behavior change is only provable when both engines agreed on both sides.
    two_engine = collections.Counter()
    for r in rows:
        native = r.get("native_backend_equal")
        if r.get("error") and "timeout" in str(r["error"]):
            key = "TIMEOUT (no verdict)"
        elif native is None:
            key = "UNKNOWN"
        elif native:
            key = "both engines agreed"
        else:
            key = "engines disagreed"
        two_engine[(r["classification"], key)] += 1

    print("classification x native_backend_equal")
    print(f"  {'classification':<14}{'both agreed':>14}{'disagreed':>12}{'timeout':>10}{'unknown':>10}")
    for label in LABELS:
        sub = {k: v for (c, k), v in two_engine.items() if c == label}
        print(
            f"  {label:<14}"
            f"{sub.get('both engines agreed', 0):>14}"
            f"{sub.get('engines disagreed', 0):>12}"
            f"{sub.get('TIMEOUT (no verdict)', 0):>10}"
            f"{sub.get('UNKNOWN', 0):>10}"
        )
    print()

    changed = sum(1 for r in rows if r.get("behavior_equal") is False)
    print(f"rows where reference saw a behavior change: {changed}")
    print(f"CAUGHT rows: {counts.get('CAUGHT', 0)}")
    print(f"rows not CAUGHT: {sum(v for k, v in counts.items() if k != 'CAUGHT')}")
    print()

    with open(path, encoding="utf-8") as fh:
        for line in fh:
            pass
    print("scope read from the rows themselves (not from the summary):")
    print(f"  kind values: {dict(collections.Counter(r.get('kind') for r in rows))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1] if len(sys.argv) > 1 else "reports/mutation_study_all.jsonl"))