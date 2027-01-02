# MergeGate — investor memo (v0.1, prototype)

**Status:** engineering prototype, not a company. No customer, no pilot, no
hardware, no revenue, no market-size study, and no willingness-to-pay data. This
memo separates measured engineering from unvalidated business assumptions.

## One-line

A CI gate that takes a base and patched SVL source, runs the compile gate and the
reference/compiled behavior receipt, and emits an auditable allow/block decision
so a merge is refused when a type-correct patch changes observable behavior.

## The gap

The compile gate catches static problems, but it passes a patch like `n += 30` to
`n += 31`: the program still type-checks, stays in bounds, and satisfies its
contracts, yet the output changes. AI coding agents make that failure mode more
common, and a normal PR test suite may not compare the entrypoint's observable
result on a pinned execution. The gap is the missing check between "it builds"
and "it means the same thing."

## Assumed buyer

Platform/security/engineering leaders at companies shipping AI coding agents.
Current hypothesis: they rely on PR tests and human review, and they need an
auditable merge gate rather than another test suite. Falsifying question: will
they change a merge rule for a behavior receipt, or is it just another gate? This
is assumed, not interviewed.

## What is measured

Measured-now in this repository, not market evidence:

- 19-edit curated corpus on `examples/sieve.svl`: 18/19 gate pass, 11 effective
  behavior changes, 11/11 caught after the gate passed, 0 missed, 0 false alarms,
  12 receipt refusals, 7 emits, 2 out-of-scope emits.
- 1,016-mutation study: 462 CAUGHT, 102 GATE_REFUSED, 139 EXEC_ERROR, 66
  TIMEOUT, 247 NO_EFFECT, 0 MISSED, 0 emitted non-equivalent. 703 behavior-changing
  rows; 205/1,016 (20.2%) undecided (execution errors or timeouts); 82% of
  mutations from one base; 8 workers, 15 s watchdog.
- Product surface: 12 tests covering the no-op emit, the canonical behavior block,
  the static type-error block, missing input, JSON/Markdown reports, CLI exit
  codes, the demo matrix, the installed console from outside the source tree, and
  the core-study regression. Combined measured suite: 63 passing.
- Installed artifact: wheel includes the four `.svl` examples; a wheel installed to
  `/tmp` runs from `/tmp` and writes six reports; wheel `check` with runtime returns
  exit 1 / `refuse_behavior_change` for the behavior patch and exit 0 / `emits` for
  the no-op; wheel `check` without the runtime returns exit 2 / `RUNTIME_MISSING`;
  the editable console script returns exit 1 / `refuse_behavior_change` and exit 0 /
  `emits`; `mergegate --version` works without the SVL runtime.

Commands: `python3 tools/semantic_receipt_study.py`,
`tools/mutation_study.py`,
`pytest -q product/mergegate/tests/test_mergegate.py`.

The corpus is curated; the mutation study is a generator, not a sample of real
AI-generated patches. The 20.2% undecided rate is the number that has to shrink
before this can carry an audit claim.

## Why defensible — and where it is not

The defensible assets are the decision boundary and the audit artifact: the receipt
binds source, WAT, and WASM hashes, gate status, both backends' execution, and the
behavioral comparison; the canonical negative control is real; the exit codes and
JSON/Markdown reports make it CI-ready. The packaging and measured gap are the
product.

Where it is not: it is SVL-only, self-contained entry points only, and differential
execution over the entry point. It does not see uncalled helpers, unexercised
branches, or inputs outside the program's own execution. There is no external input
corpus and no built-in timeout. The two backends are not independent oracles: they
implement the same language, and the behavioral comparison is the reference's. The
19-edit corpus is curated, and the mutation study is a generator; neither is a
real-AI-patch detection-rate estimate. This is not an equivalence proof.

## Business model hypothesis

Per-repo/CI-seat SaaS, enterprise audit logs, paid hardening, and perhaps a
third-party verification service. Pricing is a hypothesis; there is no WTP test.
The strongest validation is a design-partner pilot on real agent patches: measure
detection, false positives, time-to-merge, and whether the team actually changes
the merge rule.

## Market and competition (honest gaps)

No TAM/SAM/SOM and no buyer interviews. The narrow buyer set is companies with AI
coding agents and a merge gate. Existing tools include CI test gates, mutation
testing, property-based testing, coverage gates, LLM review, and platform
policy-as-code. The wedge is an auditable behavior receipt, not "more tests." If an
existing tool already blocks on a behavior receipt at acceptable cost, the wedge is
false.

## Roadmap with measured exit criteria

- v0.1 (built): CLI/API, JSON/Markdown receipts, allow/block exit codes, three
  examples, 12 tests, 63 combined passing. Exit: installed wheel/console verified.
- v0.2: real-repo pilot, 5–10 repos, 100+ agent patches, pinned corpus, detection
  and false-positive/time-to-merge measurement. Exit: a written merge-rule decision.
- v0.3: input-corpus support and a multi-language adapter boundary. Exit: measured
  coverage and false-positive target on a real corpus.
- v1.0: independent verifier/audit service. Exit: a third-party verifier accepts a
  good build and rejects a tampered one without the original toolchain, plus a paid
  pilot.

## What is proven / not proven

Proven: the canonical gate-pass/behavior-change gap is caught; the curated corpus
has 0 missed and 0 false alarms; the product CLI/reports/installed artifact work;
the 19-edit and 1,016-mutation regressions pass; 63 tests pass.

Not proven: real AI-patch detection rate; false-positive rate; willingness to pay;
that teams change merge rules; multi-language support; independent verification;
that the 20.2% undecided rate is acceptable.

## Risks and mitigations

- **20.2% undecided.** Mitigation: CI watchdog, triage workflow, and a measured
  reduction target; do not present the current number as an audit guarantee.
- **SVL-only.** Mitigation: keep the receipt/verifier boundary and add an adapter;
  if no adapter, narrow the buyer to SVL shops or kill.
- **Curated/generator evidence.** Mitigation: real-repo pilot with pre-agreed
  thresholds; kill if detection or false positives fail.
- **No independent verifier.** Mitigation: third-party verifier spike; without it,
  the product is a test gate, not an attestation.
- **Buyer may not change the merge rule.** Mitigation: pilot; kill if the team will
  not act on the block.
- **No team/advisor/company signal.** Mitigation: design-partner conversations and
  a named technical advisor; not a fundraise.

## What would make this investable

A paid or signed pilot with a real repository/team, a measured detection/false-
positive/time-to-merge change, a written merge-rule decision, and a path to
multi-language/independent verification. The strongest single artifact: "we blocked
a patch that would have changed behavior, and the receipt let us audit it."

## Next 90 days

1. Three design-partner interviews; document the current merge workflow and the
   cost of a bad patch.
2. One pilot on 5–10 repositories and 100+ real agent patches; measure.
3. Add a CI action/JSON schema and an independent-verifier spike.
4. Run a willingness-to-pay test. No fundraise ask is appropriate at this stage.
