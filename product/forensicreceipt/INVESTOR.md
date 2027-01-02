# ForensicReceipt — investor memo

One line: ForensicReceipt turns an authorized hash-recovery result into an
auditable evidence report—target, algorithm, wordlist/mask, candidate count,
elapsed time, found/not-found, a plaintext hash, and a manifest commitment—
without exposing the plaintext by default.

Status: built product surface v0.1.0 — `case`, `verify`, and `demo` commands,
a Python API, a 12-test product suite, and a synthetic found/not-found control
pair. This is not a shipped SaaS. There are no customers, no pricing, and no
market evidence.

## Buyer and decision (assumed, not interviewed)

Buyer: a digital forensics lab, enterprise IT asset-recovery team, or
incident-response group that needs a defensible, reproducible record of an
authorized hash-recovery result. The buyer already has a runner (hashcat, an
in-house tool, or the repository's SVL `hashcat-lite` core); ForensicReceipt is
the evidence/report layer around that result.

Decision changed: accept or reject the recovery record for the case file, and
require the manifest check before the result is used in a report or a
customer-facing finding. The product is a scoped evidence tool, not a
platform.

This is a hypothesis. There are no interviews and no willingness-to-pay data.

## Why it could be defensible

- The measured pain in recovery work is often not the hash attack; it is
  proving what was run, on what input, for how long, and what was recovered.
  ForensicReceipt makes that record explicit and tamper-evident.
- The default report withholds the plaintext and keeps only its SHA-256. That
  is a better default for a case file than shipping the secret in the report.
- The manifest covers every evidence field, including the note, so a
  well-meaning but careless edit changes the hash and fails verification.
- The product deliberately does not run the attack. It is not competing with
  hashcat on speed; it is adding a trust/report layer. That reduces the
  dual-use surface and keeps the claim narrow.
- The negative control is real: the demo has a found case and a not-found
  case, and the not-found report has no plaintext hash. A report system that
  cannot represent "not found" is not a forensic report.

## Measured evidence (engineering, this repository)

- `hashcat-lite` attack core: **28 passing tests**, including wordlist and
  mask modes, charset edges, limits, wrong targets, negative controls, a
  1,000,000-candidate memory regression, and line-cap rejection.
- Measured on this machine: 100,000 candidates 0.353 s (~283k/s); 1,000,000
  candidates 3.518 s (~284k/s); the fixed core peaks near 84.8 MB at 1M,
  versus ~1 GB before the free-list fix. These are the attack-core numbers,
  not ForensicReceipt's runtime.
- ForensicReceipt: **12 passing tests** covering the demo, manifest tampering,
  wrong plaintext, correct plaintext, target/plaintext consistency,
  not-found behavior, the `case` CLI, 0600 report permissions,
  `--include-plaintext`, invalid-case rejections, Markdown verification,
  and a demo-control failure path.
- The demo's found report contains no plaintext and verifies with the
  recovered plaintext; the missed report verifies with no plaintext and has
  no plaintext hash.

These are engineering measurements from synthetic data. They are not a
detector/forensic-accuracy study, a customer study, or market evidence.

## Why defensible, and why not yet

Defensible: the evidence model is concrete and testable; the default is
privacy-preserving; the manifest is a real tamper check; and the product is
narrow enough to adopt without replacing the lab's runner. The measured
attack-core numbers are honest about being a verified-logic baseline, not a
throughput product.

Not yet defensible: the moat is the workflow and evidence format, not the
cracking math, which is public and commodity. There is no real case, no
independent reproduction, no chain-of-custody integration, no signature/
non-repudiation, and no evidence that a lab will change its case-file process
for this report rather than using its existing evidence system. The product
also does not prove the runner used the claimed wordlist, mask, or candidate
count; it only commits to what the runner reported. Legal/authorization and
evidence-handling requirements are real barriers.

## Business-model hypothesis

Per-case or per-seat licensing for forensic labs and IT recovery; a report
template/integration for case-management systems; and training/audit services.
Pricing, TAM, and willingness to pay are hypotheses, not measured. The
hypothesis is that a lab will pay for an auditable, no-plaintext-by-default
report format that fits its existing evidence workflow. That is untested.

## What is not proven

- That a lab will replace or augment its current case-file process with this
  report format.
- That the manifest/sign-off workflow is enough for the lab's chain-of-custody
  and legal requirements.
- That the product's false-accept/false-reject behavior is acceptable on real
  case data and malformed inputs.
- That the runner's reported inputs can be trusted or independently reproduced
  in the buyer's environment.
- Any market size, adoption rate, or pricing.

## Next 90 days

1. Run the tool on 3–5 synthetic or anonymized cases with a real lab's
   evidence conventions; record every clean report and every tampered report.
2. Measure false accepts/rejects, time-to-report, and whether the manifest
   check catches the edits the lab actually makes.
3. Add a signing/handoff option (or a documented manifest-hash case-log
   procedure) if the pilot shows the lab needs sender authentication.
4. Interview lab managers and examiners; ask for one concrete case-file
   change, not a satisfaction survey.
5. If the runner-trust gap is the blocker, partner with the runner or add a
   reproducible-run mode before scaling the report format.

Kill criterion: if a lab will not use a no-plaintext-by-default manifest
report for a real recovery record, or if the runner-trust gap cannot be
addressed, stop and reposition as an internal reporting utility rather than
a product.

## Evidence tiers

- Measured now: the 28 hashcat-lite tests, the hashcat-lite timing/memory
  numbers, the 10 ForensicReceipt tests, and the demo output in this
  repository; engineering evidence only.
- Assumed: the buyer, the willingness to change a case-file process, and the
  business model.
- Not proven: real-case accuracy, chain-of-custody acceptance, runner trust,
  pricing, adoption, and legal feasibility at scale.