# BuildReceipt — investor memo

One line: BuildReceipt turns an SVL package build into a signed, reproducible build
attestation that a verifier can check without trusting the build machine or the
build metadata.

Status: built product surface v0.1.0 — CLI, signed receipts, verification, a 7-case
demo matrix, and 25 product-surface tests. This is not a shipped SaaS. There are no
customers, no pricing, and no market evidence.

## Buyer and decision (assumed, not interviewed)

Buyer: a platform, security, or release engineer who publishes or consumes SVL
packages and needs a defensible answer to "is this the build we signed, and does it
reproduce from source?"

Decision changed: allow or block publish/install of a build directory, and require
a signed receipt plus a fresh rebuild. The product is a gate, not a platform.

This is a hypothesis. There are no interviews and no willingness-to-pay data.

## Why it could be defensible

- The substrate is not generic: SVL's compiler is deterministic and emits an
  artifact with a canonical content hash, an AST fingerprint, and a 231-gate
  fingerprint. BuildReceipt binds those to the source, interface, and WAT.
- The receipt is signed. Verification requires the publisher's public key; an
  unsigned receipt is refused by default.
- The verifier does not trust build metadata: full mode re-reads the files,
  re-runs the SVL layers, checks the embedded `svl.attest` section, and
  recompiles. `attestation-only` mode runs without SVL/wasmtime and checks the
  signature plus the source/interface/artifact/WAT hashes; it does not rebuild.
- The negative controls are real and measured: a body-only source change, a
  code-section artifact tamper, an interface change, a receipt tamper, a wrong key,
  and an unsigned receipt are all refused.
- The scope is narrow: one build decision, one receipt format, one exit-code
  contract. That is easier to adopt than a platform claim.

## Measured evidence (engineering, this repository)

| Check | Result |
|---|---|
| Signed example build, verify with publisher key | `allow`, 18/18 checks, exit 0 |
| Attestation-only verify without SVL | `allow_attestation_only`, 13 checks, exit 0; tampered source/artifact blocks; full mode without SVL exits 2 `RUNTIME_MISSING` |
| Demo matrix | 7/7 expected decisions; artifact/source/interface/receipt tampering blocks; unsigned blocks by default and passes only with `--allow-unsigned` |
| Wrong public key | `block`, exit 1; signature/fingerprint check fails |
| Two builds of the same source | Byte-identical attested artifacts and AST hashes; `deterministic: true` |
| Real `examples/sieve.svl` | Builds and verifies with 18/18 checks; `theorem: false` produces `allow_with_warning`, exit 0; a source tamper blocks |
| Product tests | 25 pass, including the tamper matrix, unsigned policy, missing files, malformed receipt, re-signed bad schema, invalid source exit 2, the demo API/CLI, and attestation-only without SVL |
| Combined repo suite | 88 passed (5 mesh + 4 2pi + 32 photonic + 10 product + 12 MergeGate + 25 BuildReceipt), plus 7 semantic-receipt tests separately |

These are engineering measurements from this repository. They are not customer,
market, or production-adoption evidence.

## Why defensible, and why not yet

Defensible: the hard verification behavior is measured, the receipt is bound to a
rebuild, and the product does not ask the buyer to trust a web dashboard or a
platform API.

Not yet defensible: the moat is likely key management and adoption, not the hashing
code. The product is a thin layer over SVL, single-file in v0.1.0, and it has no
multi-file/project resolution, dependency attestation, or build cache. There is no
independent audit and no evidence that a publisher will change a publish rule for
this receipt rather than using the existing package manager. If BuildReceipt becomes
a feature of the SVL package manager rather than a standalone product, that may be
the right outcome.

## Business-model hypothesis

Per-repo/CI-seat SaaS, a licensed CLI/audit, or an attestation service attached to
package publication. No pricing, TAM, or willingness-to-pay number is claimed. The
hypothesis is that a publisher will pay for a signed, reproducible release gate.
That is untested.

## What is not proven

- That a publisher will change a publish/install decision for BuildReceipt.
- That real packages are single-file; v0.1.0 cannot resolve imports.
- That key loss, rotation, and delegation can be operated safely.
- That theorem failures should be warnings rather than blocks for this buyer.
- That the synthetic 7-case matrix represents real build pipelines.
- Any market size, adoption rate, or pricing.

## Next 90 days

1. Run a 5–10 package pilot on real SVL repositories; record every clean build and
   every injected tamper.
2. Measure false-block rate, true-block rate, verify time, and how often a human
   actually changes a publish/install decision because of the receipt.
3. Add multi-file/project support and a registry/publish integration only if the
   pilot shows the single-file limit is the blocker.
4. Define key management, rotation, and a policy for theorem warnings.
5. Interview publishers and consumers, and ask for one concrete publish-rule change
   rather than a satisfaction survey.

Kill criterion: if no publisher will let a BuildReceipt gate a publish/install
decision, or if the single-file limit blocks every real package, stop and
reposition it as a package-manager feature.

## Evidence tiers

- Measured now: the commands and tests in this repository; engineering evidence only.
- Assumed: the buyer, the willingness to change a publish rule, and the business model.
- Not proven: market, adoption, pricing, multi-file coverage, and key management at scale.