# BenchReceipt

Evidence and verification for benchmark runs.

BenchReceipt runs a command repeatedly, records timings, exit codes, input and
output hashes, and commits the evidence to a manifest. It verifies that the
report still matches its manifest and, by default, that the referenced input
and output files still match their recorded hashes. It can compare two reports
with a relative tolerance and act as a CI regression gate.

It is deliberately a small, black-box receipt tool. It does not tune or
optimize the workload, replace a profiler, or guarantee that a number will
reproduce on another machine.

## Why

A benchmark number is only as useful as the evidence behind it. Teams need to
answer:

- What exactly ran, in what working directory and environment?
- Did the artifact and inputs change between the baseline and candidate run?
- Are the timings from the same command and the same output?
- Is a slowdown outside the noise/tolerance, or inside it?
- Can a third party check the claim without rerunning everything?

BenchReceipt turns a benchmark command into a signed-by-hash report with a
verification path and a CI gate. The hash manifest is the receipt; the report
is the readable summary.

## Quickstart

Requires Python 3.11+.

```bash
cd benchreceipt
python3 -m pip install -e .
```

Run a command and write a report:

```bash
benchreceipt run \
  --run-id baseline-2026-12-08 \
  --runs 5 --warmup-runs 1 \
  --input input=inputs/train.bin \
  --output result=outputs/result.json \
  --target-ms 250 \
  --output-json baseline.json \
  -- ./bench --train inputs/train.bin
```

Verify the report and the referenced files:

```bash
benchreceipt verify baseline.json
# OK
# checks: 20/20
```

Compare two reports and write a comparison:

```bash
benchreceipt compare baseline.json candidate.json \
  --tolerance 0.10 \
  --baseline-report baseline.json \
  --candidate-report candidate.json \
  --output comparison.json
```

Use it as a CI regression gate (exit 3 = regression, 2 = invalid reports):

```bash
benchreceipt gate baseline.json candidate.json --max-regression 0.05
# REGRESSION GATE: PASS (within_tolerance, ratio 0.987337)
# exit 0
```

The gate is a thin wrapper around `compare`; its exit code is the useful part:

| Exit | Meaning |
|---:|---|
| 0 | Evidence valid and candidate is not slower beyond the limit |
| 2 | Invalid reports or unreadable input |
| 3 | Valid evidence, candidate slower beyond the limit |

Run the synthetic demo:

```bash
benchreceipt demo --out demo-out
python3 -m benchreceipt verify demo-out/baseline.json
python3 -m benchreceipt verify demo-out/comparison.json
```

The demo runs the same Python expression at two workload sizes (200k and 2M
iterations) and records both reports. It is a smoke test of the evidence
flow, not a claim about any real workload.

## What a report contains

A report is a JSON object with a `manifest_sha256`. The manifest is a
deterministic hash of the report's evidence fields: command, cwd, selected
environment, input/output paths and hashes, runs, timings, exit codes,
timed-out runs, target/verdict, note, and timestamps. It excludes the
manifest hash itself.

At minimum, a report contains:

- `run_id`, `created_utc`, `finished_utc`
- `command`, `cwd`, `environment`, `env`
- `input_files`, `input_hashes`, `output_files`, `output_hashes`
- `runs`, `warmup_runs`, `timings_s`, `median_s`, `min_s`, `max_s`, `stdev_s`
- `exit_codes`, `timed_out_runs`, `stdout_sha256`, `stderr_sha256`
- `output_stable`, `target_ms`, `verdict`, `note`
- `manifest_sha256`

`verify_report` checks the manifest, the timing statistics, the exit-code and
timeout consistency, and (by default) the referenced files. It does not
execute the command again.

A report is considered valid only when all checks pass. In particular:

- every measured run must exit 0;
- outputs must be byte-identical across runs (`output_stable: true`);
- the verdict must be consistent with the target and the exit codes;
- the manifest must match the evidence.

A report with a nonzero exit code or a timeout fails verification. That is
intentional: a failed or incomplete run is not a performance receipt.

## Comparison and gate semantics

`compare_reports(baseline, candidate, tolerance_rel=...)` verifies both
reports, computes `ratio = candidate_median / baseline_median`, and returns:

- `candidate_faster` when `ratio <= 1 - tolerance`;
- `candidate_slower` when `ratio >= 1 + tolerance`;
- `within_tolerance` otherwise.

The comparison has its own manifest and source links. If you pass
`baseline_report` and `candidate_report`, the comparison records those paths;
`verify_comparison` re-verifies the source reports and checks that their
manifests still match the comparison. If the source files are absent, the
comparison still verifies as a self-contained manifest, but the source link
check is skipped. Pass the paths when you want the source linkage.

`gate` uses the same comparison with `--max-regression` as the allowed
relative slowdown. It returns 3 when the evidence is valid but the candidate
is slower beyond the limit, and 2 when the reports are invalid.

## Tamper evidence: what it does and does not prove

The manifest makes accidental edits and many targeted edits visible: changing a
timing, a hash, a command, or a verdict changes the manifest and verification
fails.

It does not make a report trustworthy against someone who can rewrite the JSON
and recompute the manifest. There is no secret or signature in v0.1.0. For
stronger evidence, anchor the manifest outside the report bundle: commit it
to a repository, publish a hash through a trusted channel, or add a signature
(e.g. Ed25519) in a later version. The README's limitation is deliberate:
BenchReceipt proves internal consistency of a report bundle, not
authenticity by itself.

## Design notes

- **Black box.** It runs any command. It does not parse a specific benchmark
  format, so it works with your harness, container, or script.
- **Evidence-first.** Warmup runs are excluded from the measured timings. The
  measured runs are repeated; the median is the headline number, with min,
  max, stdev, and every timing retained.
- **Outputs are hashed.** If an output file changes between runs, the report
  records `output_stable: false` and verification fails. This catches a
  benchmark whose result depends on run order, randomness, or an unmanaged
  side channel. If your workload intentionally produces different output per
  run, hash a stable representation (for example, a normalized summary file)
  instead of the raw output.
- **Timeouts are evidence.** A timed-out run gets exit code `-999` and is
  recorded in `timed_out_runs`. A report with a timeout fails verification
  because its exit codes are nonzero; a benchmark that times out is not a
  performance receipt.
- **No tuning.** The tool runs the command you give it. It does not suggest
  flags, change inputs, or optimize the workload.

## Project layout

```
benchreceipt/
  benchreceipt/
    core.py       # spec validation, execution, manifests, verification
    cli.py        # run / verify / compare / gate / demo
    demo.py       # synthetic two-workload demo
    constants.py  # schema, product name, version, limits
  tests/
    test_benchreceipt.py
  pyproject.toml
  README.md
```

## Tests

```bash
python3 -m pytest -q
```

The suite covers real runs, manifest tampering, input/output hash checks,
invalid exits, timeouts, unstable outputs, comparison verdicts, invalid
reports, source-link detection, the CI gate exit codes, the demo, and input
validation. The current suite is 17 tests.

## Limitations

- Timings are environment-specific. A valid report proves the recorded run and
  manifest are internally consistent; it does not promise the same number
  elsewhere. Use representative workloads, enough repetitions, and report the
  distribution.
- BenchReceipt does not control CPU frequency, container CPU limits, thermal
  state, or noisy neighbors. Those are workload/operator concerns.
- It does not sign reports or provide a trusted timestamp. See the tamper
  evidence section.
- It does not compare reports from different commands, inputs, working
  directories, or environments automatically. The comparison records the
  reports and their source links; the operator is responsible for comparability.
- It is not a substitute for a profiler, a statistical study, or a
  representative benchmark suite.

## License

MIT.