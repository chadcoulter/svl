#!/usr/bin/env python3
"""Automated mutation audit for the SVL semantic receipt.

The receipt in ``svl/semantic_receipt.py`` compares an old and a new SVL
program through the static gate plus reference/WASM differential execution.
This tool generates single-edit mutations of complete, emitting SVL programs
and records, for each mutation:

  * whether the static gate accepts the new program,
  * whether both backends execute it,
  * whether observable behavior changed,
  * whether the receipt emitted or refused.

That yields a measured split: how often a behaviour-changing edit passes the
gate, how often the receipt catches it, and how often it refuses a no-op edit.

This is mutation testing, not a sample of real AI-generated patches.  It is
deterministic: candidates are generated from the base sources in a fixed
order, optionally shuffled with ``--seed`` and capped by ``--limit``.

Usage:
    python3 tools/mutation_study.py \
        --base examples/sieve.svl examples/bubble_sort.svl \
        --out reports/mutation_study.jsonl --limit 80 --workers 8

The tool writes one JSON object per line, then a JSON summary next to it.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]

NUM_RE = re.compile(r"(?<![A-Za-z0-9_.])([0-9]+)(?![A-Za-z0-9_.])")
OP_RE = re.compile(r"<=|>=|==|!=|[-+*/%<>]")

# One alternative per operator occurrence keeps the candidate count bounded
# and avoids generating every possible operator pair.
OPERATOR_ALTERNATIVES = {
    "+": ["-", "*", "/"],
    "-": ["+", "*"],
    "*": ["+", "-"],
    "/": ["*", "%"],
    "%": ["*"],
    "<=": ["<", ">="],
    "<": ["<=", ">"],
    ">=": [">", "<="],
    ">": [">=", "<"],
    "==": ["!="],
    "!=": ["=="],
}

WORKER = r"""
import json, sys
from svl.semantic_receipt import receipt

base = open(sys.argv[1], "r", encoding="utf-8").read()
new = sys.stdin.read()
r = receipt(base, new)
old = r.get("old", {})
newside = r.get("new", {})
ref = old.get("reference", {}) or {}
newref = newside.get("reference", {}) or {}
wasm = old.get("wasm", {}) or {}
newwasm = newside.get("wasm", {}) or {}
gate = newside.get("gate", {}) or {}
comp = r.get("comparison", {}) or {}
print(json.dumps({
    "verdict": r.get("verdict"),
    "gate_passed": bool(gate.get("passed")),
    "gate_problem_count": int(gate.get("problem_count", len(gate.get("problems") or []))),
    "behavior_equal": comp.get("behavior_equal"),
    "reference_result_equal": comp.get("reference_result_equal"),
    "reference_output_equal": comp.get("reference_output_equal"),
    "wasm_result_equal": comp.get("wasm_result_equal"),
    "wasm_output_equal": comp.get("wasm_output_equal"),
    "native_backend_equal": comp.get("native_backend_equal"),
    "old_reference_ok": bool(ref.get("ok")),
    "new_reference_ok": bool(newref.get("ok")),
    "old_wasm_ok": bool(wasm.get("ok")),
    "new_wasm_ok": bool(newwasm.get("ok")),
    "old_output_len": len(ref.get("output") or ""),
    "new_output_len": len(newref.get("output") or ""),
    "old_result": ref.get("result"),
    "new_result": newref.get("result"),
}, sort_keys=True))
"""


def nth_replace(source: str, match: re.Match[str], replacement: str) -> str:
    return source[: match.start()] + replacement + source[match.end() :]


def comment_spans(source: str) -> list[tuple[int, int]]:
    """Return ``(start, end)`` spans of line and block comments, ignoring strings."""
    spans: list[tuple[int, int]] = []
    i = 0
    n = len(source)
    quote: str | None = None
    while i < n:
        ch = source[i]
        if quote is not None:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in {"'", '"'}:
            quote = ch
            i += 1
            continue
        if source.startswith("//", i):
            j = source.find("\n", i)
            if j == -1:
                j = n
            spans.append((i, j))
            i = j
            continue
        if source.startswith("/*", i):
            start = i
            j = source.find("*/", i + 2)
            end = n if j == -1 else j + 2
            spans.append((start, end))
            i = end
            continue
        i += 1
    return spans


def candidates_for(base_source: str, limit: int, seed: int) -> list[dict[str, Any]]:
    """Generate deterministic single-edit candidates for one base source."""
    spans = comment_spans(base_source)

    def in_comment(pos: int) -> bool:
        return any(start <= pos < end for start, end in spans)

    raw: list[dict[str, Any]] = []

    for m in NUM_RE.finditer(base_source):
        if in_comment(m.start()):
            continue
        value = int(m.group(1))
        replacements = [str(value + 1)]
        if value > 0:
            replacements.append(str(value - 1))
        if 0 < value < 10:
            replacements.append(str(value * 2))
        for repl in replacements:
            raw.append(
                {
                    "kind": "numeric",
                    "position": m.start(),
                    "old": m.group(1),
                    "replacement": repl,
                    "source": nth_replace(base_source, m, repl),
                }
            )

    for m in OP_RE.finditer(base_source):
        if in_comment(m.start()):
            continue
        op = m.group(0)
        # Skip arrows and assignment-like sequences; they are syntax, not
        # arithmetic/comparison operators.
        before = base_source[max(0, m.start() - 1) : m.start()]
        after = base_source[m.end() : m.end() + 1]
        if (op == "-" and after == ">") or (op == ">" and before == "="):
            continue
        for repl in OPERATOR_ALTERNATIVES.get(op, []):
            raw.append(
                {
                    "kind": "operator",
                    "position": m.start(),
                    "old": op,
                    "replacement": repl,
                    "source": nth_replace(base_source, m, repl),
                }
            )

    # Stable dedupe by exact source text: the same edit can be reachable
    # from more than one match (e.g. identical numbers).
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for cand in raw:
        if cand["source"] in seen:
            continue
        seen.add(cand["source"])
        unique.append(cand)

    if limit > 0 and len(unique) > limit:
        rng = random.Random(seed)
        rng.shuffle(unique)
        unique = unique[:limit]
    # Restore deterministic source order after the sample, so output rows are
    # comparable across runs with the same seed/limit.
    unique.sort(key=lambda c: (c["position"], c["kind"], c["old"], c["replacement"]))
    return unique


def run_one(job: tuple[Path, dict[str, Any], int, float]) -> dict[str, Any]:
    base_path, cand, index, timeout = job
    started_at = time.perf_counter()
    row: dict[str, Any] = {
        "base": os.path.relpath(base_path, ROOT),
        "id": f"{Path(base_path).stem}:{index:04d}",
        "kind": cand["kind"],
        "position": cand["position"],
        "old": cand["old"],
        "replacement": cand["replacement"],
        "error": None,
    }
    try:
        proc = subprocess.run(
            [sys.executable, "-c", WORKER, str(base_path)],
            input=cand["source"],
            text=True,
            capture_output=True,
            timeout=timeout,
            cwd=str(ROOT),
        )
        row["seconds"] = round(time.perf_counter() - started_at, 4)
        if proc.returncode != 0:
            row["error"] = f"worker rc={proc.returncode}: {proc.stderr.strip().splitlines()[-1][:300] if proc.stderr.strip() else 'no stderr'}"
            return row
        lines = [line for line in proc.stdout.splitlines() if line.startswith("{")]
        if not lines:
            row["error"] = "worker emitted no JSON"
            return row
        row.update(json.loads(lines[-1]))
    except subprocess.TimeoutExpired:
        row["error"] = f"timeout>{timeout}s"
    except Exception as exc:  # pragma: no cover - defensive
        row["error"] = f"{type(exc).__name__}: {exc}"
    return row


def classify(row: dict[str, Any]) -> str:
    if row.get("error"):
        if "timeout" in str(row["error"]):
            return "TIMEOUT"
        return "ERROR"
    if not row.get("gate_passed"):
        return "GATE_REFUSED"
    if not (row.get("old_reference_ok") and row.get("new_reference_ok") and row.get("old_wasm_ok") and row.get("new_wasm_ok")):
        return "EXEC_ERROR"
    if row.get("behavior_equal") is False:
        return "CAUGHT" if row.get("verdict") != "emits" else "MISSED"
    if row.get("behavior_equal") is True:
        return "NO_EFFECT"
    return "UNKNOWN"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument(
        "--base",
        nargs="+",
        default=[
            "examples/sieve.svl",
            "examples/bubble_sort.svl",
            "examples/photonic_qminsky_teleport.svl",
        ],
        help="complete emitting SVL programs to mutate",
    )
    parser.add_argument("--out", default="reports/mutation_study.jsonl", help="JSONL output path")
    parser.add_argument("--limit", type=int, default=100, help="max candidates per base (0 = all)")
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--timeout", type=float, default=20.0, help="seconds per mutation")
    parser.add_argument("--seed", type=int, default=20261208)
    parser.add_argument("--dry-run", action="store_true", help="print candidates and exit")
    args = parser.parse_args(argv)

    base_paths = [Path(p) for p in args.base]
    out_path = Path(args.out)
    if not args.dry_run:
        out_path.parent.mkdir(parents=True, exist_ok=True)

    all_candidates: list[tuple[Path, list[dict[str, Any]]]] = []
    for base_path in base_paths:
        if not base_path.exists():
            print(f"missing base: {base_path}", file=sys.stderr)
            return 2
        source = base_path.read_text(encoding="utf-8")
        cands = candidates_for(source, args.limit, args.seed)
        all_candidates.append((base_path, cands))
        print(f"{base_path}: {len(cands)} candidates", file=sys.stderr)
        if args.dry_run:
            for cand in cands[:8]:
                print("  ", cand["kind"], cand["position"], repr(cand["old"]), "->", repr(cand["replacement"]))
            continue

    if args.dry_run:
        return 0

    jobs: list[tuple[Path, dict[str, Any], int, float]] = []
    for base_path, cands in all_candidates:
        for index, cand in enumerate(cands):
            jobs.append((base_path, cand, index, args.timeout))

    rows: list[dict[str, Any]] = []
    lock = threading.Lock()
    t0 = time.perf_counter()
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = {pool.submit(run_one, job): job for job in jobs}
        done = 0
        for fut in as_completed(futures):
            row = fut.result()
            row["classification"] = classify(row)
            with lock:
                rows.append(row)
                with out_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(row, sort_keys=True) + "\n")
            done += 1
            if done % 25 == 0 or done == len(jobs):
                elapsed = time.perf_counter() - t0
                print(f"{done}/{len(jobs)} rows, {elapsed:.1f}s", file=sys.stderr)

    rows.sort(key=lambda r: (r["base"], r["id"]))
    summary: dict[str, Any] = {
        "schema": "svl.mutation_audit/1",
        "generated_utc": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "bases": [str(p) for p in base_paths],
        "limit_per_base": args.limit,
        "seed": args.seed,
        "workers": args.workers,
        "mutations": len(rows),
        "classifications": {},
        "by_base": {},
        "notes": (
            "Mutation testing, not a sample of real AI-generated patches. "
            "CAUGHT = gate passed and the receipt refused a behavior-changing edit. "
            "MISSED = gate passed, behavior changed, and the receipt emitted (a hole). "
            "GATE_REFUSED = behavior changed but the gate could not prove equivalence; it refuses, so there is no emission, "
            "but this is a completeness gap rather than a positive detection. "
            "NO_EFFECT = behavior unchanged; a refusal here is a false alarm. "
            "EXEC_ERROR = the mutated program did not run on both backends. "
            "TIMEOUT = the receipt did not return before the per-mutation watchdog, which is how non-terminating edits surface; "
            "ERROR = a worker failure. A production audit must apply the same watchdog because the receipt itself has no built-in execution timeout."
        ),
    }
    for row in rows:
        summary["classifications"][row["classification"]] = summary["classifications"].get(row["classification"], 0) + 1
        b = summary["by_base"].setdefault(row["base"], {"mutations": 0, "classifications": {}})
        b["mutations"] += 1
        b["classifications"][row["classification"]] = b["classifications"].get(row["classification"], 0) + 1

    behavior_changed = sum(
        1
        for r in rows
        if r.get("behavior_equal") is False
    )
    gate_passed_on_change = sum(
        1
        for r in rows
        if r.get("behavior_equal") is False and r.get("gate_passed")
    )
    gate_refused_on_change = sum(
        1
        for r in rows
        if r.get("behavior_equal") is False and not r.get("gate_passed")
    )
    emitted_nonequivalent = sum(
        1
        for r in rows
        if r.get("behavior_equal") is False and r.get("verdict") == "emits"
    )
    summary["behavior_changed"] = behavior_changed
    summary["gate_passed_on_behavior_change"] = gate_passed_on_change
    summary["gate_refused_on_behavior_change"] = gate_refused_on_change
    summary["emitted_nonequivalent"] = emitted_nonequivalent
    summary["caught"] = summary["classifications"].get("CAUGHT", 0)
    summary["missed"] = summary["classifications"].get("MISSED", 0)
    summary["no_effect"] = summary["classifications"].get("NO_EFFECT", 0)
    summary["false_alarm"] = sum(
        1
        for r in rows
        if r.get("classification") == "NO_EFFECT" and r.get("verdict") != "emits"
    )
    summary["gate_refused"] = summary["classifications"].get("GATE_REFUSED", 0)
    summary["exec_error"] = summary["classifications"].get("EXEC_ERROR", 0)
    # Count of edits that did not return, not a timeout budget: the watchdog lives in --timeout.
    summary["timeout_rows"] = sum(1 for r in rows if r.get("error") and "timeout" in r["error"])
    summary["errors"] = sum(1 for r in rows if r.get("error") and "timeout" not in str(r["error"]))
    summary["verdict_counts"] = {}
    for r in rows:
        key = str(r.get("verdict"))
        summary["verdict_counts"][key] = summary["verdict_counts"].get(key, 0) + 1

    summary_path = out_path.with_suffix(".summary.json")
    with summary_path.open("w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=2, sort_keys=True)
        fh.write("\n")

    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())