# WalletAudit — investor memo

One line: WalletAudit is an authorized audit/detection tool for a narrow,
high-signal ECDSA weakness — whether a public key plus a signature set is
vulnerable to the standard biased-nonce lattice attack — with a controlled
recovery proof and a no-private-key default report.

Status: built product surface v0.1.0 — CLI (`audit`, `demo`, `benchmark`),
Python API, synthetic weak/full controls, a 13-test product suite, and a
measured 20/20 weak / 0/20 full-nonce control matrix. This is not a shipped
SaaS. There are no customers, no pricing, and no market evidence.

## Buyer and decision (assumed, not interviewed)

Buyer: a blockchain security team, wallet/exchange provider, or independent
auditor who needs to answer a scoped question about a public key and a set of
signatures: is this key/vector vulnerable to the known biased-nonce lattice
attack, and can the finding be proven by a recovered key that matches the
public key?

Decision changed: run the audit, and if `at_risk`, treat the key/signatures
as compromised or the implementation as suspect; use `--fail-at-risk` to
block a release or a CI job. The product is a scoped detector/gate, not a
general security platform.

This is a hypothesis. There are no interviews and no willingness-to-pay data.

## Why it could be defensible

- The core claim is a controlled recovery, not a heuristic score: a candidate
  that matches the public key is a positive result. That is a stronger
  measurement signal than a risk percentage.
- The default output contains no private key. The recovered key is written
  only to an explicit 0600 file when the operator passes
  `--emit-key-file` and `--i-own-this-key`.
- The tool has a real negative control: a full 256-bit-nonce signer is not
  recovered at 240/224-bit bounds. That is the kind of control a detector
  needs before anyone trusts a positive.
- The scope is narrow: one curve (secp256k1), one signature scheme (ECDSA),
  one lattice model, one decision (`at_risk` / `no_recovery_observed`).
  That is easier to adopt and to defend than a general key-recovery product.
- The product is honest about the limits: it is not a general scanner, not a
  full-nonce recovery tool, and `no_recovery_observed` is not a statement
  that a key is safe.

## Measured evidence (engineering, this repository)

The measured matrix uses 20 synthetic signatures per wallet. The weak signer
uses 240-bit nonces; the full signer uses 256-bit nonces. The attack bounds
are 240 and 224 bits.

| Signer nonces | Cases | `at_risk` | `no_recovery_observed` |
|---|---:|---:|---:|
| 240-bit | 20 | 20 | 0 |
| 256-bit | 20 | 0 | 20 |

- The 20 weak cases recover a candidate at the 240-bit bound and confirm it
  against the public key. The 224-bit bound is a stricter test and is not
  expected to recover.
- The 20 full-nonce cases recover nothing at either bound.
- The 20-case weak run and the 20-case full run each take about 0.85 s for
  the audit work at both bounds (cold-start Python and fpylll excluded).
- The product suite is 13 passing tests: weak control, full-nonce control,
  tampered signature, compressed public key, key-file consent and 0600
  permissions, malformed input, `--fail-at-risk` exit codes, benchmark rows,
  demo exit codes, and the parsed-API path.
- The demo matrix is two cases: weak `at_risk`, full `no_recovery_observed`,
  with no private key in any report.

These are engineering measurements from synthetic data. They are not a
detector recall/false-positive study on real wallet traffic, and they are not
customer or market evidence.

## Why defensible, and why not yet

Defensible: the measured positive/negative behavior is real and reproducible
in the repository; the default report is key-free; and the narrow scope
makes the claim testable. The strongest part is the control pair: the tool
does not claim to recover full nonces, and it does recover the modeled weak
case.

Not yet defensible: the moat is the audit workflow and the controlled test
harness, not the public lattice math. The product has not been run on a real
wallet or a real incident, so we do not know its false-positive or
false-negative rate in production, its latency under adversarial inputs, or
whether a security team will use it before an incident rather than after.
Legal/authorization is a real barrier: the tool is defensive, but the
underlying recovery math is dual-use and the key-file path must stay gated.
There is no evidence that a buyer will pay for this rather than using an
existing audit engagement or an in-house lattice tool.

## Business-model hypothesis

Audit engagements for wallet/exchange/bridge teams; a detection/CI gate
licensed as a service; and a certified synthetic test harness for
implementations. Pricing, TAM, and willingness to pay are hypotheses, not
measured. The hypothesis is that a buyer will pay for a scoped, reproducible
"is this vulnerable" answer with a no-key report. That is untested.

## What is not proven

- That a security team will run this before an incident, not only after.
- That the tool's false-positive rate is acceptable on real signatures and
  malformed inputs.
- That the standard lattice model covers the implementation weaknesses a
  buyer would actually care about.
- That key-file handling, authorization, and safe-harbor requirements can be
  operated at the scale the buyer needs.
- Any market size, adoption rate, or pricing.

## Next 90 days

1. Run the tool against a controlled set of real or anonymized public
   keys/signature sets with known nonce behavior, and measure true
   positives, false positives, and runtime per 1,000 signatures.
2. Build a small customer-facing report/template and a CI/merge gate
   integration with explicit authorization and key handling.
3. Interview three security teams; ask for one concrete audit or gate
   decision they would change, not a satisfaction survey.
4. Add a documented full-nonce and non-lattice limitation note, plus a
   signed demo/report format that can be shared without exposing keys.
5. If the key-file path is the only useful output, consider a
   "verify-only, no key" product and keep the recovery path as an
   authorized internal service.

Kill criterion: if a security team will not use a scoped, key-free report for
a real key/signature decision, or if the recovery path cannot be governed
safely enough for that buyer, stop and reposition as an internal incident
tool rather than a product.

## Evidence tiers

- Measured now: the commands, the 20/20 and 0/20 synthetic controls, the
  13 tests, and the demo output in this repository; engineering evidence
  only.
- Assumed: the buyer, the willingness to change a security or release
  decision, and the business model.
- Not proven: production recall/false positives, real-wallet behavior,
  pricing, adoption, and legal/authorization feasibility at scale.