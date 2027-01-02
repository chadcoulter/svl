# 002 — qminsky 256-bit inversion under injected faults

Question: can the SVL 256-bit `qminsky` library (`examples/secp256k1_lib.svl`)
recover the correct scalar when up to two of five replicas are corrupted,
and does it scale to large distances without the spike process exhausting
memory?

## Method

* 5 independent 256-bit counters (the replicas) are decremented in lockstep;
  a bitwise 3-of-5 majority (`maj5`) produces the logical scalar `ctr`.  A
  single `scalar_mul(ctr, G)` is then evaluated on the corrected value.
  The TMR protects the counter, not the EC multiplication — the multiply
  runs once per attempt, which is why the speed work is in `mod_mul`, not
  in replicating the point multiplication.
* The target is `d = N - dist`; the loop starts at 1 and stops at `bound`.
* Each attempt is a full SVL program (fresh wasm instance per attempt);
  the runner reads the result limbs back and compares them to the expected
  value bit-for-bit.
* Fault injection corrupts one or more replicas at a fixed attempt
  (`faults = [(replica, seed, bit, at_attempt), ...]`).

## Results

No-fault sweep (the 5-replica program, fast modular multiply):

| dist | attempts | time before | time now | speedup | max RSS | limbs match |
|-----:|---------:|-----------:|---------:|--------:|--------:|:-----------:|
| 50   | 49       | 7.5 s       | 0.79 s   | 9.5x    | 96 MB   | yes |
| 500  | 499      | 36.9 s      | 4.32 s   | 8.5x    | 97 MB   | yes |
| 2000 | 1999     | 148.2 s     | 16.15 s  | 9.2x    | 97 MB   | yes |
| 5000 | 4999     | 445.1 s     | 40.57 s  | 11.0x   | 97 MB   | yes |

The runner reports `FOUND` at `dist - 1` attempts in every case, i.e. one
attempt per distance step plus the initial one, and the 256-bit result
matches the expected `d` exactly.  Peak RSS stays flat at ~97 MB across
the whole sweep (the allocator fix below), including the 5000-attempt run.

Fault cases (small distance, bound 100):

| faults | status | attempts | time | result |
|-------:|:------:|---------:|-----:|:-------|
| none | FOUND | 49 | 0.75 s | matches |
| 1 | FOUND | 49 | 0.69 s | matches |
| 2 | FOUND | 49 | 0.69 s | matches |
| 3 | NOT FOUND | 100 | 1.07 s | control: 3 of 5 replicas faulty exceeds 3-of-5 correction |

The 3-fault case is expected to fail: a 3-of-5 majority corrects up to
two faults, and three corrupted replicas can legitimately form the
majority.  It is a control, not a pass criterion.

## Fast modular multiplication

The old `mod_mul` was double-and-add over the 256 bits of the multiplier:
256 modular additions per multiply, ~15-17 us per call in a 100k-call
benchmark (the earlier 2.17 s total included compile and cold start).
It dominated the runtime: stubbing it out dropped 600 attempts from
~44 s to 0.46 s.

The replacement is a 512-bit schoolbook product plus the secp256k1
special-form reduction `2^256 = 2^32 + 977`:

* 16x16-bit limb products are split into two 16-bit halves, because the
  SVL `int` is i32 and has no 64-bit product type;
* the 512-bit product is accumulated in 32 16-bit limbs;
* the high 256 bits are folded with the special form; the folded value
  can be 289 bits, so the top carry is kept as a separate term, and the
  two high 16-bit limbs are never combined into a 32-bit i32 (that would
  go negative once `hi >= 2^31`, which silently corrupted large inputs);
* the final result is conditionally reduced once, since it is
  `< P + 2^64`.

`mod_mul` dispatches on the modulus: the fast special-form path is used
for the field prime `P = 2^256 - 2^32 - 977`; a generic double-and-add
fallback handles the group order `N` used by ECDSA (the special form is
field-prime-specific).  The fallback is the original algorithm and
requires `a,b < p`, which is the ECDSA contract.

Correctness and speed:

* 98/98 full-range fuzz cases for `mod_mul(_, _, P, _)` — 0, 1, `P-1`,
  `P`, `P+1`, `2^256-1`, and 80 random 256-bit operands, compared to
  Python `(a*b) % P`;
* 25/25 fuzz cases for `mod_mul(_, _, N, _)` with `a,b < N` (generic
  path), compared to Python `(a*b) % N`;
* all 15 `tests/test_secp256k1_*.py` tests pass, including ECDSA sign/verify
  and the negative controls;
* 100,000-call multiply benchmark (warm, median of 5): old 1.51 s,
  fast 0.131 s — 11.5x on the multiply itself.  The earlier 2.17 s /
  0.82 s figures included compile and cold start and gave ~5.2x.

## Conventional comparison (mod_mul only, same SVL/wasmtime runtime)

The old double-and-add is not the only conventional option.  A
conventional 16-bit-limb Montgomery REDC (schoolbook product + 16-pass
REDC, 32-bit products split because SVL `int` is i32) was implemented in
the same runtime and measured against the old naive path and the new
special-form path.  N = 100,000 calls, one warm-up, median of 5 runs;
operands are P/2 and P/3 with limb 0 varied to prevent hoisting.  The
running checksum and low limb match an independent Python simulation.
The Montgomery implementation was fuzzed 40/40 on full 16-limb results
(edge values, P-1, P-2, P/2, P/3, random).

| method | us/call | vs naive | vs fast |
|---|---:|---:|---:|
| naive double-and-add | 15.12 | 1.00x | 11.5x |
| Montgomery REDC (conventional) | 1.75 | 8.63x | 1.34x |
| fast special-form (this work) | 1.31 | 11.53x | 1.00x |
| loop/checksum only | 0.001 | — | — |

Numbers are from the latest `bench_modmul.py` run; repeated runs vary by
less than 2%.  The comparison is on P (the field prime).  The fast
special form is P-only; the N/ECDSA-order path still uses the generic
naive fallback, so a generic Montgomery/Barrett would be the relevant
baseline there (not measured end-to-end here).

Interpretation:

* The special-form is ~1.34x faster than a same-runtime Montgomery, not
  ~10x.  The schoolbook product dominates; the special form avoids the
  16-pass Montgomery carry loop but does not change the product cost.
* The old naive double-and-add is ~11.5x slower than the fast path and
  ~8.6x slower than Montgomery.  The 5-11x end-to-end numbers in this
  spike are against the old naive implementation, not against all
  conventional methods.
* A Montgomery-based end-to-end run would be roughly 1.34x slower than
  the 40.57 s fast run at the multiply level (about 55 s); that is an
  estimate, not a measured end-to-end Montgomery sweep.  It would still
  be ~8x faster than the old 445.1 s naive run.
* These are 16-bit-limb SVL/wasmtime numbers.  Native 64-bit-limb
  implementations (libsecp256k1-style) are a different regime; this
  comparison isolates the reduction algorithm, not the word size or
  wasmtime overhead.
* `scalar_mul` is still double-and-add (256 doublings + up to 256
  additions).  Windowed/fixed-window scalar multiplication is separate
  headroom; this benchmark does not measure it.

End-to-end: the 5000-attempt sweep went from 445.1 s to 40.57 s
  (11x), with the same 4999-attempt result and flat memory.

## OOM root cause

The SVL `examples/secp256k1_lib.svl` allocated per-iteration temporaries
(`jacobian_double` 15 arrays, `jacobian_add` 17 arrays, `mod_mul` 2,
`scalar_mul` 12 per bit) and never freed them.  The wasm backend's
`$alloc` is a bump allocator with no automatic reclamation; without an
explicit `free`, every attempt added ~1.5 MB of live memory:

* 2000 attempts: `maxrss 3,175,264 KB` (3.17 GB), 785,331 minor faults,
  completed only by luck of the box headroom;
* 5000 attempts: the 4 GiB wasm memory ceiling was reached, the allocator
  executed its `unreachable` trap (this is the `mod_mul` "trap" seen in
  the earlier failure), and the process/box ran out of memory around
  190 s with no stdout captured.

The fix is in `examples/secp256k1_lib.svl`:

* every helper now frees its temporaries before returning (`mod_mul`,
  `mod_pow`, `mod_sub_mod`, `jacobian_double`, `jacobian_add`,
  `to_affine`, `scalar_mul`, `sign_ecdsa`, `verify_ecdsa`);
* `scalar_mul` hoists its per-bit arrays (`nx/ny/nz`, `ax/ay/az`) out of
  the loop so they are allocated once instead of 256 times;
* a comment records the rule: any array allocated by a helper must be
  freed, and the frees are load-bearing.

After the memory fix, peak RSS stayed at ~95 MB and the 5000-attempt sweep
finished in 445 s with the old multiply.  The fast modular multiplication
then reduced that run to 40.57 s (see above).

## Reproduce

```bash
cd spikes/002-qminsky-256ft
python3 one_case.py 5000 5500      # dist=5000, bound=5500
python3 bench_modmul.py            # naive vs Montgomery vs fast mod_mul
python3 -m pytest test_modmul_mont.py -q   # 40/40 full-limb Montgomery fuzz
```

`one_case.py` is a thin wrapper over `run_attempt.run_case`.  The
spike's own `main()` also runs the small fault cases and the 20000-bound
large case (about 2-3 min each with the fast multiply, versus ~30 min
with the old one).

## Status

* Heap leak: fixed in the working tree (uncommitted).
* Fast modular multiplication: integrated; 98/98 field-prime fuzz,
  25/25 order-N fuzz, 15 secp tests pass.
* 256-bit limb comparison: exact for every sweep and fault case above.
* dist 50→5000: `FOUND` at `dist - 1`, 40.57 s for 5000 attempts,
  ~97 MB flat, 11.5x faster than the old naive multiply (1.35x
  faster than a same-runtime 16-bit Montgomery).  The 5-11x end-to-end
  figures are vs the old naive, not vs all conventional methods.
* Conventional benchmark/fuzz: `bench_modmul.py` (warm medians) and
  `test_modmul_mont.py` (40/40 full 16-limb).