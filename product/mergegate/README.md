# MergeGate

Refuse an SVL build when a patch changes observable behavior.

MergeGate is a thin product surface around the measured SVL semantic receipt.
It takes a base `.svl` file and a patched `.svl` file, runs the compile gate and
the reference/compiled execution comparison, and returns a machine-readable
receipt with a build decision: allow, allow-with-warning, or block. The receipt
binds the source, WAT, and WASM hashes and the gate/execution evidence so a
verifier can inspect the decision without trusting the agent or the CI job that
made the edit.

The product is deliberately narrow. It is not a general language change gate,
a proof system, or a replacement for the compile gate.

## Status

Prototype v0.1.0. Simulation/receipt-only: there is no customer, no pilot, no
pricing, and no market-size study in this repository. The measured claims below
are code/test/run results, not market evidence.

The core receipt is measured on a curated 19-edit corpus and a 1,016-mutation
study. This wrapper adds the product CLI, JSON/Markdown reports, the example
matrix, and installed-command tests. The product has not been run on a real
AI-generated patch corpus or a real CI system.

## What it does

```
base.svl  +  patched.svl
  -> compile gate on both sides
  -> reference interpreter + compiled WASM on both sides
  -> require the two backends to agree on each side
  -> compare observable result and stdout
  -> emit a receipt and a build decision
```

Verdicts:

- `emits` — both sides pass the gate, execute on both backends, the backends
  agree, and the observable result is identical. Decision: allow.
- `emits_with_unverified_base` — the patch passes and is behaviorally unchanged,
  but the base did not pass the gate. Decision: allow-with-warning; the report
  carries `warning: true`.
- `refuse_verification` — the patched side failed the compile gate.
- `refuse_execution_error` — at least one side failed to execute or the receipt
  could not complete a clean comparison.
- `refuse_incomparable` — the reference and compiled backends disagreed on a
  side. This is never treated as a clean equality.
- `refuse_behavior_change` — the patch passes the gate and executes, but its
  observable result differs from the base. This is the canonical gap the product
  closes.
- `INVALID_INPUT` / `INTERNAL_ERROR` — the inputs are missing/unreadable/empty,
  or the receipt engine failed unexpectedly.

Exit codes: `0` allow (including allow-with-warning), `1` block, `2` invalid
input, `3` internal error. The exit code is the CI signal; the JSON/Markdown
report is the audit trail.

## Quickstart

From the repository root:

```bash
PYTHONPATH=product/mergegate:. python3 -m mergegate --version

# The canonical gap: the gate passes, the receipt blocks.
PYTHONPATH=product/mergegate:. python3 -m mergegate check \
  product/mergegate/mergegate/examples/base.svl \
  product/mergegate/mergegate/examples/behavior_change.svl \
  --out /tmp/mergegate/behavior.json --format json
echo $?   # 1

# A no-op rename emits.
PYTHONPATH=product/mergegate:. python3 -m mergegate check \
  product/mergegate/mergegate/examples/base.svl \
  product/mergegate/mergegate/examples/noop_rename.svl \
  --out /tmp/mergegate/noop.json --format json
echo $?   # 0

# Run the product demo matrix.
PYTHONPATH=product/mergegate:. python3 -m mergegate demo --out /tmp/mergegate/demo --format both
```

Optional package install (editable, from the repository root):

```bash
pip install -e product/mergegate
mergegate --version
mergegate check base.svl behavior_change.svl --out /tmp/behavior.json
```

The package requires the SVL compiler/runtime and `svl.semantic_receipt` from this
repository. It is a product surface for this repo, not a standalone wheel without
the SVL implementation. The installed-console test copies the inputs outside the
source tree and runs the console command from that directory with the repository
root on `PYTHONPATH`; that is the intended deployment shape for this prototype.

## Example result

The checked-in examples are:

- `base.svl` — the sieve example.
- `noop_rename.svl` — `total` renamed to `acc`; source and WAT hashes change,
  behavior does not. Expected `emits`.
- `behavior_change.svl` — `n += 30` changed to `n += 31`; the static gate passes,
  the output changes. Expected `refuse_behavior_change`.
- `type_error.svl` — `main` returns `bool` instead of `int`; the gate refuses.
  Expected `refuse_verification`.

The demo writes `report_noop`, `report_behavior`, and `report_type_error` reports
in JSON and Markdown. The behavior report is the investor-facing negative control:
the gate passes, the receipt refuses, and the JSON records both the gate status
and the differing reference/WASM outputs.

## Measured evidence

Core receipt (this repository):

- 19-edit curated corpus on `examples/sieve.svl`: 18/19 gate pass, 11 effective
  behavior changes, 11/11 caught after the gate passed, 0 missed, 0 false alarms,
  12 receipt refusals, 7 emits, 2 out-of-scope emits.
- 1,016 mutations: 462 CAUGHT, 102 GATE_REFUSED, 139 EXEC_ERROR, 66 TIMEOUT,
  247 NO_EFFECT, 0 MISSED, 0 emitted non-equivalent. 703 behavior-changing rows;
  205/1,016 (20.2%) were undecided (execution errors or timeouts), and 82% of
  mutations came from one base.
- Commands: `python3 tools/semantic_receipt_study.py`,
  `tools/mutation_study.py`, `tests/test_semantic_receipt.py`.

Product surface: this package adds the CLI, the allow/block exit codes, the
JSON/Markdown reports, the three-example matrix, the installed-console test, and
the core-study regression test. The product tests are in
`product/mergegate/tests/test_mergegate.py`.

The core corpus is curated; the mutation study is a generator, not a sample of
real AI-generated patches. The 20.2% undecided rate is the number that has to
shrink before this can carry an audit claim. The receipt is differential execution
over the entry point, not an equivalence proof; it does not see uncalled helpers,
unexercised branches, or inputs outside the program's own execution. There is no
external input corpus and no built-in timeout.

## Scope and limits

- SVL-only, self-contained entry points. The current receipt has no external input
  corpus; the program's own execution is the compared workload.
- Differential execution, not equivalence proof. Uncalled helpers, unexercised
  branches, and unread inputs are outside the verdict.
- No built-in execution timeout; the caller must supply a CI watchdog.
- The product does not replace the compile gate, the SMT layer, or a test suite.
- No customer, pilot, pricing, or WTP data.

## Tests

```bash
PYTHONPATH=product/mergegate:. python3 -m pytest -q product/mergegate/tests/test_mergegate.py
```

The tests cover the no-op emit, the canonical behavior-change block, the static
type-error block, the source API, missing input, JSON/Markdown reports, the CLI
exit codes, the demo matrix, the installed console from outside the source tree,
and the 19-edit core-study regression. The package adds 12 product-surface tests.
The combined measured suite is 63 passing: 5 mesh + 4 2pi + 32 photonic + 10 MZI
Forge + 12 MergeGate.

### Installed-artifact check

Built a wheel, confirmed the four `.svl` examples are packaged, installed the wheel
to `/tmp`, and ran from `/tmp` with the repository root on `PYTHONPATH`:

- `python3 -m mergegate --version` -> `mergegate 0.1.0`.
- `python3 -m mergegate demo --out /tmp/mergegate_wheel_demo --format both` ->
  `emits` / `refuse_behavior_change` / `refuse_verification`, exit 0, six reports.
- Wheel check with runtime: `check base.svl behavior_change.svl` -> exit 1 /
  `refuse_behavior_change`; no-op -> exit 0 / `emits`.
- Wheel check without the SVL runtime: exit 2 / machine-readable
  `RUNTIME_MISSING` instead of a traceback.
- The editable console script `mergegate check` from a directory outside the source
  tree with inputs copied there returns exit 1 and `refuse_behavior_change` for the
  behavior patch, and exit 0 / `emits` for the no-op.
- The wheel console script
  `/tmp/mergegate_wheel_install/bin/mergegate check` with runtime returns exit 1 /
  `refuse_behavior_change`; without runtime it returns exit 2 / `RUNTIME_MISSING`.

`mergegate --version` works without the SVL runtime on `PYTHONPATH` because the
constant/help path is lazy. `mergegate check` needs the SVL compiler/runtime from
the repository; this is a product surface for this repo, not a standalone wheel.
If the runtime is missing, `mergegate check` prints a machine-readable
`RUNTIME_MISSING` report and exits 2 instead of a traceback.

## Files

- `mergegate/core.py` — receipt wrapping, decisions, exit codes, JSON/Markdown reports.
- `mergegate/constants.py` — version/schema/limitations, with no SVL import so `--version` works without the runtime.
- `mergegate/cli.py` — `mergegate check` and `mergegate demo`.
- `mergegate/demo.py` — the three-example matrix and report writer.
- `mergegate/examples/` — the base and three mutated SVL inputs.
- `tests/test_mergegate.py` — product-surface tests.
- `INVESTOR.md` — the investor memo, including what is not proven.
- `pyproject.toml` — installable console script.
