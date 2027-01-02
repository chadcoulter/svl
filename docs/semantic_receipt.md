# Semantic edit receipts

Status: working prototype, measured on a 19-edit curated corpus. This is a mechanism and a
regression check, not a statistical estimate and not a proof system.

## The gap

SVL's compile gate is a set of static checks: AST policy, types, provable out-of-bounds and
division-by-zero, contracts, refinements, linear use, kinds, vec bounds, and module specs. It
runs on every compile and refuses to build when it finds a problem.

The gate cannot see every change. These edits are type-correct, in bounds, and satisfy every
contract, and the gate passes all of them:

- `n += 30` → `n += 31`
- `return total` → `return 0`
- counting primes → counting composites
- `is_composite[k] = 1` → `is_composite[k + 1] = 1` (when `k == n`, the OOB is a runtime trap
  rather than a provable static fact)

A build gate that says "it compiles and type-checks" is not a change gate. For AI agents the
dangerous failure mode is exactly this: a one-line patch that is legal, builds, and silently
changes what the program does.

## What the receipt does

Given a base source and a patched source, `svl.semantic_receipt.receipt`:

1. runs the compile gate on both sides and records the problems;
2. runs both sides through the reference interpreter and through the compiled WASM, capturing
   the return value, stdout, and success/failure;
3. requires the reference interpreter and the compiled backend to agree on each side. A
   disagreement is incomparable, not a clean equality;
4. compares the observable results (return value and stdout) between the old and new sides;
5. returns a verdict:

| verdict | meaning | build |
|---|---|---|
| `refuse_verification` | the new side fails the gate or cannot be checked | refuses |
| `refuse_execution_error` | either side fails to execute (new trap, bad code) | refuses |
| `refuse_incomparable` | reference and backend disagree on a side | refuses |
| `refuse_behavior_change` | gate passes, both execute, but the observable result differs | refuses |
| `emits_with_unverified_base` | behavior is equal, but the base side did not pass the gate | emits, flagged |
| `emits` | gate passes, both sides execute, backends agree, observable result is identical | emits |

The receipt also binds, per side: the source SHA-256, the WAT SHA-256, the WASM SHA-256, the
gate status, the reference result/output, the wasm result/output, and the comparison flags. The
CLI (`python -m svl.semantic_receipt old.svl new.svl`) prints the JSON and exits 1 on any
refusal, so it can sit in a build or pre-merge check. The evidence is inspectable without
trusting the agent that made the edit: the hashes can be recomputed and the comparison rerun.

This is **differential execution**, not equivalence proof. It says what the program's own
entry point does with the inputs the program itself uses. It does not see paths the entry
point does not take, helper functions the entry point does not call, or inputs the program
does not read. A change that preserves the observed vector passes by design; that is the
definition of "no observed change", not a claim of semantic equivalence.

## Measured result: 19 edits on `examples/sieve.svl`

`python3 tools/semantic_receipt_study.py` applies 19 labelled edits to the sieve example and
records, for each, whether the gate passes and what the receipt does. The measured summary:

| measure | value |
|---|---|
| edits | 19 |
| gate passes / refuses | 18 / 1 |
| effective behavior changes | 11 |
| no-effect edits | 8 |
| caught after the gate passed | 11 / 11 |
| missed | 0 |
| false alarms | 0 |
| canonical gate-pass / behavior-change case | caught (`n += 30` → `n += 31`) |
| type-error control (gate refuses) | gate refusal, not a receipt false alarm |

The 11 behavior changes are refused with `refuse_behavior_change` or `refuse_execution_error`.
The 8 no-effect edits are emitted (or, for the type error, refused by the gate). The two
loop-boundary rows (`i * i <= n` → `i * i < n` and `p <= n` → `p < n`) are labelled
out-of-scope in the study because they differ only on inputs outside the pinned set
(10/40/70/100): they are changes on unpinned inputs, and the receipt correctly emits because
the pinned execution is identical. That is the receipt's stated non-claim, not a pass on
those inputs.

This is a curated smoke corpus over one program with one input set. It demonstrates the
mechanism and is a regression check for the tool. It is not an estimate of real-world
detection rates, and 11/11 on 11 behavior changes is not a statistical result.

## Run it

```bash
# Full corpus study; writes reports/semantic_receipt_study.json
python3 tools/semantic_receipt_study.py

# The unit tests (include the study regression)
python3 -m pytest tests/test_semantic_receipt.py -q

# The CLI: exit 0 emits, exit 1 refuses
python -m svl.semantic_receipt old.svl new.svl
```

## Measured: 1,016 mutations (2026-12-08)

`tools/mutation_study.py` over the three examples, seeded generator (seed 20261208), 8 workers,
15 s per-mutation watchdog. Row-level data: `reports/mutation_study_all.jsonl`; the run
reproduced the earlier 1,016-mutation counts exactly, so it is at least self-reproducible.

| classification | n | meaning |
|---|---:|---|
| CAUGHT | 462 | gate passed, behavior changed, receipt refused |
| GATE_REFUSED | 102 | behavior changed, but the gate refused before the receipt was reached — a completeness gap, not a detection |
| EXEC_ERROR | 139 | the mutated program did not run on both backends |
| TIMEOUT | 66 | no return before the watchdog (non-terminating edits) |
| NO_EFFECT | 247 | behavior unchanged; a refusal here would be a false alarm |
| MISSED | 0 | gate passed, behavior changed, receipt emitted |
| emitted non-equivalent | 0 | — |

462 + 102 + 139 = 703 rows the reference called behavior-changing. 205 of 1,016 (20.2%) were
never decided: 139 execution failures and 66 non-terminating edits. So "0 missed" is a statement
about decided rows only, and 20.2% undecided is the number that has to shrink before this can
carry an audit claim.

Two-engine check: `native_backend_equal` is false on all 241 rows where the compiled WASM
disagreed with the reference (the 102 refusals and 139 errors) and true on all 775 decided rows.
It never contradicted a row that had already been decided, so here it is a guardrail against a
compiler bug becoming a false acceptance, not an additional detector. "Two engines" is not
"two independent oracles": both implement the same language, and the behavior comparison that
produces the verdicts is the reference's.

Scope caveat: one base (photonic_qminsky_teleport) supplies 833 of 1,016 mutations (82%). This
is a reproducibility check on a generator, not a benchmark of behavior-change detection in
general. Also, `timeout_rows` counts edits that did not return; it is not the watchdog value.

## Non-claims

- **Not a proof.** This is differential execution over the entry point's own execution. It is
  not a theorem prover, a fuzzer, or a complete test suite. The Z3 SMT path remains separate
  and opt-in for `assert` discharge.
- **Not a full input oracle.** The example is self-contained; a program that reads input needs
  a supplied corpus. This version does not have one, so an input-driven program's receipt
  covers only the execution the program performs on its own inputs.
- **Not coverage-aware.** A change in an uncalled helper, an unexercised branch, or a different
  input is invisible. The two out-of-scope loop rows are exactly this limitation, measured.
- **Not a substitute for the gate.** The gate still runs and is reported per side. The receipt
  is an additional execution check, not a replacement for static verification.
- **Not a product guarantee.** The 19-edit corpus is curated. A real deployment needs a
  maintained input corpus, a build harness for the target language/runtime, and a policy for
  what counts as observable (stdout, exit code, return value, side effects). This prototype
  uses return value + stdout and a self-contained example.

## Why the artifact matters

The useful property is not the name: it is that "it builds" becomes "it builds and the
observable result on the pinned execution is identical", with a machine-readable receipt that
a verifier can recompute independently. For AI-agent code changes, that is a checkable gate
between proposal and merge. The honest framing is that this is a specialized form of
differential/behavioral regression testing with a build gate and an auditable artifact; the
novelty is the packaging and the measured gap, not the underlying idea of comparing behavior.