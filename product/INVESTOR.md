# MZI Forge — investor memo (v0.2, prototype)

**Status:** engineering prototype, not a company. No customer, no pilot, no
hardware, no revenue, no market-size study. This memo is deliberately
separating measured engineering from unvalidated business assumptions.

## One-line

A design-time compiler/checker that turns a target 4-mode photonic MZI mesh
into verified MZI table indices, runs the shipped SVL mesh, and tells you
whether the shipped 129-point 0..pi table can realize the target or whether
the measured 257-point 0..2pi extension is required.

## The gap being sold

The repo already had a fixed 4-mode MZI mesh, a generator for more meshes, and
a 129-entry table of cos/sin samples covering MZI angles 0..pi. What it did
not have was the loop a designer needs:

1. Here is a target 4x4 real SO(4) unitary.
2. What six MZI angles realize it?
3. Are those angles in the table's 0..pi range?
4. If not, what is the best the table can do, and how wrong is it?
5. Does the SVL fixed-point mesh, when actually run, match an independent
   integer model and the target?

The product is that loop, with a report and a verdict. It ships two measured
profiles: the shipped 129-point 0..pi table, and a 257-point 0..2pi extension
that adds the negative-sine half. The 129 profile's out-of-range verdict is
the point: it stops a designer from asking a foundry to fabricate a mesh the
shipped table cannot represent. The 2pi profile is a measured proposed
table, not a fabricated chip table.

The customer is a photonic integrated-circuit designer or quantum-hardware lab
doing mesh design review, calibration, or pre-fabrication check. That is the
assumed buyer, not an interviewed one.

## What is measured

Authoritative run: `reports/mesh_synth.summary.json` (20 cases, seed 7, 8
starts each; 10.10 s total, 0.50 s/case).

- 20/20 exact real mesh synthesis: max error `1.05e-15`.
- 20/20 SVL output matches the independent integer model exactly: max diff
  `0.0`.
- 20/20 unitarity within `0.000612`.
- 11/20 targets have an exact 0..pi solution.
- For those with an exact in-range solution, table approximation error is at
  most `0.01280` (the 129-point/rounding floor).
- For the 9/20 without an in-range exact solution, the best local table error
  is `0.7331` to `1.9136`. The fixed table is not a universal 4-mode
  synthesizer. The product reports this as `TABLE_OUT_OF_RANGE`, not a hidden
  success.

The 0..2pi extension was run on the same 20 cases
(`reports/mesh_synth_2pi.summary.json`, `--table 2pi`):

- 20/20 table_ok (the shipped profile is 11/20); 20/20 exact real synthesis
  and 20/20 SVL/integer model agreement still hold.
- 11/20 targets still have an exact 0..pi solution; the other 9 are the
  negative-sine cases the 2pi table was built for.
- The maximum table error over all 20 is `0.0144`, versus `0.7331` to
  `1.9136` for the shipped profile's out-of-range cases.
- 10.63 s total, 0.53 s/case.

The product demo (`product/examples/target_example.csv`) is `TABLE_VALID`:
real error `1.94e-15`, table error `0.0110`, SVL/integer model difference
`0.0`, unitarity `3.87e-04`, table indices `8,25,41,57,73,90`. For
`product/examples/target_out_of_range.csv`, the 129 profile is
`TABLE_OUT_OF_RANGE` with table error `0.9826`; the 2pi profile is
`TABLE_VALID` with table error `0.0061`.

Tests: the product adds ten tests (example report, validate-valid,
validate-mismatch, invalid inputs, the 129/2π out-of-range comparison, 2π
index validation, the CLI table option, CLI/harness projection on three
targets, JSON/Markdown report, plus the report schema), and the 2π harness
adds four. The combined suite is 51 passing: 5 mesh + 4 2π + 32 photonic +
10 product. The full command is in `product/README.md`.

The independent checks are real, not self-reported by the product: the real
synthesis is a `scipy.optimize.least_squares` fit to the target; the integer
model is a separate implementation of the fixed-point table mesh; the SVL
module is compiled and run through the repo's WASM backend; the table error is
measured against the same independent model. The product does not claim
hardware accuracy, fabrication tolerance, or multi-mode behavior.

## Why it is defensible — and where it is not

The algorithm is not the moat. Target-to-angle synthesis with least squares is
commodity; the fixed-table approximation is a known approximation. The
defensible assets are:

- the measured table/model behavior: exactly where the 129-point table works
  and where it does not, with a reproducible harness;
- the SVL-backed independent run: the product's output is not just a Python
  estimate, it is the actual SVL module executed on the repo's backend;
- the report schema and verdict taxonomy, which make the limitation
  machine-readable and auditable;
- the data: 20 targets under both the 129-point and 257-point table
  profiles, the in-range/out-of-range split, and the table error
  distribution. This is the kind of measurement that makes a hardware/table
  claim credible.

It is not defensible yet as a general photonic CAD tool. It is 4-mode, real
SO(4), 6 MZIs, no complex units, no noise, no calibration, no multi-mode
scaling, no hardware. The optimizer could be replaced by a vendor's; the
moat has to come from the table data, the workflow, and customers who trust
the verdict.

## Business model (hypothesis)

- Software license or subscription for design-review/verification workflows.
- Enterprise support and calibration/reproducibility for a design house.
- API/batch access for layout and test-generation pipelines.
- Later: hardware/foundry-specific table profiles and calibration reports.

Pricing is a hypothesis. There is no willingness-to-pay test, no pilot price,
and no sales data. A plausible starting position is a per-seat or per-project
license, but that is a guess, not evidence.

## Market and competition (honest gaps)

- No TAM/SAM/SOM, no buyer interviews, no win/loss data. The assumed market is
  narrow: photonic IC design teams and quantum hardware labs that use MZI
  meshes. It is a real niche, but the size is unknown and may be small.
- General quantum simulators (Qiskit, QuTiP, numpy) cover general simulation,
  not this specific table-aware synthesis/validation/report loop. The product
  should not be pitched as a general simulator.
- Photonic CAD/EDA vendors may have mesh synthesis or design-rule checks. The
  wedge is the explicit table-limit verdict and the independent SVL run; if a
  vendor already has that, the product must integrate or differentiate on the
  measurement, not duplicate it.

## Roadmap with measured exit criteria

- v0.2 (this): 4-mode real SO(4), 129-point and 257-point table profiles,
  JSON/MD reports. Exit: both 20-case runs pass; the 2π run is 20/20
  table_ok with max table error `0.0144`.
- v0.3: 8/16-mode or complex SO(N) extension, with a measured pass rate and
  error on a library of targets; explicit statement of where the table/model
  stops. Exit: a published target library and a measured generalization claim.
- v0.4: batch/API, CAD integration, design-rule checks, noise/drift models.
  Exit: a design partner uses it on a real mesh and the workflow time/error
  is measured against their current process.
- v1.0: hardware/foundry-specific calibration profiles and a verified
  fabrication handoff. Exit: hardware or foundry data, not simulation.

The negative-sine range is now measured and implemented as a 257-point
0..2π profile; it is a proposed table, not a fabricated chip. The next
technical step is multi-mode/complex behavior and adoption of the 2π profile
in a hardware/foundry story; the 4-mode/6-MZI parameterization remains the
model limit.

## What is proven / not proven

Proven in this repo:

- A real 4-mode SO(4) synthesis loop with a 20-case harness and 20/20 exact
  real results.
- An independent integer model and the SVL WASM execution agree exactly on
  those cases.
- The 257-point 0..2π table profile: 20/20 table_ok, 20/20 real/model
  agreement, max table error `0.0144`.
- The product CLI/API/JSON/Markdown reports and the product tests.
- The fixed table's in-range/out-of-range behavior, measured, not asserted.

Not proven:

- That a photonic design lab will pay for this.
- That the market is large enough.
- That the 4-mode result generalizes to the 20–100+ mode chips real photonic
  designs use.
- That the 0.0128 in-range and 0.0144 2π table errors are acceptable to a
  customer or a foundry.
- That the 2π table is a fabricated chip table; it is a measured proposed
  profile.
- That SVL is the right implementation substrate for a product; the mesh tool
  could be built in Python/QuTiP, and the SVL dependency is a risk.
- That there is any hardware/foundry validation.

## Risks and mitigations

- **The shipped table is 0..pi.** Mitigation: ship both profiles; the 129
  out-of-range verdict is the product for the shipped table, and the 2π
  profile is a measured proposed table, not a fabricated chip. Do not claim
  the 2π table is fabricated.
- **Small/narrow market.** Mitigation: start with one design-partner segment and
  a workflow-saving use case, not a broad platform.
- **No hardware.** Mitigation: phase 1 is simulation/validation; phase 2 needs
  a foundry/partner or hardware access. Do not claim fabricated-chip results.
- **Generic algorithm.** Mitigation: own the table data, the measured limits,
  the report schema, and the integration; partner or acquire if the algorithm
  is commoditized.
- **SVL dependency.** Mitigation: keep the independent integer model and the
  harness; make the SVL backend swappable if the product outgrows it.
- **No team/advisor signal.** Mitigation: the next step is a design-partner
  conversation and a named technical advisor, not more features.

## What would make this investable

A paid or signed pilot with a photonic design lab, a measured workflow-time
or error-rate improvement against their current process, and a path to
multi-mode/complex behavior. The strongest single artifact would be a design
partner saying: "we would have caught this mesh error before fabrication."

The next 90 days, if this were a real company plan:

1. 3 design-partner interviews; document the current mesh-review/calibration
   workflow and the cost of a wrong mesh.
2. One paid or hosted pilot on a real 4-mode/8-mode target, including the
   129-vs-2π comparison on a target the shipped table cannot represent;
   measure time, error, and whether the out-of-range verdict changed a
   decision.
3. Adopt the 2π table profile in the pilot or a design-partner flow; test
   16-mode/complex behavior with a published pass/error table.
4. A willingness-to-pay test and a market-sizing method, not a guessed TAM.

No fundraise ask is appropriate for v0.2. This is a prototype with a real
engineering wedge and a real limitation; the investable version starts after
a pilot and a measured customer outcome.

## Bottom line

This is a genuine, tested engineering product for a narrow step in photonic
chip design. It now ships two measured table profiles: the shipped 0..pi
table with an out-of-range verdict, and a 257-point 0..2pi profile that
closes the 4-mode angle-range gap at max table error `0.0144`. It is not yet
an investor-worthy company: there is no customer, no hardware evidence, no
market sizing, and no willingness-to-pay data, and the 2π table is a proposed
profile, not a fabricated chip. The product is worth building further if a
design partner will run a pilot; the memo's job is to make that next step
explicit rather than to dress the prototype as a company.