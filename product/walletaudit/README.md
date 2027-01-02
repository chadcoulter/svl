# WeakNonceAudit (walletaudit)

Authorized audit tool for a narrow, high-signal ECDSA weakness: whether a
set of signatures under one public key is vulnerable to the standard
biased-nonce lattice attack. It takes a public key and signatures, tests
the supplied nonce bounds, and returns a decision: `at_risk` when a
candidate private key is recovered and matches the public key, or
`no_recovery_observed` when no candidate is recovered at the tested bounds.

The tool is a detector **plus** a controlled proof: a recovery that matches
the public key is a positive result, not a heuristic score. The default
report contains no private key. Emitting the key is a separate, explicit,
consented action that writes a 0600 file.

## What it is

- A CLI and Python API that audit a public key plus an array of ECDSA
  signatures under a selected nonce-bit bound.
- A synthetic demo with a weak (240-bit) signer and a full (256-bit)
  signer, plus a benchmark mode that writes one JSON row per synthetic
  wallet.
- A guard rail: `--fail-at-risk` exits 10 for CI or a merge gate; no key
  is written unless `--emit-key-file` is combined with
  `--i-own-this-key`.

## What it is not

It is not a general ECDSA/EdDSA vulnerability scanner. It tests the
standard lattice model at the supplied bounds. It does not detect all
nonce-reuse variants, all RNG failures, or implementation leaks that do
not produce the expected lattice structure. It is not a key-recovery
service for full 256-bit nonces and it makes no claim about any real
wallet's security. A `no_recovery_observed` verdict is a statement about
the tested bounds and signatures, not a general statement that the key is
safe.

## Install and run

The tool requires Python 3.9+ and `fpylll` (for the lattice reduction).
Install from the product directory:

```bash
cd walletaudit
python3 -m pip install -e .
```

Run the demo:

```bash
python3 -m walletaudit demo --out ./demo --format both
```

The demo writes `weak_report.json`, `full_report.json`, their Markdown
versions, and `demo_report.json`. The weak case is 240-bit nonces with 20
signatures; the full case is 256-bit nonces. The expected summary is:

```
weak:   at_risk            (240-bit nonces, recovered)
full:   no_recovery_observed (256-bit nonces, bounds 240/224)
```

Audit a real or synthetic signature set:

```bash
python3 -m walletaudit audit \
  --public-key <public-key-hex> \
  --signatures signatures.json \
  --bounds 240,224 \
  --out report.json
```

The signature file is a JSON array (or object/JSONL) of records with
`message` or `message_hex`, `r`, and `s`. Public keys may be 64-byte
`x||y`, 65-byte uncompressed `0x04||x||y`, or 33-byte compressed
`0x02/0x03||x`.

Use the gate exit code:

```bash
python3 -m walletaudit audit \
  --public-key <public-key-hex> \
  --signatures signatures.json \
  --bounds 240,224 \
  --fail-at-risk
```

Exit codes: `0` completed, `10` `at_risk` with `--fail-at-risk`, `2`
invalid input.

## Python API

```python
from walletaudit import audit, compress_public_key, report_to_markdown

report = audit(public_key_hex, signatures, [240, 224])
print(report["verdict"])
print(report_to_markdown(report))

# Also accepted: 33-byte compressed public keys
compressed = compress_public_key(public_key_hex)
```

The parser accepts a JSON array of `{message, r, s}` or
`{message_hex, r, s}` records. `message` is an integer or hex string;
`message_hex` is the hex form of the message integer.

## Measured on this repository

The measured matrix uses 20 synthetic signatures per wallet, 240-bit
nonces for the weak signer and 256-bit nonces for the full signer, and
attack bounds 240 and 224:

| Signer nonces | Cases | `at_risk` | `no_recovery_observed` |
|---|---:|---:|---:|
| 240-bit | 20 | 20 | 0 |
| 256-bit | 20 | 0 | 20 |

The 20 weak cases each recover a candidate at the 240-bit bound and
confirm it against the public key; the 224-bit bound is a stricter,
less favorable test and is not expected to recover. The 20 full-nonce
cases recover nothing at either bound. The full run is about 0.85 s for
20 cases at both bounds (cold-start Python and fpylll excluded).

This is a synthetic control matrix, not a detector accuracy study on
real wallet traffic. It verifies the positive/negative behavior of the
tool and the benchmark plumbing; it does not measure recall, false
positives, or throughput on production data.

## Deliberate safety and scope limits

- Public key only by default. The recovered key is never printed in the
  report.
- `--emit-key-file` requires `--i-own-this-key` and writes mode 0600.
  Use it only on keys you own or are authorized to audit.
- A candidate matching the public key is strong evidence of the modeled
  biased-nonce weakness, but the tool does not identify the cause (RNG,
  implementation bug, or deliberate weakness).
- The attack is specialized to secp256k1 ECDSA with the standard lattice
  formulation; it is not a general-purpose key-recovery tool.
- Do not run this against keys or signature sets you do not control. The
  tool is defensive/detection software, but the underlying math is
  dual-use and the key-file path is intentionally gated.

## Files

- `walletaudit/core.py` — signature parsing, public-key parsing, lattice
  attack, report assembly.
- `walletaudit/demo.py` — synthetic case generation and the demo matrix.
- `walletaudit/cli.py` — `audit`, `demo`, `benchmark` commands.
- `tests/test_walletaudit.py` — 13 product-surface tests (positive control,
  full-nonce control, tampered signature, compressed key, key-file consent
  and 0600, input errors, benchmark rows, demo exit codes).

Run the tests with:

```bash
python3 -m pytest tests -q
```