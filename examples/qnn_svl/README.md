# SVL port of the NumPy wide-angle QNN trainer

This directory ports `qnn_backprop.py` (the NumPy reverse-mode trainer for the
wide-angle qminsky ansatz) to SVL.  The SVL program is the deliverable; NumPy
appears only in the differential test as an oracle.

The circuit is 12 qubits, 2 layers, and `k` RY/RZ pairs per qubit per layer,
followed by a ring of 12 CNOTs.  The parameter vector has
`2 * 12 * 2 * k = 48k` entries.  The SVL `train_step` returns the loss and the
full gradient vector in one flat array: element 0 is the loss, elements
`1..48k` are the gradients in parameter order.

## Files

| File | Purpose |
|---|---|
| `qnn.svl` | The SVL implementation: state evolution, adjoint pass, gradient accumulation, chunked checkpointing, and two parameter-generating wrappers. |
| `qnn_backprop.py` | NumPy reference (reverse-mode trainer, chunked checkpointing). |
| `qnn_test.py` | Compiles `qnn.svl` once and compares loss and every gradient against the reference, plus a finite-difference check of the reference. |

## Run

From the repository root:

```bash
python3 examples/qnn_svl/qnn_test.py
```

The test builds one Wasm module and runs 38 checks: `k` in
`1, 2, 4, 8, 16, 32, 64, 100` for both labels, seeded random parameter sets
for smaller `k`, and `y = 0.5`.  It also checks the NumPy analytic gradients
against central differences at `k = 2`.  The suite takes about 20 seconds;
the NumPy reference dominates at `k = 64`/`100`, while the SVL calls themselves
are ~0.26 s at `k = 100`.  The last recorded run:

```text
38 checks, 0 failure(s), worst lossdiff=9.65e-13, worst graddiff=2.39e-12
FD check k=2: max |analytic - numeric| = 5.93e-10
```

Tolerances are `1e-10` for loss and `1e-9` for gradients; the observed worst
gradient error is `2.4e-12` at `k = 16` with random parameters, and
`2.7e-13` at `k = 100` with the deterministic sine parameters.

## Gate conventions (important)

The port matches `qnn_backprop.py` exactly, including its slightly unusual
conventions:

* State is a flat real array `s[0:N]`/`s[N:2N]` with `N = 2^12`.
* `RY`/`RZ` on qubit `q` use the NumPy reshape convention: the state is
  `[2]*12`, axis `q` is the **most significant** axis, so the flat index step is
  `1 << (11 - q)`.  This is the opposite of the little-endian `applyRY` in
  `qmesh_studio/site/qnn_core.js`, whose step is `1 << q`.
* `CNOT(control, target)` uses bit `control` as the mask and bit `target` as
  the flip, i.e. `step = 1 << target`, `mask = 1 << control`.
* The loss is `P(bit 0 = 0)` (the least-significant bit), matching NumPy's
  `p1`/`loss_grad` and `qnn_core.p1`.

So this is a faithful port of the **NumPy implementation**, not a claim that
it matches `qnn_core.js` gate-for-gate.  If the goal is to match the JS core,
the RY/RZ qubit ordering would need to be changed to little-endian; the
measurement bit would stay bit 0.

## Implementation notes

* Forward: apply the fixed encoding rotations, then per layer
  `RY/RZ` pairs and the CNOT ring.
* Reverse pass: start from the loss derivative with respect to the real/imag
  amplitudes, walk the gates backward, and for each parameterized rotation
  accumulate `sum(g * dM @ s_before)` into `grads[gpidx]` before applying the
  adjoint gate.
* Checkpointing: the forward pass stores a state every 256 gates
  (`CHUNK = 256`); the backward pass replays each chunk and keeps only that
  chunk's pre-gate states.  Memory is therefore
  `O((ngates/CHUNK + CHUNK) * N)`, not `O(ngates * N)`.  At `k = 100`
  (`ngates = 4826`) this is a few MB of checkpoints plus a 16 MB chunk buffer,
  versus ~315 MB for storing every pre-gate state.
* The wrappers `qnn_run_train` and `qnn_run_train_r` allocate parameters and
  call `train_step`.  They fill the parameter array with a float counter
  (`pf += 1.0`) rather than an integer-to-float cast, so they do not require
  the `int_to_f64` compiler additions.  The core `qnn_train_step` takes an
  already-allocated parameter array and has no such dependency.

## Not included

* No parameter-shift path; the gradients are reverse-mode, matching the NumPy
  reference.
* No float32 specialization; all SVL arrays here are f64.
* No training loop/optimizer; this is a single loss-and-gradient evaluation,
  which is the primitive the NumPy `train_step` exposes.