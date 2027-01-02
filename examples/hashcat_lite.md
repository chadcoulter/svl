# hashcat-lite: the attack core for SHA-256, in SVL

This is a small, working port of hashcat's **attack core** — not the whole
tool. It implements two of hashcat's attack modes for SHA-256:

* mode 0, wordlist: hash every line of a wordlist and compare to the target;
* mode 3, mask: expand a mask over `?l ?u ?d ?s ?a` and literals, hash every
  candidate, compare.

The hash is the repository's `examples/sha256.svl` (already verified against
`hashlib.sha256` in `examples/sha256_harness.py`).  The SVL file owns the loop,
candidate generation, target parsing, comparison and the found/not-found
result.  The Python host only binds bytes, runs `main`, and prints.

## Files

| File | Purpose |
|---|---|
| `examples/hashcat_lite.svl` | The attack core: wordlist/mask expansion, SHA-256 call, comparison, exit policy. |
| `examples/hashcat_lite_harness.py` | Thin host: binds `hc_mode`, `hc_len`, `hc_read`, `out`, runs the module, captures stdout. |
| `tests/test_hashcat_lite.py` | 28 test cases: both modes, charset representatives, limits, wrong targets, two negative controls, a 1M-candidate memory regression, and the line-cap rejection. |
| `examples/sha256.svl` | Existing SHA-256 (FIPS 180-4), imported by the core. |
| `examples/sha256_harness.py` | Existing differential test: 10 message vectors vs `hashlib`, plus a tampered-digest negative control. |

## What is deliberately not here

Full hashcat is a large C/OpenCL/CUDA system with dozens of hash modes, a rule
engine, GPU kernels, keyspace ordering, potfiles, restore sessions, benchmarking
and more.  This is the attack core for one hash and two attack styles.  Not
included:

* GPU/OpenCL/CUDA/Metal backends; this is CPU-only Wasm.
* The rule engine (best64, dive, etc.), hybrid/combinator/concat attacks,
  brace/increment masks, custom charsets (`-1`/`?1`), escaped literals.
* Any hash mode other than SHA-256 (mode 1400).
* Hash-file/potfile/restore/session/benchmark/workload features.
* Streaming very large wordlists: the wordlist is read fully into memory.

## Protocol and limits

The host passes three inputs by index:

| index | contents |
|---|---|
| 0 | target digest, 64 ASCII hex characters |
| 1 | wordlist bytes, newline-separated (mode 0) |
| 2 | mask bytes (mode 3) |

Externs:

```
hc_mode()                    0 = wordlist, 3 = mask
hc_len(which)                length of input `which`
hc_read(dst, which, len)     copy min(len, available) bytes into SVL memory at dst
out(p, n)                    write n words at p to stdout (the candidate)
```

SVL arrays passed to externs carry a 4-byte length header.  `hc_read` writes at
`dst + 4` and `out` reads from `p + 4`; `print` handles string literals as raw
bytes (the same ABI the repo's `agent_host.py` uses).  This is the one
non-obvious detail for anyone extending the host.

Limits: 64 KiB wordlist, 1024-byte maximum line, 64-character mask, 100,000,000
candidate keyspace, 32-bit word arithmetic (SHA-256 is the repo's 32-bit
implementation).  A line over 1024 bytes is an explicit error (exit 2), not a
silent skip; oversized wordlists/masks exit 2.

Exit codes: 0 found, 1 exhausted, 2 invalid input/limit.  Output is
`FOUND <candidate>` on success and `NOT FOUND` on exhaustion.

## Run

From the repo root:

```bash
python3 examples/hashcat_lite_harness.py --mode 0 --hash <64-hex> --wordlist words.txt
python3 examples/hashcat_lite_harness.py --mode 3 --hash <64-hex> --mask '?d?d?d?d'
python3 -m pytest -q tests/test_hashcat_lite.py
```

The CLI prints the SVL output followed by `EXIT <n>`.

Example (a three-word wordlist, target `beta`):

```
$ python3 examples/hashcat_lite_harness.py --mode 0 --hash <sha256("beta")> --wordlist words.txt
FOUND beta
EXIT 0
```

Example (four-digit PIN, target `1337`):

```
FOUND 1337
EXIT 0
```

## Verification

Last recorded run: **28 passed** (`python3 -m pytest -q tests/test_hashcat_lite.py`),
plus the existing SHA-256 harness inside the suite.

Coverage:

* wordlist happy path with decoys before/after; CRLF and blank lines; 5000-line
  wordlist with the target last; not-found; whole-line (not substring) hashing.
* mask: 4-digit PIN, mixed-case carry (`zZ` is the last candidate of `?l?u`),
  literals, and one representative per charset edge (`0`, `9`, `!`, space,
  `~`, `z`, `Z`, `a`, `A`); exhausted keyspace; bad mask; oversized mask.
* invalid target length, non-hex target, oversized wordlist, oversized line
  (rejected with exit 2, not skipped).
* negative controls: changing `?d` from 10 to 9 makes `49` unfindable; changing
  the newline split from 10 to 11 makes a valid line unfindable.  Both are
  written as tests that fail if the mutation is not detected.
* a 1,000,000-candidate mask run stays flat in memory; the pre-fix port
  allocated a fresh SHA-256 `w`/`block`/`k` and digest per candidate and
  peaked near 1 GB, the fixed port reuses the free-list blocks and peaks
  ~85 MB.
* the SHA-256 primitive is verified separately by `sha256_harness.py` (10
  vectors vs `hashlib`, plus a tampered-digest negative control).

Measured on this machine, 100,000 numeric candidates with a target not in the
keyspace, attack-only after compiling the SVL once (SVL median of three,
baselines best of five), then repeated at 1,000,000 candidates:

| implementation | time | candidates/s |
|---|---|---|
| SVL hashcat-lite (mask odometer + SHA-256), fixed | 0.353 s; 1M: 3.518 s | ~283k; ~284k |
| Python `hashlib` loop | 0.036 s | ~2.77M |
| C/OpenSSL one-shot loop | 0.065 s | ~1.53M |

The fixed SVL is about 5.4x slower than the C/OpenSSL loop and 9.8x slower than
the Python `hashlib` loop.  The C row is a naive one-shot baseline; Python
`hashlib` is the higher conventional number for 5-byte inputs.  A one-shot CLI
also pays the SVL compile: the 100k CLI run takes ~0.95 s here (including the
~0.58 s compile), the 1M run ~4.2 s, while the attack-only times are ~0.35 s
and ~3.52 s; the compile dominates short runs.  No hashcat/OpenCL/GPU device
was available in this environment, so hashcat itself was not measured; a GPU
hashcat would be orders of magnitude faster.  The SVL uses the repo's SHA-256,
pure Wasm, with per-call allocations that now return to a free list; it still
does not use SIMD/Sha-NI or hand-reused buffers, so this is a verified-logic
baseline, not a throughput target.  The 4-digit worst case was `9999` in ~0.6 s
end-to-end when the compile was warm; the 5000-line wordlist with the target
last was ~0.74 s.

The first version of this port leaked: `check` allocated a fresh 32-byte
digest, and `sha256` allocated `w`, `block` and the `k` constant on every
call, with no `free`.  The bump-only Wasm allocator turned that into ~900 KB
per candidate: 100k peaked at 175 MB and 1M at 991 MB.  The fix frees
`w`/`block`/`k` in `sha256` and `d` in `check`; the 1M run now peaks at
84.8 MB, the same as 100k, and takes 3.518 s attack-only (the 1M CLI is
4.19 s including the compile).  The unfixed 1M CLI was 5.29 s, whose
attack-only was ~4.71 s: the fix is ~21% on the CLI and ~25% attack-only,
and a ~906 MB memory saving at 1M.

A same-shape stub that writes 32 zero bytes instead of hashing runs the
100k attack loop in 0.011 s; the real SHA-256 adds the other ~0.342 s, so
the hash primitive is ~97% of the attack time.  The host boundary and the
odometer are ~3%, not the bottleneck; the original "the Python host is
slow" hypothesis was wrong.  The remaining gap to C/Python is the SHA-256
implementation, not the attack loop.

## Design notes

* The attack loop is deterministic and exhaustive; mask order is a positional
  odometer (leftmost position slowest), not hashcat's optimized keyspace order.
  The found result is the same; the iteration order differs.
* The wordlist is hashed line-by-line.  Empty lines and CRLF are handled; a
  line is the byte range up to `\n`, with a trailing `\r` stripped.
* The mask parser treats `?` followed by `l/u/d/s/a` as a class and every other
  character as a literal.  Literals contribute one candidate and are skipped by
  the keyspace multiplication.
* The target is parsed from hex into 32 bytes; the computed digest is compared
  byte-by-byte.  The SHA-256 implementation is the repo's, not re-derived here.
* The SHA-256 helper frees `w`/`block`/`k`; the caller frees the 32-byte
  digest.  The free list reclaims same-size blocks; a missing free leaks
  linearly (the pre-fix port peaked ~1 GB at 1M candidates) even though the
  output stayed correct.
* The host has no hash logic: it copies input bytes into SVL memory, runs
  `main`, and prints the candidate.  If the SVL is wrong, the tests fail; if
  the host is wrong, the negative controls and the SHA-256 harness catch it.