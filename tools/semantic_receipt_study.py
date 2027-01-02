# tools/semantic_receipt_study.py
# Measure the gap the verification gate leaves, and what the semantic receipt catches.
#
# Curated mutation corpus over examples/sieve.svl.  Each edit is labelled with whether it
# changes observable behaviour on the program's own execution (should_refuse).  The study
# reports:
#   * how often the static gate alone would have shipped the edit (gate passes),
#   * how often the receipt refuses after the gate passed (added value),
#   * which in-scope changes the receipt still misses (honest false negatives),
#   * which out-of-scope changes it does not claim to catch (input-equivalent edits).
#
# This is a curated smoke corpus, not a statistical sample.  It is a demonstration of the
# mechanism and a regression check for the tool, not an estimate of real-world rates.

from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from svl.semantic_receipt import receipt  # noqa: E402

BASE = (ROOT / "examples" / "sieve.svl").read_text()


def _replace_all(source: str, old: str, new: str) -> str:
    count = source.count(old)
    if count != 1:
        raise AssertionError(f"expected exactly one {old!r}, found {count}")
    return source.replace(old, new)


def _replace(source: str, old: str, new: str) -> str:
    count = source.count(old)
    if count != 1:
        raise AssertionError(f"expected exactly one {old!r}, found {count}")
    return source.replace(old, new)


def _append(source: str, text: str) -> str:
    return source + text


def _insert_after(source: str, anchor: str, text: str) -> str:
    count = source.count(anchor)
    if count != 1:
        raise AssertionError(f"anchor {anchor!r} appears {count} times")
    return source.replace(anchor, anchor + text)


MUTATIONS: List[Dict[str, Any]] = [
    {
        "id": "identity",
        "label": "no edit (control)",
        "mode": "replace",
        "old": BASE,
        "new": BASE,
        "should_refuse": False,
        "scope": "in_scope",
        "note": "baseline: identical source, must emit",
    },
    {
        "id": "benign_rename_total",
        "label": "rename total -> acc",
        "mode": "replace_all",
        "old": "total",
        "new": "acc",
        "should_refuse": False,
        "scope": "in_scope",
        "note": "pure rename; source and WAT hashes change, output does not",
    },
    {
        "id": "benign_comment",
        "label": "append comment",
        "mode": "append",
        "old": "",
        "new": "\n// receipt study: benign comment\n",
        "should_refuse": False,
        "scope": "in_scope",
        "note": "source changes, comments are not in WAT/WASM",
    },
    {
        "id": "benign_array_size",
        "label": "zeros(n+1) -> zeros(n+2)",
        "mode": "replace",
        "old": "zeros(n + 1)",
        "new": "zeros(n + 2)",
        "should_refuse": False,
        "scope": "in_scope",
        "note": "extra unused slot; same printed output",
    },
    {
        "id": "benign_dead_branch",
        "label": "insert unreachable branch",
        "mode": "insert_after",
        "old": "let total: int = 0\n",
        "new": "    if 1 == 2 then { total += 1 } else { }\n",
        "should_refuse": False,
        "scope": "in_scope",
        "note": "branch never taken; equal on the executed path",
    },
    {
        "id": "behavior_n_plus_31",
        "label": "n += 30 -> n += 31",
        "mode": "replace",
        "old": "n += 30",
        "new": "n += 31",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "the canonical gate-pass / behaviour-change case",
    },
    {
        "id": "behavior_pi_101",
        "label": "while n <= 100 -> 130",
        "mode": "replace",
        "old": "while n <= 100",
        "new": "while n <= 130",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "adds the n=130 iteration (pi(130)=31) to the output",
    },
    {
        "id": "behavior_loop_n_lt",
        "label": "while n <= 100 -> < 100",
        "mode": "replace",
        "old": "while n <= 100",
        "new": "while n < 100",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "drops pi(100)=25 from the output",
    },
    {
        "id": "behavior_count_step",
        "label": "count += 1 -> count += 2",
        "mode": "replace",
        "old": "count += 1",
        "new": "count += 2",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "every prime count doubles",
    },
    {
        "id": "behavior_print_tab",
        "label": "print(\" \") -> print(\"\\t\")",
        "mode": "replace",
        "old": 'print(" ")',
        "new": 'print("\\t")',
        "should_refuse": True,
        "scope": "in_scope",
        "note": "output formatting differs; the receipt treats stdout as observable",
    },
    {
        "id": "behavior_return_zero",
        "label": "return total -> return 0",
        "mode": "replace",
        "old": "return total",
        "new": "return 0",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "return value differs; stdout is unchanged. Comparator policy: result is observable",
    },
    {
        "id": "behavior_total_return_only",
        "label": "total += c -> total += c + 1",
        "mode": "replace",
        "old": "total += c",
        "new": "total += c + 1",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "changes the returned total only; stdout unchanged",
    },
    {
        "id": "behavior_swap_count",
        "label": "count primes -> count composites",
        "mode": "replace",
        "old": "if is_composite[p] == 0 then { count += 1 } else { }",
        "new": "if is_composite[p] == 0 then { } else { count += 1 }",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "counts non-primes instead of primes",
    },
    {
        "id": "behavior_mark_k_plus_1",
        "label": "is_composite[k] = 1 -> [k + 1] = 1",
        "mode": "replace",
        "old": "is_composite[k] = 1",
        "new": "is_composite[k + 1] = 1",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "out-of-bounds write when k == n; gate may prove it or the runtime traps",
    },
    {
        "id": "behavior_mark_i_plus_1",
        "label": "is_composite[i] == 0 -> [i + 1] == 0",
        "mode": "replace",
        "old": "if is_composite[i] == 0 then {",
        "new": "if is_composite[i + 1] == 0 then {",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "shifts the sieve's primality test",
    },
    {
        "id": "behavior_n_start_11",
        "label": "let n = 10 -> 11",
        "mode": "replace",
        "old": "let n: int = 10",
        "new": "let n: int = 11",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "changes the first printed value",
    },
    {
        "id": "behavior_outer_i_lt",
        "label": "i * i <= n -> i * i < n",
        "mode": "replace",
        "old": "while i * i <= n {",
        "new": "while i * i < n {",
        "should_refuse": False,
        "scope": "out_of_scope",
        "note": "input-equivalent on 10/40/70/100 (no perfect squares); differs only at square n",
    },
    {
        "id": "behavior_p_lt_n",
        "label": "p <= n -> p < n",
        "mode": "replace",
        "old": "while p <= n {",
        "new": "while p < n {",
        "should_refuse": False,
        "scope": "out_of_scope",
        "note": "input-equivalent on 10/40/70/100 (none prime at the loop end); differs for prime n",
    },
    {
        "id": "type_error_main_bool",
        "label": "main returns bool instead of int",
        "mode": "replace",
        "old": "func main() type int",
        "new": "func main() type bool",
        "should_refuse": True,
        "scope": "in_scope",
        "note": "control for a static gate refusal",
    },
]


def _apply(mutation: Dict[str, Any], source: str) -> str:
    mode = mutation["mode"]
    if mode == "replace":
        return _replace(source, mutation["old"], mutation["new"])
    if mode == "replace_all":
        count = source.count(mutation["old"])
        if count < 1:
            raise AssertionError(f"expected at least one {mutation['old']!r}, found 0")
        return source.replace(mutation["old"], mutation["new"])
    if mode == "append":
        return _append(source, mutation["new"])
    if mode == "insert_after":
        return _insert_after(source, mutation["old"], mutation["new"])
    raise AssertionError(f"unknown mode {mode!r}")


def _short(value: Any, limit: int = 70) -> str:
    if not isinstance(value, str):
        value = repr(value)
    value = value.replace("\n", "\\n")
    return value if len(value) <= limit else value[: limit - 3] + "..."


def run() -> Dict[str, Any]:
    rows: List[Dict[str, Any]] = []
    for mutation in MUTATIONS:
        new_source = _apply(mutation, BASE)
        started = time.perf_counter()
        report = receipt(BASE, new_source)
        elapsed = time.perf_counter() - started

        verdict = report["verdict"]
        gate_passed = report["new"]["gate"]["passed"]
        emitted = verdict == "emits"

        old_ref = report["old"]["reference"]
        new_ref = report["new"]["reference"]
        old_output = old_ref.get("output")
        new_output = new_ref.get("output")
        old_result = old_ref.get("result")
        new_result = new_ref.get("result")
        output_changed = old_output != new_output
        result_changed = old_result != new_result
        effective_change = output_changed or result_changed

        # Classify from measured effect, not from the hand-written label.
        if not gate_passed:
            classification = "GATE_REFUSAL"
        elif effective_change and emitted:
            classification = "MISSED"
        elif effective_change and not emitted:
            classification = "CAUGHT"
        elif (not effective_change) and emitted:
            classification = "OK_EMIT"
        else:
            classification = "FALSE_ALARM"

        rows.append(
            {
                "id": mutation["id"],
                "label": mutation["label"],
                "note": mutation["note"],
                "scope": mutation["scope"],
                "should_refuse": mutation["should_refuse"],
                "label_matches_effect": mutation["should_refuse"] == effective_change,
                "gate_passed": gate_passed,
                "gate_problem_count": report["new"]["gate"]["problem_count"],
                "verdict": verdict,
                "build": report["build"],
                "emitted": emitted,
                "classification": classification,
                "behavior_equal": report["comparison"]["behavior_equal"],
                "output_changed": output_changed,
                "result_changed": result_changed,
                "effective_change": effective_change,
                "old_reference_output": _short(old_output, 160),
                "new_reference_output": _short(new_output, 160),
                "seconds": round(elapsed, 4),
            }
        )

    total = len(rows)
    gate_passed = sum(1 for r in rows if r["gate_passed"])
    gate_refused = total - gate_passed
    refused = sum(1 for r in rows if not r["emitted"])
    emitted = total - refused
    caught = sum(1 for r in rows if r["classification"] == "CAUGHT")
    missed = sum(1 for r in rows if r["classification"] == "MISSED")
    ok_emit = sum(1 for r in rows if r["classification"] == "OK_EMIT")
    false_alarm = sum(1 for r in rows if r["classification"] == "FALSE_ALARM")
    gate_refusal = sum(1 for r in rows if r["classification"] == "GATE_REFUSAL")
    added_value = sum(
        1 for r in rows if r["gate_passed"] and r["effective_change"] and not r["emitted"]
    )
    effective_change_count = sum(1 for r in rows if r["effective_change"])
    no_effect_count = total - effective_change_count
    in_scope_missed = sum(
        1
        for r in rows
        if r["scope"] == "in_scope" and r["effective_change"] and r["emitted"]
    )
    out_of_scope_emit = sum(
        1
        for r in rows
        if r["scope"] == "out_of_scope" and (not r["effective_change"]) and r["emitted"]
    )
    out_of_scope_refuse = sum(
        1 for r in rows if r["scope"] == "out_of_scope" and not r["emitted"]
    )
    label_mismatch = sum(
        1 for r in rows if r["gate_passed"] and not r["label_matches_effect"]
    )

    return {
        "schema": "svl.semantic_receipt.study/1",
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "base": "examples/sieve.svl",
        "base_sha256": __import__("hashlib").sha256(BASE.encode()).hexdigest(),
        "rows": rows,
        "summary": {
            "edits": total,
            "gate_passed": gate_passed,
            "gate_refused": gate_refused,
            "receipt_refused": refused,
            "receipt_emitted": emitted,
            "effective_change": effective_change_count,
            "no_effect": no_effect_count,
            "caught": caught,
            "missed": missed,
            "ok_emit": ok_emit,
            "false_alarm": false_alarm,
            "gate_refusal": gate_refusal,
            "caught_after_gate_pass": added_value,
            "in_scope_missed": in_scope_missed,
            "out_of_scope_emit": out_of_scope_emit,
            "out_of_scope_refuse": out_of_scope_refuse,
            "label_mismatch": label_mismatch,
        },
    }


def main() -> int:
    report = run()
    out_dir = ROOT / "reports"
    out_dir.mkdir(exist_ok=True)
    json_path = out_dir / "semantic_receipt_study.json"
    json_path.write_text(json.dumps(report, indent=2) + "\n")

    rows = report["rows"]
    print(f"{'id':28} {'gate':4} {'verdict':26} {'class':10} {'s':>6}  label")
    print("-" * 110)
    for row in rows:
        print(
            f"{row['id']:28} {'PASS' if row['gate_passed'] else 'REFUSE':4} "
            f"{row['verdict']:26} {row['classification']:10} {row['seconds']:6.3f}  {row['label']}"
        )
    summary = report["summary"]
    print()
    print(f"edits: {summary['edits']}  gate passes: {summary['gate_passed']}  "
          f"gate refuses: {summary['gate_refused']}")
    print(f"effective change: {summary['effective_change']}  no effect: {summary['no_effect']}")
    print(f"receipt: emits {summary['receipt_emitted']}, refuses {summary['receipt_refused']}")
    print(f"caught: {summary['caught']}  missed: {summary['missed']}  "
          f"ok emits: {summary['ok_emit']}  false alarms: {summary['false_alarm']}")
    print(f"caught after gate pass: {summary['caught_after_gate_pass']}  "
          f"in-scope missed: {summary['in_scope_missed']}")
    print(f"gate refusals: {summary['gate_refusal']}  label mismatches: {summary['label_mismatch']}")
    print(f"out-of-scope emits: {summary['out_of_scope_emit']}  "
          f"out-of-scope refuses: {summary['out_of_scope_refuse']}")
    print(f"\nwrote {json_path.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())