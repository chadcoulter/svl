# BenchReceipt report

- Run: `demo-candidate-002`
- Result: **within_target**
- Created: `2026-12-08T00:00:00Z`
- Manifest: `dac061ccfe3b45a095576d624372dde20dc30f98f85eb835edaf8de76953b0fb`

## Command

```
/home/sudosudo/.hermes/installs/d4e51c5333c1ac0c/environments/66277f39653242478055de8cf53fd36e/venv/bin/python3 -c import os; print(sum(range(int(os.environ.get('N', '200000')))))
```

## Timings

- Runs: 5
- Median: 0.060112 s
- Min/max: 0.053449 / 0.065871 s
- Stdev: 0.004496 s
- Exit codes: [0, 0, 0, 0, 0]
- Output stable: True
- Target: 200.0 ms

## Evidence

- Inputs: `{}`
- Outputs: `{}`
- Input hashes: `{}`
- Output hashes: `{}`

## Verify

Run `benchreceipt verify --report <path>` to check the manifest and files.

## Limits

- Run only commands you are authorized to execute in the target environment. Benchmark reports can include paths, command lines, and selected environment values; treat them as potentially sensitive.
- BenchReceipt records and compares evidence; it does not tune, optimize, or guarantee that a result will reproduce on another machine or workload.
- Timings are environment-specific. A valid report proves the recorded run and manifest are internally consistent, not that the same number will appear elsewhere.
- Do not compare reports from different commands, inputs, working directories, or environments without checking the evidence. A comparison is only as good as the two reports and their source links.
- This is not a substitute for a representative workload, a profiler, or a statistical study. Use enough repetitions and report the distribution, not just the minimum.
