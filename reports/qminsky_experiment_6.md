# Q-Minsky experiment 6: search benchmark and register invariants

Date: 2026-12-12
Status: measured, negative on the speedup claim, positive on the register
invariants.

This is the real experiment behind recommendation 6. It does not add another
60 phenomena. It tests two claims from the Q-Minsky report with code that
runs, and reports what happened, including the negative result.

## What was actually tested

Claim A: "DEC-JZ + Q-seeding ... quadratic (Grover-like) speedup for
unstructured search."

Claim B: "DEC-JZ loop ... + Q-seeding ... branch-and-bound advantage" on
retrosynthesis (270 molecules / 331 templates).

What the repository contains: the Q-seeding and DEC-JZ primitives in
`examples/photonic_qminsky.svl` and `examples/bench_qminsky_candidates.svl`,
and tests for them. It does not contain a retrosynthesis dataset, a route
search engine, or a quantum speedup implementation. The Q-seeding primitive
is a deterministic xorshift32 + cos^2 table sampler; the shipped candidate
loop increments the register, computes Q-seeding, and emits the register
value. The Q-seed statistic is not used to prune or reorder candidates.

Because the 270/331 chemistry instance is absent, this experiment uses a
clearly labelled stand-in: a synthetic route-search DAG with exactly 270
nodes and 331 edges, six layers, one hidden cheap route, and a cost
threshold. It is not a chemistry dataset and makes no molecular claim.

## Method

Q-seeding is ported from the SVL example: 31-bit xorshift32, the 129-point
cos^2 table, truncating integer arithmetic, and the same
`shift_i = (173*low + 419*ctl)*128/6283` phase. The port is checked against
the SVL transcript (8 branches, 7 ones, sum 42817, min 318, max 9684).

Unstructured search: N = 270 candidates, one marked item, 30 seeds.
Measured in oracle calls:

- `linear_scan`: deterministic sequential scan, stops at the mark.
- `qminsky_literal`: the shipped loop's behaviour, sequential enumeration
  with one Q-seed per candidate; the statistic does not change the order,
  so this is a linear scan plus Q-seed overhead.
- `grovers_reference`: simulated ideal Grover, pi/4*sqrt(N) iterations,
  included only as the quantum reference.

Route search: one synthetic instance (270 nodes, 331 edges, threshold 7,
cheap path [10, 46, 73, 136, 208, 240]), 30 seeds, budget 5000 evaluations
per run. Three methods:

- `classical_bb`: best-first branch-and-bound with a threshold and an
  admissible lower bound (one per remaining layer; all edge costs >= 1).
- `qminsky_route`: stochastic DFS, Q-seeded child order, DEC-JZ budget, no
  admissible cost bound.
- `qminsky_route_bounded`: ablation, same DFS and admissible bound as B&B,
  Q-seeded child order. This isolates whether the advantage comes from the
  bound or from Q-seeding.

## Results

### Claim A: unstructured search

N = 270, one mark, 30 seeds. Oracle calls to find the mark:

| method | median | mean | min | max | success |
|---|---:|---:|---:|---:|---:|
| linear_scan | 146 | 138.03 | 1 | 260 | 1.0 |
| qminsky_literal | 146 | 138.03 | 1 | 260 | 1.0 |
| grovers_reference | 13 | 13 | 13 | 13 | 1.0 |

Median difference (qminsky_literal - linear_scan) = 0, bootstrap 95% CI
[0, 0]. The Q-seeding literal loop is a linear scan in oracle calls. It does
not show Grover-like quadratic speedup. The 13-query Grover figure is the
ideal reference, not a result of the Q-Minsky code.

### Claim B: route search on the 270/331 stand-in

One instance, threshold 7, cheap path cost 7. 30 seeds, budget 5000.

| method | success | median evals (successes) | max evals |
|---|---:|---:|---:|
| classical_bb | 1.0 | 20 | 20 |
| qminsky_route (unbounded) | 1.0 | 368 | 415 |
| qminsky_route_bounded | 1.0 | 16 | 16 |

The unbounded Q-Minsky DFS uses about 18x more evaluations than best-first
B&B on this instance. Adding the same admissible bound and threshold that
B&B uses reduces the Q-Minsky DFS to 16 evaluations, slightly better than
best-first B&B here. The active ingredient is the bound, not Q-seeding:
Q-seeding alone changes the child order but does not prune expensive paths.

This is a negative result for the report's framing. It does not show that
branch-and-bound is useless; it shows that the advantage in the comparison
is the branch-and-bound bound. A stochastic Q-seeding order without a bound
is not a branch-and-bound method.

### Register invariants

The register half of the report holds up, and in one case is stronger than
stated. Model: K control qubits, N counter levels,
CINC = |0^K><0^K| (x I_N) + (I - |0^K><0^K|) (x S_N),
W = (H_K (x) I) CINC (H_K (x) I).

Tested over K = 1..6 and N in {2,3,4,5,6,7,8,16,32,64}, numerical for
dimension <= 1024 (57 cases), structural for the three larger cases
(K=5,N=64; K=6,N=32 and 64).

| K | N | dim | FP numeric | FP expected | winding | W^N error |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 2 | 4 | 3 | 3 | -1 | 4.4e-16 |
| 1 | 8 | 16 | 9 | 9 | -1 | 1.8e-15 |
| 1 | 64 | 128 | 65 | 65 | -1 | 1.4e-14 |
| 2 | 2 | 8 | 5 | 5 | -3 | 8.9e-16 |
| 2 | 8 | 32 | 11 | 11 | -3 | 3.4e-15 |
| 2 | 64 | 256 | 67 | 67 | -3 | 2.8e-14 |
| 3 | 8 | 64 | 15 | 15 | -7 | 4.9e-15 |
| 3 | 64 | 512 | 71 | 71 | -7 | 2.8e-14 |
| 4 | 16 | 256 | 31 | 31 | -15 | 1.1e-14 |
| 4 | 64 | 1024 | 79 | 79 | -15 | 4.5e-14 |
| 5 | 16 | 512 | 47 | 47 | -31 | 1.1e-14 |
| 6 | 16 | 1024 | 79 | 79 | -63 | 1.1e-14 |

All 57 numeric cases: fixed-point dimension = N + 2^K - 1, winding =
-(2^K - 1), and W^N = I to within 4.5e-14. The three structural cases have
the same expected values (95, 95, 127) and were not numerically rank-tested
at dimension 2048/4096.

Corrections to the report's wording:

- FP = N + 2^K - 1 is the general law. The equality to 2^(K+1) - 1 holds
  only when N = 2^K. For N=10, K=3, FP is 17, not 15. Production K=6,
  N=64 is the special case, not the general formula.
- W^N = I on the whole space, not only on |0,0>. CINC is block diagonal
  with I_N and S_N blocks; each block to the N-th power is I_N, so CINC^N =
  I and W^N = I. The report's "on |0,0>" is unnecessarily narrow.
- The period is N for N > 1 (the S_N block has an eigenvalue of exact order
  N); for N = 1 the period is 1.

## What this means

1. The register claims are real and exactly verifiable. The formulas
   N + 2^K - 1 and -(2^K - 1) are confirmed, and W^N = I is a stronger
   statement than reported. Keep these; they are cheap to test and hard to
   fake.

2. The search speedup claim is not supported by the implemented Q-seeding
   loop. The literal loop is a sequential scan; Q-seeding does not change
   the candidate order. The route experiment shows the same thing: without
   an admissible bound, the stochastic DFS uses ~18x more evaluations than
   B&B; with the bound, it matches B&B. The bound is doing the work.

3. The 270/331 chemistry result is not measured, because the dataset and
   engine are not in the repository. The stand-in measures the mechanism, not
   retrosynthesis. Any claim about a 270-molecule/331-template chemistry
   speedup should be marked unverified until that instance exists and is run.

4. A genuine quantum advantage would need amplitude amplification (Grover)
   or a real quantum walk/Fourier-based search, not a PRNG branching
   statistic. The Grover reference here needs ~13 queries for N=270; the
   Q-Minsky literal loop needs ~146. If the team wants the claim, implement
   the former and re-run the same harness.

## Caveats

- One route instance, 30 seeds. The classical B&B is deterministic; the
  Q-Minsky methods are stochastic. The medians are not a distribution over
  problem instances. Per-seed rows are in the JSON.
- The stand-in has one hidden cheap route and a tight threshold; B&B's 20
  evaluations may be optimistic on harder instances. The direction (bound
  helps, Q-seeding alone does not) is the robust part; the magnitude is
  instance-specific.
- The Grover figure is an ideal simulation, not hardware and not a wall-clock
  comparison.
- The Q-Minsky bounded ablation is B&B with a different search order. It is
  not a quantum algorithm; it is a control for where the advantage comes
  from.

## Reproduce

```
python3 experiments/qminsky_search_bench.py --json reports/qminsky_search_benchmark.json
python3 experiments/qminsky_register_invariants.py --json reports/qminsky_register_invariants.json
python3 -m pytest tests/test_qminsky_search_bench.py -q
```

Artifacts: `experiments/qminsky_search_bench.py`,
`experiments/qminsky_register_invariants.py`,
`tests/test_qminsky_search_bench.py`,
`reports/qminsky_search_benchmark.json`,
`reports/qminsky_register_invariants.json`.