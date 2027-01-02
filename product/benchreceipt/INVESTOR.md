# BenchInvestor memo: BenchReceipt

**One line:** BenchReceipt turns a benchmark command into a verifiable receipt:
what ran, how long it took, whether the inputs/outputs changed, and whether a
candidate is slower than a baseline beyond a stated tolerance.

**Status:** working v0.1.0 local CLI and Python library. No external customers,
no signed reports, no hosted service. This memo is a product/evidence memo, not
a claim of traction.

## Problem

Performance claims are usually delivered as numbers in a PR comment or a
spreadsheet. That makes them hard to check:

- The reader cannot tell whether the report and the artifact are the same run.
- Inputs, working directories, and environment changes are easy to lose.
- A benchmark that writes different output on each run can hide instability.
- CI teams want a regression gate, but most tools only print a table.
- Procurement, security, and platform teams increasingly need evidence, not
  assertions.

Existing tools are good at measuring. They are less good at making the
measurement a portable, checkable object with a clear pass/fail contract.

## Product

BenchReceipt is a black-box receipt layer around any command:

1. Run the command N times after warmup.
2. Record timings, exit codes, timeouts, stdout/stderr hashes, and input/output
   file hashes.
3. Commit the evidence to a deterministic manifest.
4. Verify the manifest and the referenced files.
5. Compare two reports with a relative tolerance.
6. Use a CI gate that exits 0 (pass), 3 (regression), or 2 (invalid evidence).

The core design choice is **evidence, not optimization**. BenchReceipt does not
tune the command or tell you how to make it faster. It makes the measurement
auditable. That fits teams that already have a benchmark harness and need a
reliable receipt and gate.

The demo is synthetic: the same Python expression at 200k and 2M iterations.
It exercises the full flow and verifies the reports. It is not a benchmark of
a real workload and should not be cited as one.

## What is already built

- `benchreceipt run`: execute a command with warmup, repetitions, per-run
  timeout, optional target, input/output hashes, and a JSON report.
- `benchreceipt verify`: check the manifest, timing statistics, exit codes,
  timeouts, and by default the referenced input/output files.
- `benchreceipt compare`: verify two reports, compute the ratio, and classify
  faster / within tolerance / slower with its own manifest and optional source
  links.
- `benchreceipt gate`: CI exit-code wrapper (0 pass, 3 regression, 2 invalid).
- `benchreceipt demo`: a reproducible synthetic end-to-end example.
- 17 tests covering real runs, tampering, input/output checks, invalid exits,
  timeouts, unstable outputs, comparison verdicts, invalid reports, source
  links, gate exit codes, the demo, and validation errors.

The code is a single local Python package with no required third-party
dependencies beyond the standard library. That is a deliberate start: easy to
audit, easy to vendor into a CI image, and easy to extend.

## Why this could be interesting

- **It fits existing workflows.** It wraps commands already in CI, so adoption
  does not require replacing a benchmark suite. A team can add it to one job
  and get a receipt and gate immediately.
- **The evidence format is portable.** JSON plus a hash manifest is easy to
  archive, diff, and verify in different tools. It can sit alongside
  hyperfine/asv/pyperf/Google Benchmark output rather than replacing them.
- **The gate is a concrete wedge.** A CI team cares about a failing build more
  than a report format. A 5% regression gate with clear exit codes is an
  easy first integration.
- **It creates a natural trust layer.** Once receipts are common, the next
  products are signing, a registry, retention, team views, and procurement
  packages. The CLI is the beachhead; the trust/registry layer is the potential
  business.
- **The timing engine is not the moat.** The moat, if there is one, is the
  evidence format, the verification/gate workflow, integrations, and the
  trust/registry layer. That is a better place to build than a faster timer.

## Why it might not be interesting (stated plainly)

- A black-box runner plus hashes is close to existing tooling. Without a
  trusted signature/registry or a workflow advantage, it can be a useful
  utility rather than a company.
- The timing problem is hard and environment-dependent. BenchReceipt does not
  solve noise, CPU frequency, container limits, or representative workloads.
  It only records what happened and refuses to call a failed run a pass.
- Monetization is unproven. Open-core CLI + hosted verification/signing is a
  hypothesis, not a validated pricing model.
- The demo is synthetic. It shows the mechanics, not market demand.

The thesis to test: teams will pay for **trusted, retained, comparable
receipts** (signing, registry, team/CI integration) more than for the local
runner itself. The local runner is the wedge; the trust layer is the business.

## Market and customer

Bottom-up, the initial customers are platform/infra/MLOps teams that run
performance benchmarks in CI and need a regression gate and an audit trail.
Adjacent buyers: SRE/performance-observability teams, AI inference teams
benchmarking serving cost/latency, open-source maintainers with performance
claims, and procurement/security teams that need evidence.

This is a broad market with many entry points; no TAM is claimed here. The
right next step is 3–5 design partners, not a large market study.

## Business model hypotheses

1. **Open core:** free local CLI and library; paid hosted verification,
   signing, retention, team/SSO, and a receipt registry.
2. **CI/enterprise integration:** cloud/CI plugins, policy-as-code thresholds,
   audit exports, and support.
3. **Trust/registry:** signed receipts, reproducible-run attestations, and a
   way to compare claims across teams/contracts.

The first revenue event should be a paid pilot where a team replaces a manual
benchmark review with a gated CI check and a retained receipt. Track time to
first receipt, gate adoption, false-positive/negative rate, and whether the
team wants retention/signing.

## Competition and differentiation

- **hyperfine / asv / pyperf / Google Benchmark:** strong measurement and
  reporting tools. BenchReceipt is not a replacement; it is a receipt and gate
  around a command, with file hashes and a portable manifest.
- **CI-native regression tools:** often tied to one CI system or one workload
  format. BenchReceipt is command-agnostic and can wrap either.
- **Internal platform tools:** they may be better integrated, but they are
  usually not portable or independently verifiable. The open receipt format
  is the differentiator.

The honest positioning: a small, auditable evidence layer that can sit next
to existing benchmarks. The moat depends on becoming the default receipt
format and adding trusted verification, not on the runner.

## 90-day plan

1. **External pilots (weeks 1–4):** 3–5 teams run the demo/gate on a real
   benchmark. Capture the exact command, the false positives, and what they
   need to trust the receipt.
2. **Harden the wedge (weeks 3–8):** add optional Ed25519 signing, a
   `verify --public-key` path, CI examples, and a baseline/candidate retention
   workflow. Keep the local tool dependency-free.
3. **Productize the gate (weeks 6–12):** policy configuration, exit-code
   contracts, JSON/Markdown outputs, and a hosted verification endpoint.
4. **Measure:** time to first receipt, percentage of CI jobs with a gate,
   false regression rate, and pilot willingness to pay for retention/signing.
5. **Decide:** if pilots want the trust layer, build the registry/hosted
   service; if they only want the CLI, focus on distribution and integrations
   rather than a platform.

## Success metrics

- Time from command to a verified receipt (target: under a minute for a
  typical CI job).
- Gate adoption: percentage of target teams' relevant benchmark jobs.
- Evidence integrity: zero unverified receipts accepted by the gate.
- Trust: pilot teams using signing/retention, or asking for it.
- Quality: false regression rate on known-good candidates; false pass rate on
  known regressions.

## Risks and mitigations

- **Forgeability without a signature.** Mitigate with optional signing and
  external anchoring; document that the v0.1 manifest is tamper-evident, not
  authenticated.
- **Timing noise and bad benchmarks.** Mitigate with warmup, repetitions,
  explicit targets, stable-output requirements, and clear documentation that
  the tool does not fix workload representativeness.
- **Competition/commoditization.** Mitigate by owning the receipt/gate
  workflow and integrations, not the timing loop.
- **Open-core monetization uncertainty.** Test paid pilots before building a
  large platform.
- **Operational overhead.** Keep the local tool simple and dependency-free;
  make hosted features opt-in.

## Ask / next decision

If the goal is to turn this into a venture-scale company, the next step is not
more local features. It is a small number of real pilots, a signing/trust
decision, and a clear answer to: will teams pay for retained, trusted,
comparable receipts? The current prototype is strong enough to run that test;
it is not yet evidence that the market will pay.