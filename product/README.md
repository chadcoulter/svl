# MZI Forge

Design-time synthesis and validation for 4-mode real MZI meshes. Give it a
target 4x4 real SO(4) matrix, and it returns six MZI table indices, runs the
SVL table mesh, checks that result against an independent integer model and
the target, and tells you whether the shipped 129-point 0..pi table can
represent the design or whether the measured 0..2pi extension is required.

The product is a thin, deterministic surface around the verified
`tools/mesh_synth.py` harness. The mesh and table are still the SVL
implementation under test; MZI Forge does not replace the physics or the
compiler.

## Status

Prototype v0.2.0. Simulation-only: there is no photonic chip, no lab data,
no customer, and no hardware characterization in this repository. The
measured claims below are code/tests/times, not a market claim.

## What it does

```
target 4x4 real SO(4)
  -> exact real mesh synthesis (scipy least_squares)
  -> six MZI angles in 0..2*pi
  -> map to the selected 129-point 0..pi table or the measured 257-point 0..2pi table
  -> generate an SVL mesh module and run it on the real SVL WASM backend
  -> compare the SVL output to an independent integer table model
  -> report real_err, table_err, model agreement, unitarity, and a verdict
```

The 129 profile is the shipped table. The 2pi profile is the measured
257-point extension that adds the negative-sine half; it is a proposed
table profile, not a fabricated chip table.

Verdicts:

- `TABLE_VALID`: an exact in-range solution exists and the table error is
  below the product tolerance (default 0.02).
- `TABLE_APPROXIMATE`: an exact in-range solution exists, but the table error
  is above tolerance. The design is close but the fixed table is the limit.
- `TABLE_OUT_OF_RANGE`: the exact real mesh is valid, but the table's 0..pi
  range cannot represent it. The best local table error is reported; the
  product does not silently return a wrong mesh.

With the 2pi profile, TABLE_OUT_OF_RANGE should not occur for a valid
4-mode real SO(4) target because the table covers the full range; the
remaining outcome is TABLE_APPROXIMATE if the table error exceeds
tolerance. The 129 profile remains the default because it is the shipped
table. The out-of-range case is a feature, not a failure: it is the check
a designer needs before asking a foundry to fabricate a mesh the shipped
table cannot realize. The CLI exit code is 0 when the pipeline completed,
including TABLE_OUT_OF_RANGE; use the JSON/Markdown verdict as the CI
table gate.

## Quickstart

From the repository root:

```bash
cd /path/to/svl

# Run the shipped example and write reports to product/examples/
PYTHONPATH=product python3 -m mzi_forge demo --format md

# Synthesize a target and write a JSON report
PYTHONPATH=product python3 -m mzi_forge synthesize \
  --target product/examples/target_example.csv \
  --out /tmp/mzi_forge/report.json --format json

# Validate a supplied six-index mesh
PYTHONPATH=product python3 -m mzi_forge validate \
  --target product/examples/target_example.csv \
  --indices 8,25,41,57,73,90 \
  --out /tmp/mzi_forge/validate.json --format json

# Compare the shipped 0..pi table with the measured 0..2pi extension on a
# target the shipped table cannot represent
PYTHONPATH=product python3 -m mzi_forge synthesize \
  --target product/examples/target_out_of_range.csv --table 129 \
  --out /tmp/mzi_forge/out129.json --format json
PYTHONPATH=product python3 -m mzi_forge synthesize \
  --target product/examples/target_out_of_range.csv --table 2pi \
  --out /tmp/mzi_forge/out2pi.json --format json
```

Optional package install (editable, from the repository root):

```bash
pip install -e product
mzi-forge demo --format md
```

The package resolves the SVL harness from the repository layout. It is a
product surface for this repo, not a standalone wheel without the SVL
compiler/runtime and `tools/mesh_synth.py`.

## Example result

The shipped `product/examples/target_example.csv` is the mesh for
`[0.2, 0.6, 1.0, 1.4, 1.8, 2.2]`. The 129 profile reports:

```
MZI-FORGE 0.2.0 [129]: TABLE_VALID ok=True real_err=1.94e-15 table_ok=True table_err=0.0110 svl_model=0.0e+00 unitarity=3.87e-04
Table indices: 8,25,41,57,73,90
```

For `product/examples/target_out_of_range.csv` (a target the shipped table
cannot represent), the two profiles diverge:

```
MZI-FORGE 0.2.0 [129]: TABLE_OUT_OF_RANGE ok=True real_err=5.86e-16 table_ok=False table_err=0.9826 svl_model=0.0e+00 unitarity=1.39e-04
MZI-FORGE 0.2.0 [2pi]: TABLE_VALID ok=True real_err=5.86e-16 table_ok=True table_err=0.0061 svl_model=0.0e+00 unitarity=5.78e-04
```

The full report includes the real angles, the table angles, the exact real
synthesis error, the table approximation error, the SVL/integer model
difference, the unitarity deviation, the runtime, the table profile, and
notes on the verdict. The JSON report is `mzi-forge/report/2`.

## Measured harness

`tools/mesh_synth.py` runs a mixed 20-case suite: 10 targets drawn from the
table's 0..pi angle range and 10 random real SO(4) matrices, seed 7, 8 starts
each. The authoritative run is `reports/mesh_synth.summary.json`:

- 20/20 exact real synthesis (max error `1.05e-15`).
- 20/20 SVL output matches the independent integer model exactly
  (`max diff 0.0`).
- 20/20 unitarity within `0.000612`.
- 11/20 targets have an exact 0..pi solution; the 10 targets generated in
  range plus one random one.
- For those with an exact in-range solution, the table approximation error
  is at most `0.01280` (the 129-point/rounding floor).
- For the 9/20 without an in-range exact solution, the best local table error
  is `0.7331` to `1.9136`: the fixed table is not a universal 4-mode
  synthesizer. The product reports this as `TABLE_OUT_OF_RANGE`.
- 10.10 s total, 0.50 s/case.

The 0..2pi extension (`--table 2pi`) was run on the same 20 cases
(`reports/mesh_synth_2pi.summary.json`):

- 20/20 table_ok (the shipped profile is 11/20); 20/20 real synthesis and
  20/20 SVL/integer model agreement still hold.
- 11/20 targets still have an exact 0..pi solution; the other 9 are the
  negative-sine cases the 2π table was built for.
- The maximum table error over all 20 is `0.0144`, versus `0.7331` to
  `1.9136` for the shipped profile's out-of-range cases.
- 10.63 s total, 0.53 s/case.

The product's own tests (`product/tests/test_product.py`) add ten tests:
the example report, validate-valid/validate-mismatch, invalid inputs, the
129/2π out-of-range comparison, 2π index validation, the CLI table option,
the CLI/harness projection on three targets, and JSON/Markdown report
output. The combined photonic suite is 51 passing: 5 mesh + 4 2π + 32
photonic + 10 product.

## Scope and limits

- 4 modes, 6 MZIs, real SO(4) only. No complex SO(N), no 8/16-mode scaling,
  no loss/noise/drift model, no calibration.
- The default is the shipped 129-point 0..pi table. The measured
  257-point 0..2pi extension is supported as `--table 2pi`; it is a
  proposed table profile, not a fabricated chip table. The 2π run closes
  the 4-mode angle-range gap with max table error `0.0144`; the remaining
  limit is the 4-mode/6-MZI parameterization, not the angle range.
- The fixed point model uses 10000 scale and the selected table; it is a
  model, not hardware. Hardware drift, fabrication tolerance, and loss are
  not measured.
- SVL is the implementation substrate. The product does not claim that SVL's
  type system or compiler is a moat for this workflow; the moat is the
  measured table/model validation loop and the report data.

## Tests

```bash
pytest -q product/tests/test_product.py tests/test_mesh_synth.py tests/test_mesh_synth_2pi.py tests/test_svl_photonic_qminsky.py
```

The product test uses the real SVL backend for the example and the CLI
projection. It does not stub the mesh.

## Files

- `product/mzi_forge/core.py` — target loading, synthesis/validation,
  reports, and the 129/2π table profiles.
- `product/mzi_forge/cli.py` — `mzi-forge` commands, including `--table`.
- `product/mzi_forge/demo.py` — the shipped/example run.
- `product/tests/test_product.py` — 10 product-surface tests.
- `product/examples/target_example.csv` — in-range 4x4 target.
- `product/examples/target_out_of_range.csv` — target the 0..π table cannot represent.
- `product/mzi_forge/examples/target_example.csv` — packaged example.
- `product/mzi_forge/examples/target_out_of_range.csv` — packaged out-of-range example.
- `examples/photonic_qminsky_mzi_2pi.svl` — the 257-point 0..2π table example.
- `tests/test_mesh_synth.py` — 129-point harness tests.
- `tests/test_mesh_synth_2pi.py` — 257-point/2π harness tests.
- `tools/mesh_synth.py` — the verified harness, 129 and 2π profiles.
- `reports/mesh_synth.summary.json` — the 20-case 129-point run.
- `reports/mesh_synth_2pi.summary.json` — the 20-case 2π run.
- `INVESTOR.md` — the investor memo, including what is not proven.