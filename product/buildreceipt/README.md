# BuildReceipt

Signed, reproducible build attestations for SVL packages.

BuildReceipt builds one SVL source file twice, requires byte-identical attested
artifacts, runs the SVL syntax/type/theorem layers, and writes a receipt that binds
the source, interface, artifact, WAT, AST, verification results, and signer key.
The receipt can be signed with an RSA key. Verification re-reads the build directory,
checks the signature and every hash, re-runs the verification layers, and recompiles
the source before deciding.

It is a build/publish attestation, not a behavior gate. MergeGate is the
patch-to-patch behavior gate. BuildReceipt answers a different question: is this
build directory the same build the publisher signed, and does it reproduce from the
source?

## The buyer decision (assumed, not interviewed)

A team that publishes or installs SVL packages needs to answer whether a build
directory is the artifact the publisher signed and whether it reproduces from the
source. BuildReceipt gives that decision as an exit code plus a machine-readable
receipt. This is a hypothesis about the buyer, not an interviewed customer and not
market evidence.

## Quick start

The runtime needs the SVL repo importable. `buildreceipt --version` and `--help`
work without it.

```bash
export PYTHONPATH=/path/to/svl:product/buildreceipt
buildreceipt --version
buildreceipt demo --out /tmp/br-demo
buildreceipt verify /tmp/br-demo/build --public-key /tmp/br-demo/public.pem
```

The demo generates an ephemeral keypair, builds a signed example, verifies it,
tampers with the artifact, source, interface, and receipt, and shows 7/7 expected
decisions. It writes the signed build, the public key, and `demo_report.json` /
`demo_report.md` under `/tmp/br-demo`.

```bash
buildreceipt verify /tmp/br-demo/tamper-artifact --public-key /tmp/br-demo/public.pem
# exit 1, block: artifact sha256 ... receipt ...; attestation failed; ...
buildreceipt verify /tmp/br-demo/unsigned --public-key /tmp/br-demo/public.pem
# exit 1, block: receipt is unsigned; supply --public-key or --allow-unsigned
buildreceipt verify /tmp/br-demo/unsigned --public-key /tmp/br-demo/public.pem --allow-unsigned
# exit 0, allow_unsigned
```

The private key is ephemeral and is not written to the output directory.

## Build a real package

Generate a signing key (or use your existing RSA key):

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out private.pem
openssl rsa -in private.pem -pubout -out public.pem
```

Build a single-file package:

```bash
buildreceipt build examples/sieve.svl \
  --name sieve --version 0.1.0 \
  --out /tmp/sieve-build \
  --signing-key private.pem \
  --format both
```

The build directory contains:

- `source.svl` — the exact source that was built
- `source.svli` — the interface artifact (public surface plus source hash)
- `module.wasm` — the attested WASM binary (with the `svl.attest` section)
- `module.wat` — the attested WAT, which assembles back to `module.wasm`
- `build_receipt.json` — the machine-readable signed receipt
- `build_receipt.md` — a human-readable report

Verify:

```bash
buildreceipt verify /tmp/sieve-build --public-key public.pem --format json
```

Exit codes:

- `0` — allow, allow-with-warning, allow-unsigned, or allow-attestation-only
- `1` — block: a hash, signature, attestation, interface, rebuild, or layer check failed
- `2` — invalid input, malformed receipt, missing build directory, or missing SVL runtime in full mode

### Verify modes

- `full` (default): signature, hashes, embedded attestation, interface surface,
  WAT round-trip, rebuild, and SVL verification layers. This is the strong mode,
  but it needs the SVL toolchain and wasmtime.
- `attestation-only`: signature plus source/interface/artifact/WAT hashes, source
  size, and the deterministic flag, with no SVL or wasmtime import. Use it when a
  verifier only receives the receipt and files. It returns
  `allow_attestation_only` / `allow_attestation_only_unsigned` and says so in the
  reason and scope. It does not rebuild or verify the embedded attestation.
  Full mode without SVL exits `2` with `RUNTIME_MISSING`; attestation-only still
  works.

`sieve` builds with `theorem: false` in this environment, so its decision is
`allow_with_warning` and the exit code is `0`. That is intentional in v0.1.0: theorem
verification is reported, and a theorem failure is a warning rather than a build
block. A buyer whose policy requires `theorem: true` should treat
`allow_with_warning` as a block at the policy layer.

## What the receipt binds

- package name/version and build time (UTC)
- source SHA-256 and byte size
- interface SHA-256, interface `source_hash`, and public-surface counts
- artifact SHA-256 and canonical content SHA-256 (custom sections stripped)
- WAT SHA-256 and byte size
- AST SHA-256 and the 231-gate triple
- verification layers: syntax, types, theorem
- deterministic flag, compile runs, SVL/Python/tool versions
- signer key fingerprint, RSA-PSS/SHA-256 signature, and receipt digest
- scope and limitations, repeated in every report

The signature covers canonical JSON with the `signature` field removed.
`receipt_sha256` covers everything except the signature and itself. Verification
requires the publisher's public key; an unsigned receipt is refused by default.

## Negative controls measured in this repository

These are engineering checks from this repository, not market evidence.

| Case | Result |
|---|---|
| Signed example build, verify with publisher key | `allow`, 18/18 checks, exit 0 |
| WASM code-section byte flipped | `block`, exit 1; artifact hash, attestation, canonical hash, and WAT round-trip checks fail |
| Source body changed `a + b` to `a - b` | `block`, exit 1; source hash, interface surface, and rebuild checks fail |
| Interface return type changed to `string` | `block`, exit 1; interface hash/surface checks fail |
| Receipt package version changed | `block`, exit 1; signature/digest check fails |
| Verify with the wrong public key | `block`, exit 1; signer fingerprint/signature check fails |
| Unsigned receipt, no `--allow-unsigned` | `block`, exit 1 |
| Unsigned receipt with `--allow-unsigned` | `allow_unsigned`, exit 0 |

The demo runs seven of these rows (every one except the wrong-key case) as 7/7
cases; the product tests cover the wrong-key case plus a missing artifact, a
missing receipt, a malformed receipt (exit 2), a re-signed bad schema, a missing
public key, and an invalid source (exit 2).

## Determinism

`build_source` compiles and attests the source twice. The two attested binaries and
payloads must be identical; a non-deterministic build is refused with exit 1. The
tests assert byte-identical artifacts across two builds.

## Limits (also repeated in every receipt)

- Single-file SVL build units. Imports are not resolved in v0.1.0.
- Not a general build-system attestation: no build cache, no incremental builds,
  no dependency attestation.
- Theorem verification is probabilistic and reported. A theorem failure is a
  warning, not a block, in v0.1.0.
- Signing is optional at build time. An unsigned receipt is not trusted by
  `verify` by default; `--allow-unsigned` is an explicit local-inspection bypass,
  not a trust decision.
- The receipt attests reproducibility and hashes, not the builder's intent or the
  security of the signing key.
- `attestation-only` mode does not rebuild, run SVL layers, or verify the embedded
  attestation; it only checks the signed receipt's file hashes.
- No market evidence, no customer interviews, and no pricing or willingness-to-pay
  data.

## Install

Editable from the product directory:

```bash
python3 -m pip install -e product/buildreceipt --no-deps
```

The runtime needs the SVL repo on `PYTHONPATH` (or `svl` installed). The package
itself declares only `cryptography` as a dependency. Build a wheel with your
preferred tooling and verify that `buildreceipt/examples/lib.svl` is packaged; the
demo uses that file.

## Files

- `buildreceipt/constants.py` — version/schema/limits; no SVL import
- `buildreceipt/signing.py` — canonicalization, RSA-PSS signing, key loading
- `buildreceipt/core.py` — build/verify/receipt/report logic
- `buildreceipt/cli.py` — `build`, `verify`, `demo`, exit codes
- `buildreceipt/demo.py` — the 7-case allow/block matrix
- `buildreceipt/examples/lib.svl` — the example used by the demo
- `tests/test_buildreceipt.py` — 25 product-surface tests
- `INVESTOR.md` — buyer, evidence tiers, business-model hypothesis, and limits