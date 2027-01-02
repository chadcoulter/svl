# npl — a NumPy-style array library for SVL

`npl.svl` is a flat, one-dimensional, float64 array library written in SVL and
run through the repo's Wasm backend. It covers the part of NumPy's array API
that SVL can express without shape metadata: creation, elementwise arithmetic
and math, reductions, and small dense linear algebra.

The SVL source is the deliverable. NumPy appears only in the differential test
as an oracle; the library calls no Python and imports no NumPy.

## Files

| File | Purpose |
|---|---|
| `npl.svl` | The library (`module npl`). |
| `npl_test.py` | Compiles the library once, runs 139 differential cases against NumPy, checks determinism, a checker canary, and a mutated-library negative control. |
| `npl_bench.py` | Same-workload SVL vs NumPy throughput measurement. |

## Run

From the repo root:

```bash
python3 examples/np_svl/npl_test.py
python3 examples/np_svl/npl_bench.py
```

The test exits 0 only when all cases pass, two full runs agree, a deliberately
wrong expectation is rejected, and a deliberately broken library is rejected.
Last recorded run: **139/139 passed, deterministic, canary and negative control
both detected** (~0.55 s for two full suite runs; the negative control adds a
second compile/run).

## Scope

In scope:

* flat arrays with the SVL layout `[len, e0, e1, ...]`, f64 elements;
* creation: `zeros`, `ones`, `full`, `arange` (float step), `linspace`;
* elementwise: add/sub/mul/div, scale, neg, abs, sqrt, exp, log, sin, cos, pow;
  plus `*_out` variants and aliasing-safe in-place forms for the binary ops;
* reductions: sum, prod, min, max, mean, norm2, argmin, argmax, all/any nonzero;
* linalg: dot, matmul (row-major, with `out`), transpose, copy, slice.

Deliberately out of scope (and why):

* **n-d shapes and broadcasting.** SVL arrays are flat handles with a length
  word; there is no shape or stride metadata. `matmul` takes explicit `m, k, n`
  and is row-major. Axis-aware reductions would require a shape convention.
* **float32.** SVL has a separate `float32` type. The f32 path is a
  mechanical specialization (separate declarations and builtins), not a
  template; it is not claimed here.
* **object/string/bool arrays, fancy indexing, structured dtypes.** Not
  expressible in the flat f64 core.
* **errors/exceptions.** SVL has no raising calls in this path. Empty
  `min`/`max` return NaN (NumPy raises); `arange` with step 0 returns empty
  (NumPy raises); out-of-range `slice` indices hit SVL's bounds check and trap.
* **mismatched lengths** in binary/dot/matmul calls are a contract violation;
  there is no length check.

## API

All functions take the explicit length `n` (or matrix dimensions), because the
array handle carries the length but the call site is the only place the
semantics are documented. Returned arrays are caller-owned: free them with
`free`, or use an `*_out` function to write into a buffer you already own.

Creation:

```
np_zeros(n) -> [float]
np_ones(n)
np_full(n, v)
np_arange(start, stop, step)     # walked count; step 0 -> empty
np_linspace(start, stop, num)    # num <= 0 empty, num == 1 -> [start]
```

Elementwise (all allocate a fresh output unless `_out`):

```
np_add / np_sub / np_mul / np_div(a, b, n)
np_add_out / np_sub_out / np_mul_out / np_div_out(out, a, b, n)
np_scale(a, s, n)   np_scale_out(out, a, s, n)
np_add_inplace / np_sub_inplace / np_mul_inplace / np_div_inplace(a, b, n)
np_neg(a, n)  np_abs(a, n)
np_sqrt / np_exp / np_log / np_sin / np_cos / np_pow(a, b, n)
```

Reductions:

```
np_sum / np_prod / np_min / np_max / np_mean(a, n)
np_norm2(a, n)                  # sqrt(sum(x*x))
np_argmin / np_argmax(a, n)     # first index on ties; -1 when n == 0
np_all_nonzero / np_any_nonzero(a, n)
```

Linear algebra:

```
np_dot(a, b, n)
np_matmul(a, b, m, k, n)                  # row-major, allocates
np_matmul_out(out, a, b, m, k, n)
np_transpose(a, n, m)                     # n x m -> m x n
np_copy(a, n)  np_slice(src, start, count)
```

`np_arange` computes its count by walking the interval (SVL has no f64->i32
cast), then fills with `start + i*step`. At floating-point boundaries this can
differ from NumPy's length by one for adversarial steps; the tested steps are
exact or well separated. `np_linspace` uses `start + i*step` with
`step = (stop-start)/(num-1)`, matching NumPy's formula for the tested cases.

Semantics that differ deliberately:

* `np_min`/`np_max` on `n == 0` return NaN rather than raising.
* `np_arange(..., 0.0, ...)` returns empty rather than raising.
* `np_mean` on `n == 0` is NaN (`0/0`), matching NumPy's value with its warning.
* `np_argmin`/`np_argmax` on `n == 0` return -1; NumPy raises.
* `np_all_nonzero`/`np_any_nonzero` on `n == 0` follow NumPy (`1`/`0`).

## Verification

`npl_test.py` generates one SVL function per case. Each case builds its inputs
with `zeros_f64` + indexed stores, calls one library function, and returns an
array, f64, or i32. The harness:

* compiles the library plus the generated cases once;
* instantiates a fresh Wasm module per case (fresh linear memory, so a leaked
  temporary cannot hide across cases);
* reads the returned length word and every f64, and compares with NumPy using
  `rtol/atol` and `equal_nan` (so `inf`, `-inf`, and NaN semantics are checked
  where the library defines them);
* runs the whole suite twice and requires identical results;
* runs a checker canary (a wrong expectation must be rejected);
* compiles a mutant library (`np_add_out` changed to multiply) and requires the
  suite to fail.

Coverage includes empty arrays, single elements, ties in argmin/argmax, zero
and negative divisors, log(0)/log(negative)/sqrt(negative)/0^negative edge
values, 1D/2D matmul shapes including zero-length inner/outer dimensions,
transposes, and `out=`/in-place aliasing (including `out == a` and `out == b`).

The suite also smoke-tests the `int_to_f64` / `int_to_f32` builtins, which the
library's index math uses (see below).

### Compiler dependency

SVL has no implicit int<->float conversion. `np_arange` and `np_linspace` need
index math, so the library calls `int_to_f64(i)`. The type checker already
knew `int_to_f32` but the Wasm backend had no codegen for it, and `int_to_f64`
did not exist. Two small additions were made:

* `svl/type_inference.py`: `int_to_f64` — int argument, `float` result.
* `svl/compiler_wasm.py`: codegen for `int_to_f32` (`f32.convert_i32_s`) and
  `int_to_f64` (`f64.convert_i32_s`).

These are builtin codegen additions, not new language syntax. The existing
compiler/type tests still pass (`test_svl_compiler.py`,
`test_svl_type_lowering.py`, `test_svl_kinds_and_vec.py`). If the compiler is
not patched, `np_arange`/`np_linspace` will not compile; the rest of the library
is independent.

## Throughput (same workload, this machine)

`npl_bench.py` loops the operation `reps` times inside one Wasm call and
compares with NumPy doing the same number of calls. Warm-up and best-of-5;
numbers vary by machine/run.

| op | n | SVL ms | NumPy ms | SVL/NumPy |
|---|---:|---:|---:|---:|
| add | 1,000,000 | 1.81 | 1.46 | 1.24x |
| sum | 1,000,000 | 0.93 | 0.50 | 1.87x |
| dot | 1,000,000 | 1.07 | 0.52 | 2.08x |
| matmul (256^3) | 65,536 out | 20.25 | 0.29 | 70.4x |

SVL's elementwise loops are within ~1.2–2x of NumPy for memory-bound work; the
naive matmul is not competing with BLAS. This is a correctness/portability
library, not a replacement for NumPy's numeric throughput. The matmul row
counts output elements; its arithmetic intensity is 2n per output element.

## Extending it

* **f32 specialization:** duplicate the module with `float32` types,
  `zeros_f32`, `int_to_f32`, `sin_f32`/`cos_f32`, and f32 extern bindings;
  keep the same case structure but compare against NumPy float32 with a
  dtype-appropriate tolerance. Do not promote f32 to f64 silently.
* **Axis reductions / shapes:** add a shape/stride representation first; a
  flat `(ptr, len)` cannot express `axis=1`.
* **More linalg:** add `*_out` variants and blocked matmul; measure before
  claiming a BLAS-level win. The current matmul is a naive i-j-k loop.

## Repo state

The library lives under `examples/np_svl/`. The compiler additions above are
uncommitted working-tree changes alongside other in-progress work in the
checkout; this README describes only the npl change and its tests.