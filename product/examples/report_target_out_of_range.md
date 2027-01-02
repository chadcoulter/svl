# MZI Forge report

- Product: `mzi-forge` 0.2.0
- Schema: `mzi-forge/report/2`
- Verdict: **TABLE_VALID**
- Table: `2pi`
- OK: True
- Runtime: 0.605 s

## Metrics

| Field | Value |
|---|---|
| real_err | 5.86337e-16 |
| pi_real_err | 0.725635 |
| table_ok | True |
| table_err | 0.00607206 |
| svl_model_maxdiff | 0 |
| svl_target_err | 0.00607206 |
| unitarity_maxdiff | 0.00057822 |

Table indices: `135,95,182,194,203,32`
Real angles: `3.308889, 2.337756, 4.460587, 4.756276, 4.982773, 0.781401`
Table angles: `3.308889, 2.337756, 4.460587, 4.756276, 4.982773, 0.781401`

## Notes

- The 0..2pi table includes the negative-sine half; the best 0..pi-only solution has error 0.7256.
- The 0..2pi table represents the target within the product tolerance.

## Scope

4-mode real SO(4) MZI meshes, the selected 129-point (0..pi) or 257-point (0..2pi) table profile, and the SVL backend. This is not a general photonic CAD or complex-unitary simulator.
