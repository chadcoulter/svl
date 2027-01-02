# Five new product wedges plus the existing MeshGate anchor

Status: Five new products are built and measured as product surfaces: #1
MergeGate v0.1.0 (12 product-surface tests, a working installed wheel/console path, and a real
allow/block matrix), #2 BuildReceipt v0.1.0 (25 product-surface tests, a 7-case
signed/tamper demo matrix, a working wheel/console path, and an allow/block
matrix), #4 WalletAudit v0.1.0 with a CLI/API, a synthetic weak/full
control matrix (20/20 weak `at_risk`, 0/20 full-nonce `no_recovery_observed`),
13 product-surface tests, and no-private-key reports by default, #5
ForensicReceipt v0.1.0 with `case`/`verify`/`demo`, a 12-test suite,
a no-plaintext-by-default report, and a synthetic found/not-found control, and
#6 BenchReceipt v0.1.0 with a 17-test suite, a synthetic 200k/2M demo, a CI
gate, and a working editable install/console path. #3 is the existing MZI Forge
product, the anchor, not a new one. There are no customer interviews, pricing,
TAM estimates, or willingness-to-pay data in this file. "Measured" means the
stated command/run in this repository produced the number; it is engineering
evidence, not market evidence.

MergeGate (#1) is the strongest build: it has a clear decision to change (block a
merge), a measured negative control, and a buyer who already owns the problem.
BuildReceipt (#2) is now built and measured as a build/publish attestation, but it
is still single-file; full verification runs in the same toolchain, while an
attestation-only mode checks the signature and file hashes without SVL. #3 is the best
hardware-domain story and the strongest measured prototype, but it is the existing
product, not a new one. #4 is a built surface with a measured synthetic
control pair (20/20 weak `at_risk`, 0/20 full-nonce `no_recovery_observed`).
#5 is a built evidence/report surface with a found/not-found demo and a
manifest check; it still needs real-case and chain-of-custody validation.
#6 is a general benchmark evidence/gate surface with a 17-test suite and a
synthetic demo; it is useful but has no measured market traction, and its v0.1
manifest is tamper-evident, not signed. #4, #5, and #6 are only worth pursuing
with a narrow, authorized buyer or a clear workflow decision.

---

## 1. MergeGate — agentic behavior-change gate for CI

**One line.** A CI gate that takes a base and patched repo, runs the build and the
reference/compiled execution on a pinned input corpus, and emits a machine-readable
receipt that the entrypoint's observable behavior is unchanged; it blocks the merge
when the receipt refuses.

**Product status.** Built as `product/mergegate` v0.1.0: CLI/API, JSON/Markdown
receipts, allow/block exit codes, a three-example demo matrix, and 12 product tests.
The wheel includes the four `.svl` examples; the installed console from outside the
source tree blocks the canonical behavior patch with exit 1 and allows the no-op
with exit 0. `mergegate --version` works without the SVL runtime; `check` needs the
SVL runtime from the repo.

**Assumed buyer and decision.** Platform/security/engineering leaders at companies
shipping AI coding agents. Current hypothesis: PR tests and human review miss
type-correct one-line behavior changes, so teams need an auditable merge gate rather
than another test suite. Falsifying question: will they change a merge rule for a
behavior receipt, or is it just another gate? This is assumed, not interviewed.

**What is measured (measured-now, this repo).** The 19-edit corpus on
`examples/sieve.svl` (18/19 gate pass, 11 effective behavior changes, 11/11 caught
after the gate passed, 0 missed, 0 false alarms, 12 receipt refusals, 7 emits, 2
out-of-scope emits) and the 1,016-mutation study (462 CAUGHT, 102 GATE_REFUSED,
139 EXEC_ERROR, 66 TIMEOUT, 247 NO_EFFECT, 0 MISSED, 0 emitted non-equivalent;
703 behavior-changing rows; 205/1,016 = 20.2% undecided; 82% of mutations from one
base; 8 workers, 15 s watchdog). Commands:
`python3 tools/semantic_receipt_study.py`, `tools/mutation_study.py`,
`tests/test_semantic_receipt.py`.

**Why it is a product and where it is not.** The product is the decision and the
auditable artifact, not the research idea. The receipt is differential execution over
the entrypoint, not an equivalence proof; it does not see uncalled helpers,
unexercised branches, or inputs outside the pinned corpus, and it has no built-in
execution timeout. The 19-edit corpus is curated; the mutation study is a generator,
not a sample of real AI patches. The current implementation is SVL-only. Those are
the kill risks.

**Business model hypothesis.** Per-repo/CI-seat SaaS, enterprise audit logs, paid
hardening. Pricing is a hypothesis; no WTP test exists. The strongest validation is
a design-partner pilot on real agent patches: measure detection, false positives,
time-to-merge, and whether the team actually blocks or allows the merge.

**Next milestone.** The product surface is built. The next milestone is a
design-partner pilot: 5–10 real repos, 100+ agent patches, a pinned input corpus,
and a pre-agreed false-positive/detection threshold. Exit: a written merge-rule
decision and a measured workflow-time/error change. Kill if false positives make
the team disable the gate or if buyers will not change the merge rule.

---

## 2. BuildReceipt — signed, reproducible build/package attestation

**One line.** A build attestation that binds source, interface, WAT, attested WASM,
AST/231-gate, verification layers, and a signer key into a receipt that a verifier
can check without trusting the build machine or the build metadata. BuildReceipt
builds twice and recompiles on verification. It is not a behavior gate; MergeGate
is that.

**Product status.** Built as `product/buildreceipt` v0.1.0: `build`, `verify`, and
`demo` commands; JSON/Markdown receipts; RSA-PSS/SHA-256 signing; unsigned receipts
refused by default; a 7-case demo matrix that prints its result (the CLI test
asserts the output); 25 product-surface tests; and a working wheel/console path.
The wheel includes the example and the console script. The
installed console works with SVL on `PYTHONPATH`; `buildreceipt --version` works
without SVL. `sieve` builds with `theorem: false` and verifies as
`allow_with_warning` (exit 0): the syntax/type layers pass and the artifact,
rebuild, signature, and layer checks pass. A theorem failure is a warning in
v0.1.0, not a build block. `verify --mode attestation-only` checks the signature
and file hashes without importing SVL or wasmtime; the CLI test proves a good
build allows there and that full mode reports `RUNTIME_MISSING` without SVL.

**Assumed buyer and decision.** Platform/security/release engineers and package
maintainers who publish or consume SVL packages. Current hypothesis: hashes and
signatures prove identity, but a release still needs a reproducible-build receipt
that a verifier can check without trusting the build machine. Falsifying question:
will they change a publish/install rule for a BuildReceipt, or is their need already
solved by their existing package manager? This is assumed, not interviewed.

**What is measured (measured-now, this repo).** A signed example build verifies
with 18/18 checks and exit 0. The demo matrix is 7/7: signed build allows; code-
section artifact tampering, a source body change, an interface change, and a
receipt tamper block; an unsigned receipt is refused by default and accepted only
with `--allow-unsigned`. A wrong public key blocks. Two builds of the same source
are byte-identical with matching artifact/AST hashes. The real `sieve` example
builds and verifies with 18/18 checks as `allow_with_warning` (theorem false), and
a source tamper blocks. The product tests add a missing artifact, a missing
receipt, a malformed receipt (exit 2), a re-signed bad schema, a missing public
key, and an invalid source (exit 2). The installed wheel was verified from outside
the source tree: demo 7/7, good build `allow` with 18 checks and exit 0, tampered
artifact `block` with exit 1. The combined suite is 88 passed (5 mesh + 4 2pi +
32 photonic + 10 product + 12 MergeGate + 25 BuildReceipt), with 7 semantic-receipt
tests separately. Commands: `buildreceipt demo`, `buildreceipt verify`, and the
BuildReceipt test module.

**Why it is a product and where it is not.** The decision is allow/block for a
build directory or publish, with a signed receipt and a fresh recompilation. Full
mode is in the same toolchain: it re-runs the SVL compiler and checks the embedded
attestation. Attestation-only mode has no SVL/wasmtime dependency, but it checks
only the signature and file hashes; it does not rebuild or verify the embedded
attestation. Neither mode is a separately implemented verifier, a public registry,
or an independent build auditor. v0.1.0 is single-file: imports are not resolved,
there is no dependency or build-cache support, and a theorem failure is a warning.
Those are the limitations that matter for a supply-chain sale. The next step is a
real multi-file/package pilot and, if the buyer requires it, an independent
rebuild/registry integration; attestation-only is not a substitute for that.

**Business model hypothesis.** Build-pipeline seats, attestation-as-a-service, or
enterprise audit retention. Pricing is a hypothesis; no WTP or TAM data exists.
Validation needs a real multi-file build system, a publisher who will let the receipt
gate a publish, and a measured false-block/true-block rate.

**Next milestone.** Run a 5–10 package pilot on real SVL repositories, including
multi-file projects or an explicit reason they are out of scope. Measure clean-build
false blocks, injected-tamper blocks, verify time, and whether a human changes a
publish/install decision because of the receipt. Add multi-file/project support and
an independent verifier or registry integration only if the pilot shows they are
the blocker. Define key management, rotation, and a theorem-warning policy.
Exit: a publisher allows or blocks a real build on the receipt, with a measured
false-positive rate. Kill if the single-file limit blocks every real package or if
no publisher will change a publish rule.

---

## 3. MeshGate — photonic MZI design-review gate (the anchor)

**One line.** A design-time gate that takes a target 4-mode (later 8/16-mode) MZI
mesh, synthesizes MZI angles, checks whether the shipped table can represent it,
runs the SVL mesh, and returns TABLE_VALID or TABLE_OUT_OF_RANGE with the table
error and the six indices.

**Assumed buyer and decision.** Photonic IC designers and quantum-hardware labs
doing design review, calibration, or pre-fabrication checks. Current hypothesis:
designers use optimizer estimates and do not have an explicit table-limit verdict;
a wrong mesh is expensive before fabrication. Falsifying question: does the verdict
change a design decision, or is it a nice report? Assumed, not interviewed.

**What is measured (measured-now, this repo).** `reports/mesh_synth.summary.json`:
20 cases, seed 7, 8 starts each; 20/20 exact real synthesis (max error 1.05e-15),
20/20 SVL/integer model agreement (max diff 0.0), 20/20 unitarity within 0.000612,
11/20 in-range for the 129-point 0..pi table, and 9/20 out-of-range with best local
table error 0.7331–1.9136. The 129 profile is 10.10 s total, 0.50 s/case.
`reports/mesh_synth_2pi.summary.json`: the 257-point 0..2pi profile is 20/20
table_ok, 20/20 exact real synthesis, 20/20 model agreement, 11/20 exact 0..pi
solutions, max table error 0.0144, 10.63 s total. The out-of-range sample is
0.9826 with the 129 profile and 0.0061 with the 2pi profile. 51 tests pass.
The product is 4-mode real SO(4), six MZIs; it has no complex units, noise,
calibration, multi-mode scaling, or hardware. The 2pi table is a measured proposed
profile, not a fabricated chip table.

**Why it is a product and where it is not.** The gate is useful because it refuses
what the table cannot represent and reports the error instead of hiding a bad fit.
The algorithm is commodity; the defensible assets are the measured table/model
behavior, the SVL-backed independent run, and the report/verdict taxonomy. It is not
yet a general photonic CAD tool. The 2pi profile is a proposal, not hardware evidence.

**Business model hypothesis.** Design-review subscription/API, foundry-specific
table profiles, calibration/handoff services. Pricing is a hypothesis. The next
validation is three design-partner interviews and one real pilot; measure whether
the out-of-range verdict changed a decision, plus time/error. Exit: a partner says
it would have caught a bad mesh before fabrication, or a measured workflow-time/error
improvement on a real mesh.

**Next milestone.** 8/16-mode or complex SO(N) extension with a published pass/error
table and an explicit statement of where the table/model stops; then a design-partner
pilot. The 4-mode/6-MZI parameterization remains the model limit.

---

## 4. WalletAudit — authorized weak-nonce / ECDH implementation audit

**One line.** An authorized security audit/detection service that checks ECDSA/EdDSA
implementations for nonce leakage, biased nonces, and weak RNG, using controlled
recovery proofs to confirm that a suspected weakness is real.

**Assumed buyer and decision.** Blockchain security teams, wallet/exchange providers,
and auditors. Current hypothesis: code review and fuzzing catch some bugs, but a
known-nonce-leak/recovery test gives ground truth and is easier to scope than a
general audit. Falsifying question: will they buy detection/audit, or only incident
response? Assumed, not interviewed.

**What is measured (measured-now, this repo).** WalletAudit v0.1.0 is a built
detector surface: a CLI and Python API that audit a secp256k1 public key and a
signature set at supplied nonce bounds, plus a synthetic demo and benchmark.
The 20-case matrix with 20 signatures per wallet recovers 20/20 weak (240-bit)
keys at the 240-bit bound and 0/20 full (256-bit) keys at the 240/224-bit
bounds. The 13 product tests include the weak control, the full-nonce control,
a tampered signature, a compressed public key, key-file consent/0600,
malformed input, exit codes, and benchmark rows. The default report contains
no private key; `--emit-key-file` requires `--i-own-this-key` and writes mode
0600. This is engineering evidence from synthetic data, not a detector accuracy
study on real wallets. The artifact is also dual-use; productizing it requires
explicit authorization, safe-harbor/legal review, and a narrow customer base.

**Why it is a product and where it is not.** High-interest domain and a real
measured control pair: the tool recovers the modeled weak case and does not
claim to recover full nonces. The moat is the audit workflow, the proof/control
design, and the key-free default, not the public lattice math. It is still a
synthetic control, not a production detector; false positives/negatives,
latency on real signature sets, and buyer willingness are unmeasured. The
go-to-market remains legally sensitive and needs a narrow authorized buyer.

**Business model hypothesis.** Audit engagements, detection SaaS for wallet teams,
certified test harnesses. Pricing is a hypothesis. Validation needs a controlled
nonce-leak benchmark with known-bad and known-good implementations, measured
detection/false positives, and a pilot with a blockchain security team. Kill if the
buyer only wants incident recovery, or if authorization/legal costs exceed the
segment.

---

## 5. ForensicReceipt — auditable password recovery report

**One line.** ForensicReceipt is an authorized IT/forensics evidence/report
surface: it records an existing hash-recovery result—target, algorithm,
wordlist/mask, candidate count, time, found/not-found, plaintext hash, and a
manifest—and verifies it, rather than being a speed demo or the attack core.

**Product status.** Built as `product/forensicreceipt` v0.1.0: `case`,
`verify`, and `demo` commands, a Python API, a 12-test product suite, a
no-plaintext-by-default report, and a synthetic found/not-found control. The
report layer does not run the attack; it consumes a result from an authorized
runner.

**Assumed buyer and decision.** Digital forensics labs, enterprise IT asset recovery,
and incident-response teams with legal process. Current hypothesis: the buyer values
an evidence-quality report and reproducibility more than raw cracking speed. Falsifying
question: will they pay for the audit trail, or is it just a tool? Assumed, not
interviewed.

**What is measured (measured-now, this repo).** `examples/hashcat_lite.md` and
`examples/bench_hashcat_parallel.py`/`.json`: 28 tests; 100,000 candidates 0.353 s
(~283k/s) and 1,000,000 candidates 3.518 s (~284k/s); C/OpenSSL 0.065 s (~1.53M/s);
Python hashlib 0.036 s (~2.77M/s); the SVL core is about 5.4x slower than C/OpenSSL
and 9.8x slower than Python for these small inputs. The 200,000-candidate parallel
run goes 7.930 s at 1 worker to 3.548 s at 8 workers (2.23x, efficiency 0.28) on 8
CPUs. The 4M-wordlist run measured 153.1 s / 26,129 candidates/s. The 1M run peaks
at 84.8 MB after the free-list fix. No GPU/OpenCL/hashcat device was available, so
hashcat itself was not measured. This is a verified-logic baseline, not a throughput
product. The ForensicReceipt product suite is 12 tests: the found/not-found demo,
manifest tampering, wrong/correct plaintext, target/plaintext consistency,
not-found behavior, the `case` CLI, 0600 report permissions,
`--include-plaintext`, invalid-case rejections, Markdown verification, and a
demo-control failure path.

**Why it is a product and where it is not.** The product is the evidence/report
layer, not the attack core. The measured hashcat-lite speed is a property of the
runner/core and is weak against GPU/ASIC hashcat and even a Python hashlib loop
for small inputs; multiworker efficiency is only 0.28. The possible moat is the
auditable report, the no-plaintext-by-default behavior, the manifest check, and
the explicit runner boundary—not raw cracking speed. The domain is dual-use and
the buyer must be authorized; a mass-recovery framing is not a defensible investor
story. The product has a forensics-specific evidence format and case workflow,
but it still needs real-case, chain-of-custody, and legal review.

**Business model hypothesis.** Per-case/forensic-lab licenses, audit/report
services, training. Pricing is a hypothesis. Validation is a pilot with a forensics
lab on a real case: measure time-to-report, acceptance, and whether the audit trail
changes a decision. Kill if the buyer only cares about GPU speed or if the legal/
authorization burden is too high.

---

## 6. BenchReceipt — verifiable benchmark evidence and CI gate

**One line.** A black-box receipt layer for benchmark commands: run a command N
times, record timings, exit codes, timeouts, and input/output hashes, commit a
manifest, verify it, compare two reports, and gate a CI job on a regression
limit.

**Product status.** Built as `product/benchreceipt` v0.1.0: `run`, `verify`,
`compare`, `gate`, and `demo` commands; a Python API; JSON/Markdown reports; a
17-test suite; a synthetic 200k/2M demo with verified source and comparison
reports; and a working editable install/console path. The sample outputs are in
`benchreceipt/reports/demo/` and are explicitly synthetic. The gate exits 0 on
pass, 3 on a valid regression, and 2 on invalid reports. Verification checks
the manifest, timing statistics, exit/timeout consistency, output stability,
and by default the referenced input/output files. The v0.1 manifest is
tamper-evident, not signed: someone who can rewrite the JSON and recompute the
manifest can forge it; stronger use needs external anchoring or a signature.

**Assumed buyer and decision.** Platform/infra/MLOps teams running benchmarks
in CI who need a portable receipt and a regression gate; adjacent
SRE/performance-observability and procurement/security teams. Current hypothesis:
teams already have a benchmark harness but lack an auditable receipt and a
simple pass/fail gate, so they will add BenchReceipt to one job rather than
replace their suite. Falsifying question: will they change a CI rule or retain
receipts because of the evidence, or is it just another report? Assumed, not
interviewed.

**What is measured (measured-now, this repo).** The 17 product tests pass,
covering real runs, manifest tampering, input/output hash checks, invalid exits,
timeouts, unstable outputs, comparison verdicts, invalid reports, source-link
detection, gate exit codes, the demo, and validation errors. The synthetic demo
produces baseline/candidate/comparison reports that verify (20/20 checks for the
reports and 9/9 for the comparison in the sample), and the gate returns 3 for
the 2M-workload candidate against the 200k baseline and 0 when the limit is
loosened. The installed console reports `benchreceipt 0.1.0`. The demo medians
are machine-specific and synthetic; they show the flow, not a performance
claim. The v0.1 manifest is tamper-evident but not authenticated.

**Why it is a product and where it is not.** The product is the decision
(accept/block) and the auditable artifact, not the timing engine. It is
command-agnostic, dependency-free, and fits existing CI; that is a real
adoption wedge. It is not a profiler, a representative-workload generator, or a
guarantee of reproducibility; it refuses to treat a failed run or unstable
output as a pass. The moat is not the runner—it is the receipt format,
verification/gate workflow, integrations, and any future signing/registry
layer. Without those, it is a useful utility.

**Business model hypothesis.** Open core with paid hosted verification/signing,
retention, team/SSO, and a receipt registry; or CI/enterprise integration.
Pricing and willingness to pay are unvalidated. The first validation is a pilot
where a team replaces a manual benchmark review with a gated CI check and a
retained receipt; measure time-to-first-receipt, gate adoption, false
regression/pass rates, and whether they want signing/retention.

**Next milestone.** Run 3–5 design partners on a real benchmark: add the gate
to one CI job, measure whether it blocks or allows a real change, and test
whether they will pay for signing/retention. Add optional Ed25519 signing and a
`verify --public-key` path only if pilots need trust. Kill if teams treat it as
a nice report and will not change a rule or retain the receipt.

---

## Rank and recommendation

1. **MergeGate** — clearest decision (block a merge), measured negative controls,
   and a buyer who already owns the problem. Weakness: SVL-only and 20.2% undecided
   in the mutation study. Build the smallest surface first.
2. **BuildReceipt** — now a built product surface: signed, reproducible
   build/package attestation with a working wheel, a 7-case tamper matrix, 25
   product tests, and an allow/block decision. It is still single-file; full
   verification is in the same toolchain, but attestation-only mode runs without
   SVL. Do not pitch it as SVL-only or as an independent rebuild/auditor.
3. **MeshGate** — best measured hardware-domain prototype and the strongest
   photonic-quantum narrative, but it is the existing product; the next step is a
   design-partner pilot and 8/16-mode/complex work, not a new company.
4. **WalletAudit** — high-interest domain and a built detector surface with a
   measured synthetic control pair, but legal/authorization and production
   validation remain the real barriers.
5. **ForensicReceipt** — built evidence/report surface with a 12-test suite and
   a found/not-found demo, but it still needs real-case and chain-of-custody
   validation. The hashcat-lite throughput is a runner property and a weakness
   for a speed pitch, not a moat.
6. **BenchReceipt** — the fifth new product surface: a command-agnostic
   benchmark evidence/CI-gate tool with a 17-test suite, a synthetic verified
   demo, and a working console path. It is a useful adoption wedge, not the
   strongest hardware/security story; its v0.1 manifest is tamper-evident but
   not signed, and there is no measured market traction.

## What I would not productize as a wedge

- **SVL as a general programming language.** It is a broad platform with an alpha
  language surface; investors would compare it to established languages and
  verification tools before the first customer. Use it as the implementation
  substrate, not the product.
- **hashcat-lite as a general cracker.** It is one hash, two attack styles, CPU-only,
  and slower than C/Python small-input baselines. It is a verified core and a
  workflow/audit asset, not a speed product.
- **A general quantum simulator.** General simulators exist and are crowded. The
  defensible wedge is the specific photonic mesh/table validation loop, not
  "we simulate quantum circuits."
- **BenchReceipt as a general benchmarking/profiling tool.** It is not a faster
  timer or a workload generator; it is an evidence and regression-gate layer.
  Pitch it as a receipt and gate around an existing harness, not as a
  replacement for hyperfine/asv/pyperf/perf.

## Next concrete step

Five new products are built: MergeGate, BuildReceipt, WalletAudit,
ForensicReceipt, and BenchReceipt. The next concrete step remains the MergeGate
real-repo pilot: take the installed console into 5–10 repositories that already
use AI coding agents, run it on a pinned corpus of 100+ real agent patches, and
measure detection, false positives, time-to-merge, and whether the team changes its
merge rule. Keep the 19-edit corpus and the 1,016-mutation study as regression
gates.

BuildReceipt's parallel next step is a 5–10 package pilot on real SVL
repositories, including multi-file projects or an explicit scope limit, with a
false-block/true-block measurement and a decision on whether a human changes a
publish/install rule.

WalletAudit still needs an authorized controlled benchmark and legal/authorization
review; ForensicReceipt needs a forensics-lab pilot; BenchReceipt needs 3–5 CI
design-partner pilots. #3 needs a design-partner pilot and 8/16-mode/complex
work. Do not start all five. Pick the one whose buyer decision and negative
control are clearest; for #3, whether a lab will gate a fab decision on a
computed table fit; for #4, whether a security team will accept a class/count
report under an authorization; for #5, whether a lab will buy an audit report
rather than a tool; for BenchReceipt, whether a team will change a CI rule or
retain a receipt because of the evidence. Until one pilot produces a
decision-changing measurement, the next step is MergeGate's real-repo pilot, not
another product.
