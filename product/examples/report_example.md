# MZI Forge report

- Product: `mzi-forge` 0.2.0
- Schema: `mzi-forge/report/2`
- Verdict: **TABLE_VALID**
- Table: `129`
- OK: True
- Runtime: 0.568 s

## Metrics

| Field | Value |
|---|---|
| real_err | 1.94289e-15 |
| pi_real_err | 6.66134e-16 |
| table_ok | True |
| table_err | 0.010983 |
| svl_model_maxdiff | 0 |
| svl_target_err | 0.010983 |
| unitarity_maxdiff | 0.0003867 |

Table indices: `8,25,41,57,73,90`
Real angles: `3.341593, 0.600000, 2.141593, 1.741593, 4.483185, 5.341593`
Table angles: `0.200000, 0.600000, 1.000000, 1.400000, 1.800000, 2.200000`

## Notes

- The target has an exact in-range solution and the table approximation is within the product tolerance.

## Scope

4-mode real SO(4) MZI meshes, the selected 129-point (0..pi) or 257-point (0..2pi) table profile, and the SVL backend. This is not a general photonic CAD or complex-unitary simulator.
