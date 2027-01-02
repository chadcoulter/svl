# ForensicReceipt

ForensicReceipt turns an authorized hash-recovery result into an auditable
evidence report. It records the target, algorithm, attack mode, wordlist or
mask, candidate count, elapsed time, found/not-found result, and a SHA-256 of
the recovered plaintext (not the plaintext by default), then commits those
fields to a manifest hash. A verifier can check that the recorded evidence was
not changed, and—with the recovered plaintext—check the plaintext hash.

The product does not run the recovery. It is the evidence/report layer around
an authorized runner such as the repository's `hashcat-lite` SVL harness. That
deliberate split keeps this a defensible forensic workflow rather than a
cracker distribution.

## What it is

- `forensicreceipt case` — build a report from a case JSON.
- `forensicreceipt verify` — check the manifest and, with the plaintext, the
  plaintext hash. Exit 0 on pass, 1 on verification failure, 2 on invalid input.
- `forensicreceipt demo` — write a synthetic found/not-found control pair, with
  the plaintext omitted from the default reports.
- A Python API: `build_report`, `verify_report`, `case_from_dict`,
  `read_report`, `write_report`, `report_to_markdown`, and `verification_to_markdown`.

## What it is not

It is not a faster cracker, a new hash implementation, or a general recovery
engine. A valid report proves that the recorded evidence and manifest are
internally consistent. It does not prove that the runner used the claimed
wordlist, mask, or candidate count; that requires trust in the runner or
independent reproduction. It is not a chain-of-custody system or a legal
opinion, and it must be used only on data you own or are authorized to process.

## Install and run

Requires Python 3.10+. No third-party runtime dependencies.

```bash
cd forensicreceipt
python3 -m pip install -e .
```

Run the synthetic demo:

```bash
forensicreceipt demo --out ./demo --format both
```

The demo writes `found_report.json`, `missed_report.json`, their Markdown
versions, and `demo_report.json`. The expected summary has `ok: true`, one
`found` case, and one `not_found` case. Neither report contains the plaintext;
each found report contains only `plaintext_sha256`.

Build a report from a case JSON:

```bash
forensicreceipt case \
  --case case.json \
  --out report.json
```

A case is a JSON object with these fields:

```json
{
  "case_id": "2026-12-08-case-001",
  "target_hash": "64-character SHA-256 hex",
  "algorithm": "sha256",
  "attack_mode": "wordlist",
  "wordlist_name": "words.txt",
  "wordlist_sha256": "64-character SHA-256 hex or null",
  "mask": null,
  "candidate_count": 100000,
  "elapsed_s": 0.353,
  "found": true,
  "plaintext": "the recovered value",
  "note": "optional",
  "created_utc": "2026-12-08T00:00:00Z"
}
```

For mask mode, set `attack_mode` to `"mask"` and provide `mask`; omit
`plaintext` for a not-found result. A found result requires the plaintext,
because the report needs the plaintext hash. A not-found result must not
include one. Unknown fields are rejected so typos do not silently become
defaults.

Verify a report:

```bash
forensicreceipt verify --report report.json
forensicreceipt verify --report report.json --plaintext-file plain.txt
forensicreceipt verify --report report.json --format md
```

`--plaintext` is available for convenience but puts the secret in the shell
history and process list; prefer `--plaintext-file`. The verification output is
JSON by default and includes each check. Exit 0 means the manifest and recorded
fields are consistent; a wrong plaintext fails the `plaintext_hash` check.

Use `--include-plaintext` with `case` only when the report itself must carry
the value. The default report deliberately omits it and keeps only its SHA-256.

## The evidence and manifest model

The report covers the case ID, creation time, target, algorithm, attack mode,
wordlist name/hash, mask, candidate count, elapsed time, found flag, plaintext
hash, and note. `manifest_sha256` is SHA-256 over a canonical JSON object of
those fields. Changing any field—even the note—changes the manifest and makes
`verify` fail. The report does not include a signature: this product provides
integrity, not non-repudiation. A lab should sign the report or record the
manifest hash in its own case log if it needs sender authentication.

## Measured on this repository

The underlying `hashcat-lite` attack core has **28 passing tests** covering
both wordlist and mask modes, charset edges, limits, wrong targets, negative
controls, a 1,000,000-candidate memory regression, and line-cap rejection.
Measured on this machine, 100,000 numeric candidates take 0.353 s
(~283k/s) and 1,000,000 take 3.518 s (~284k/s) attack-only; the fixed version
peaks near 84.8 MB at 1M, versus ~1 GB before the free-list fix. These are
the harness numbers, not ForensicReceipt's own runtime: ForensicReceipt does
not run the attack.

ForensicReceipt's own suite is **12 passing tests**: the found/not-found demo,
manifest tampering, wrong plaintext, correct plaintext, target/plaintext
consistency, not-found behavior, the `case` CLI, 0600 report permissions,
`--include-plaintext`, invalid-case rejections, Markdown verification, and a
demo-control failure path. The demo
is two synthetic cases with 4 candidates each; it is a format/control check,
not a throughput benchmark.

## Scope and limits

- The product supports SHA-256 only. It does not implement the attack or
  support other hash modes.
- The report is a hash commitment, not a signature. Add a signature or case-log
  entry if the workflow needs sender authentication or non-repudiation.
- The default report withholds the plaintext; `--include-plaintext` and
  `--plaintext-file` are explicit, sensitive actions.
- A valid report is not proof of the runner's inputs. If the buyer needs that,
  the runner must be independent/reproducible or the report must be accompanied
  by the runner's own evidence.
- The product is dual-use in the sense that it handles recovered credentials.
  Use it only with authorization and a defensible evidence-handling policy.

## Files

- `forensicreceipt/core.py` — case validation, report building, manifest,
  verification, Markdown, and JSON read/write.
- `forensicreceipt/demo.py` — the synthetic found/not-found controls.
- `forensicreceipt/cli.py` — `case`, `verify`, and `demo` commands.
- `tests/test_forensicreceipt.py` — 10 product-surface tests.

Run the tests with:

```bash
python3 -m pytest tests -q
```