# 001: qminsky SVL and private-key / address matching

Question: can the qminsky SVL substrate (Q-Minsky registers plus the SVL
secp256k1 library) either derive a public address from a private key, or
recover the private key from a public key, without nonce bias?

This spike separates the two directions. They have different answers.

## Approach

- **001a d -> Q.** Generated SVL imports `secp256k1_lib.svl`, sets a 256-bit
  d, calls `scalar_mul` / `to_affine`, and prints the affine X/Y limbs. The
  spike runner compiles with `base_dir = examples/` and executes in Wasmtime;
  the output is compared with the independent `cryptography` oracle.
- **001b Q -> d, small bounds.** Generated SVL imports `secp256k1_lib.svl`.
  A Q-Minsky `inc`/`ctl` register is the loop counter; a 16-limb d register
  is incremented with carry. Each candidate computes dG and compares it to
  the target Q. The test covers small boundaries, the last iteration, an
  out-of-bound target, the 65535 -> 65536 limb carry, and a full-size target
  inside a tiny bound.
- **001c address encoding control.** The repo's
  `examples/secp256k1_address_harness.py` builds a full SVL P2PKH program
  (secp256k1 point + SHA-256 + RIPEMD-160 + Base58Check) and compares it
  with an independent Python encoder. This is the address step, not a
  qminsky loop.

Run:

```sh
python3 spikes/001-qminsky-key-match/run_spike.py
python3 examples/secp256k1_address_harness.py
```

## Results

### 001a: d -> Q

| d | result |
|---|---|
| 12345 | match = True |
| D_RANDOM (full 256-bit, all 16 limbs nonzero) | match = True |

The full-size scalar avoids the SVL array-argument truncation quirk for
scalars with unassigned high limbs; the library comment requires all 16
limbs to be assigned, explicit zeros included.

### 001b: Q -> d, bounded brute force

| target d | bound | start | result | attempts | time |
|---:|---:|---:|---|---:|---:|
| 13 | 20 | 1 | FOUND 13 | 13 | 0.27s |
| 1 | 1 | 1 | FOUND 1 | 1 | 0.18s |
| 16 | 16 | 1 | FOUND 16 | 16 | 0.29s |
| 20 | 20 | 1 | FOUND 20 | 20 | 0.31s |
| 17 | 16 | 1 | NOT FOUND | 16 | 0.29s |
| 65535 | 1 | 65535 | FOUND 65535 | 1 | 0.19s |
| 65536 | 2 | 65535 | FOUND 65536 | 2 | 0.20s |
| 100 | 16 | 1 | NOT FOUND | 16 | 0.31s |
| 100 | 32 | 1 | NOT FOUND | 32 | 0.46s |
| 100 | 64 | 1 | NOT FOUND | 64 | 0.71s |
| D_RANDOM | 32 | 1 | NOT FOUND | 32 | 0.48s |

The 65536 case is the limb-carry control: starting at 65535, the first
candidate is not the target, the increment carries into limb 1, and the
second candidate is 65536. The full-size target is not found in 32 attempts,
which is the expected control: a valid 256-bit key is still outside a tiny
search window.

The 16/32/64 not-found cases show attempts scaling with the bound
(0.31s, 0.46s, 0.71s); wall-clock includes compile/host overhead, so
attempts are the cleaner scaling signal.

### Throughput (follow-up measurement)

The same Q_TO_D generator was run with the full-size D_RANDOM target outside
the bound, for B = 1, 64, 256, 1024, 2048. Times include compile/host
overhead; B=1 is the baseline. Marginal cost from B=1:
  B=64: 0.671/0.672 s -> 7.47 ms/key, 134 keys/s
  B=256: 2.471/2.640 s -> 8.90/9.57 ms/key, 112/105 keys/s
  B=1024: 9.950 s -> 9.53 ms/key, 105 keys/s
  B=2048: 20.912 s -> 10.12 ms/key, 99 keys/s
Effective rate: about 100 keys/s (about 10 ms/candidate) in this pure-SVL
Wasmtime harness. The loop is sequential; P independent lanes would multiply
throughput by P, not change the 2^256 search space.

Classical reference in the same environment: cryptography public-key
derivation at 1,302.7 keys/s (767.7 us/key), so the SVL loop is about 13x
slower here. Absolute rates are environment-dependent.

Full 2^256:
  100/s: 3.669e67 years
  1,302.7/s: 2.817e66 years
  1e6/s: 3.669e63 years
  1e9/s: 3.669e60 years
  1e12/s: 3.669e57 years
Universe age: about 1.38e10 years. The exponential dominates every rate.

Candidate lists (N/rate): 1e3 candidates are 10s at 100/s or 0.77s at
1,302.7/s; 1e6 are 2.78h or 12.8min; 1e9 are 115.7 days or 8.88 days;
1e12 are 317 years or 24.3 years. At 1e9 keys/s, 1e12 candidates take
16.7 minutes. Candidate-list brute force is a tool for small or medium
lists, not for the full key space.

### 001c: address encoding control

- d = 12345: SVL address `1Fy668EHkFwsrBQJfZsXYVgsGzKDaZhUEj` matches the
  independent Python encoder.
- The repo harness's static key gives `1MKroFF25V1sFGesPc8VZtBDLN8moDmWwQ`
  and the 10-key fixed-seed suite reports `RESULT OK`.
- Full harness runtime: about 5.7s for the static case, the 10-key suite,
  and the leading-zero search.

## Verdict: PARTIAL

- **001a d -> Q: VALIDATED.** The qminsky-style SVL substrate can run
  secp256k1 scalar multiplication for a small d and a full 256-bit d, and the
  result matches the independent oracle.
- **001b Q -> d: INVALIDATED as a practical cryptanalytic method; PARTIAL as
  a toy brute-force demonstrator.** It recovers d only inside the searched
  bound, with attempts equal to the bound. There is no nonce bias, no
  sublinear search, and no quantum speedup from q_seed. A 256-bit key is not
  found in 32 attempts; the full-space search is not a solution.
- **001c address: VALIDATED for the encoding step.** The repo's SVL address
  harness matches the oracle for the tested keys. The full d -> Q -> address
  path is therefore real as a classical pipeline, but the address block is
  separate from the qminsky loop; assembling them into one qminsky program is
  an integration gap, not a cryptographic one.

Overall: the classical matcher direction works; the hard inversion does not.
The qminsky substrate can host the EC primitive and a small brute-force loop,
but it is not a key-recovery accelerator.

### What worked

- qminsky-style SVL can import `secp256k1_lib.svl` and run 256-bit EC scalar
  multiplication, including a full-size d.
- The Q-Minsky `inc`/`ctl` loop plus the 16-limb carry increment works,
  including the 65535 -> 65536 boundary.
- The repo's SVL address harness matches the Python oracle for the static
  key, 10 random keys, and the d=12345 control.

### What didn't

- No full 256-bit inversion. The search is linear in the bound; 64 attempts
  is not a meaningful fraction of 2^256.
- No nonce-bias attack is used or needed for the brute force; the spike
  deliberately avoids that side channel.
- The qminsky `q_seed` phase primitive is not used as a search accelerator.
  It is a deterministic phase/PRNG model; it does not provide parallel EC
  states or a sublinear algorithm. A random candidate order would have the
  same worst-case complexity.
- The d -> Q probe is straight-line; only the Q -> d probe uses the Q-Minsky
  register loop. The full d -> address path is assembled from two validated
  pieces, not one qminsky program.
- The 256-bit d -> Q case uses a full 16-limb scalar to avoid the SVL
  array-argument truncation quirk. That is a tooling limitation, not a
  cryptographic one.

### Surprises

- The small-case times are dominated by compile/host overhead; 16 and 32
  attempts differ by only a few tenths of a second. Attempts, not
  wall-clock, are the honest scaling measure.
- The carry test succeeds with only two attempts, which is a good sign the
  16-limb increment is correct at the limb boundary.
- The full-size target inside a 32-bound is correctly not found, confirming
  the loop is not hard-coding the target and that the search space, not the
  EC code, is the limit.

### Recommendation for the real build

- If you have d and need the address: use the existing SVL address harness or
  a C/GPU classical implementation. The spike validates the path, not a
  performance advantage; qminsky is not faster here.
- If you have Q and need d: qminsky is not a solution. Without side
  information, the only known efficient route is Shor on a large
  fault-tolerant quantum computer; with nonce reuse/known/biased nonces, use
  the classical lattice/linear-algebra pipeline. The qminsky brute force is a
  toy, not a key-recovery method.
- A measured-and-declined spike: qminsky brute force is declined for 256-bit.
  It would be reconsidered only if the substrate provided a proven sublinear
  or quantum search, or if a side-channel/nonce leak changed the problem from
  generic ECDLP to a lattice/linear-algebra instance. More brute force will
  not promote it.

## Artifacts

- `run_spike.py` — generates and runs the SVL probes, compiles with the repo
  backend (`base_dir = examples/`), and compares against the Python oracle.
- `results.txt` — exact output of the spike runner.
- `throughput.txt` — follow-up timing run (16/256/1024/2048-attempt bounds,
  marginal cost, full-2^256 and candidate-list arithmetic).
- This README — question, approach, results, verdict.
- Generated `probe_*.svl` files are throwaway and cleaned up after the run.
- Address control: `examples/secp256k1_address_harness.py`.