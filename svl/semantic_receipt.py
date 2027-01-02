# svl/semantic_receipt.py
# Semantic edit receipt: refuse a build when a patch changes observable behaviour.
#
# The compile gate is a set of static checks (AST policy, types, provable OOB/div-by-zero,
# contracts, refinements, linear use, kinds, vec bounds, module spec).  Every one of those
# can pass a patch that still changes what the program does: `n += 30` to `n += 31` is
# type-correct, in-bounds, and satisfies every contract, and the gate will certify it.
#
# This module adds the missing measurement: run the base and the patched source through the
# reference interpreter and the compiled WASM and compare the two observable results.  If
# they differ, the build refuses with the exact evidence.  The receipt binds the comparison
# to hashes of the sources and the emitted WAT/WASM, so the claim is inspectable later.
#
# Scope, stated plainly:
#   * It is differential EXECUTION, not equivalence proof.  It covers the paths the entry
#     point actually exercises, with the inputs the program itself uses.  A change in a
#     helper function that the entry point does not call is invisible to it.
#   * It says nothing about inputs the program does not read.  A program with no input
#     has exactly one execution; a program with input needs a supplied corpus, which this
#     version does not have.
#   * It is not a substitute for the gate.  The gate still runs and is reported per side.
"""Compare a base and a patched SVL program and emit a semantic receipt."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from typing import Any, Dict, List, Optional, Tuple

SCHEMA = "svl.semantic_receipt/1"
SCOPE = (
    "self-contained entry point: compares the program's own execution with its own inputs. "
    "Not an equivalence proof; paths not reached by the entry point and inputs not read "
    "by the program are outside the receipt."
)


def _sha256(data) -> str:
    return hashlib.sha256(bytes(data)).hexdigest()


def _ok_result(value: Any, output: str) -> Dict[str, Any]:
    return {"ok": True, "result": repr(value), "output": output}


def _err(exc: BaseException) -> Dict[str, Any]:
    return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}


def _run_reference(source: str) -> Dict[str, Any]:
    from svl.reference_interp import interpret

    try:
        result, output = interpret(source)
        return _ok_result(result, output)
    except BaseException as exc:  # noqa: BLE001 - the receipt must survive a bad program
        return _err(exc)


def _run_wasm(source: str) -> Dict[str, Any]:
    from svl.differential_exec import run_wasm

    try:
        result, output = run_wasm(source, strict=False)
        return _ok_result(result, output)
    except BaseException as exc:  # noqa: BLE001
        return _err(exc)


def _artifacts(source: str) -> Dict[str, Any]:
    """Hash the source, the WAT the compiler emits, and the WASM binary that runs it."""
    import wasmtime
    from svl.compiler_wasm import compile_file_to_wasm

    try:
        wat = compile_file_to_wasm(source, strict=False)
    except BaseException as exc:  # noqa: BLE001
        return {"error": f"{type(exc).__name__}: {exc}"}
    try:
        wasm = wasmtime.wat2wasm(wat)
    except BaseException as exc:  # noqa: BLE001
        return {"wat_sha256": _sha256(wat.encode()),
                "wasm_error": f"{type(exc).__name__}: {exc}"}
    return {"wat_sha256": _sha256(wat.encode()), "wasm_sha256": _sha256(wasm)}


def _side(source: str) -> Dict[str, Any]:
    from svl.verify_gate import verify_program

    try:
        problems = verify_program(source)
        gate = {"passed": not problems, "problem_count": len(problems), "problems": problems[:12]}
    except BaseException as exc:  # noqa: BLE001
        gate = {"passed": False, "problem_count": 1,
                "problems": [f"{type(exc).__name__}: {exc}"]}

    reference = _run_reference(source)
    wasm = _run_wasm(source)
    return {
        "source_sha256": _sha256(source.encode()),
        "gate": gate,
        "reference": reference,
        "wasm": wasm,
        "artifacts": _artifacts(source),
    }


def compare(old: Dict[str, Any], new: Dict[str, Any]) -> Dict[str, Any]:
    ro, rn = old["reference"], new["reference"]
    wo, wn = old["wasm"], new["wasm"]
    result_equal = ro.get("ok") and rn.get("ok") and ro["result"] == rn["result"]
    output_equal = ro.get("ok") and rn.get("ok") and ro["output"] == rn["output"]
    wasm_result_equal = bool(wo.get("ok") and wn.get("ok") and wo["result"] == wn["result"])
    wasm_output_equal = bool(wo.get("ok") and wn.get("ok") and wo["output"] == wn["output"])
    # The reference interpreter and the compiled backend must agree on each side before
    # their difference is meaningful.  A mismatch is a bug in one of them, not a behavior
    # change, and must never be allowed to produce a receipt that claims equality.
    native_backend_equal = bool(
        old["reference"].get("ok")
        and old["wasm"].get("ok")
        and old["reference"]["result"] == old["wasm"]["result"]
        and old["reference"]["output"] == old["wasm"]["output"]
        and new["reference"].get("ok")
        and new["wasm"].get("ok")
        and new["reference"]["result"] == new["wasm"]["result"]
        and new["reference"]["output"] == new["wasm"]["output"]
    )
    return {
        "reference_result_equal": bool(result_equal),
        "reference_output_equal": bool(output_equal),
        "behavior_equal": bool(result_equal and output_equal and native_backend_equal),
        "wasm_result_equal": wasm_result_equal,
        "wasm_output_equal": wasm_output_equal,
        "native_backend_equal": native_backend_equal,
    }


def _side_execution_ok(side: Dict[str, Any]) -> bool:
    return bool(side["reference"].get("ok") and side["wasm"].get("ok"))


def receipt(old_source: str, new_source: str) -> Dict[str, Any]:
    old = _side(old_source)
    new = _side(new_source)
    comparison = compare(old, new)
    new_gate = new["gate"]["passed"]

    if not new_gate:
        verdict = "refuse_verification"
    elif not _side_execution_ok(new) or not _side_execution_ok(old):
        verdict = "refuse_execution_error"
    elif not comparison["native_backend_equal"]:
        verdict = "refuse_incomparable"
    elif not comparison["behavior_equal"]:
        verdict = "refuse_behavior_change"
    elif not old["gate"]["passed"]:
        verdict = "emits_with_unverified_base"
    else:
        verdict = "emits"

    return {
        "schema": SCHEMA,
        "scope": SCOPE,
        "old": old,
        "new": new,
        "comparison": comparison,
        "verdict": verdict,
        "build": "refuses" if verdict.startswith("refuse") else "emits",
    }


def _main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Refuse a build when an SVL edit changes observable behaviour.")
    parser.add_argument("old", help="base .svl source (or - for stdin)")
    parser.add_argument("new", help="patched .svl source (or - for stdin)")
    parser.add_argument("--indent", type=int, default=2)
    args = parser.parse_args(argv)

    def _load(path: str) -> str:
        if path == "-":
            return sys.stdin.read()
        with open(path, "r", encoding="utf-8") as handle:
            return handle.read()

    try:
        report = receipt(_load(args.old), _load(args.new))
    except BaseException as exc:  # noqa: BLE001
        print(json.dumps({"schema": SCHEMA, "error": f"{type(exc).__name__}: {exc}"},
                         indent=args.indent))
        return 2

    print(json.dumps(report, indent=args.indent))
    return 0 if report["build"] == "emits" else 1


if __name__ == "__main__":
    raise SystemExit(_main())