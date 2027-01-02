#!/usr/bin/env python3
"""
End-to-end synthetic scanner benchmark with a real qminsky candidate stream.

Domain protocol: the qminsky SVL loop increments a register/control state,
runs one Q-seeding step per state, and emits the combined register state as
the candidate index.  The EC stage maps candidate c to key c + 2^255, derives
the secp256k1 public key, hashes it to a 160-bit address, and compares it to
a dummy target.  The target is deliberately unreachable; this measures
throughput, not key recovery.

The qminsky SVL program builds the candidate array in wasm linear memory and
returns its pointer; the harness reads the ints directly, so there is no
per-candidate print/IO path.  The no-print computation-only qminsky rate is
measured separately by bench_qminsky_harness.py.
"""
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import hashlib

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

REPO = Path('/home/sudosudo/svl')
CAND_HARNESS = REPO / 'examples' / 'bench_qminsky_buffer_harness.py'
NO_PRINT_HARNESS = REPO / 'examples' / 'bench_qminsky_harness.py'
CAND_FILE = Path('/tmp/qminsky_buffer_candidates.txt')
TARGET = b'\x00' * 20
N = 20000


def _check_chunk(chunk):
    curve = ec.SECP256K1()
    hits = 0
    for cand in chunk:
        d = cand + (1 << 255)
        priv = ec.derive_private_key(d, curve)
        pub = priv.public_key().public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        h = hashlib.new('ripemd160', hashlib.sha256(pub).digest()).digest()
        hits += (h == TARGET)
    return len(chunk), hits


def main():
    proc = subprocess.run(
        [sys.executable, str(CAND_HARNESS)],
        cwd=REPO, capture_output=True, text=True, check=True,
    )
    m = re.search(r'^buffer_run_s\s+([0-9.]+)$', proc.stdout, re.M)
    if not m:
        raise RuntimeError(f'could not parse harness:\n{proc.stdout}')
    svl_time = float(m.group(1))
    proc0 = subprocess.run(
        [sys.executable, str(NO_PRINT_HARNESS)],
        cwd=REPO, capture_output=True, text=True, check=True,
    )
    m0 = re.search(r'^median_s\s+([0-9.]+)$', proc0.stdout, re.M)
    if not m0:
        raise RuntimeError(f'could not parse no-print harness:\n{proc0.stdout}')
    compute_rate = 200_000 / float(m0.group(1))
    cands = [int(x) for x in CAND_FILE.read_text().split()]
    if len(cands) != N:
        raise RuntimeError(f'expected {N} candidates, got {len(cands)}')

    workers = min(os.cpu_count() or 1, len(cands))
    chunks = [cands[i::workers] for i in range(workers)]
    t0 = time.perf_counter()
    with ProcessPoolExecutor(max_workers=workers) as ex:
        results = list(ex.map(_check_chunk, chunks))
    t1 = time.perf_counter()
    ec_time = t1 - t0
    hits = sum(r[1] for r in results)

    q_rate = len(cands) / svl_time
    ec_rate = len(cands) / ec_time
    total = svl_time + ec_time
    print(f'candidates: {len(cands):,}')
    print(f'qminsky SVL stage (in-memory buffer): {svl_time:.6f} s '
          f'-> {q_rate:,.1f}/s')
    print(f'qminsky no-print computation (200k iterations): '
          f'{compute_rate:,.1f}/s')
    print(f'EC stage (parallel, {workers} workers): {ec_time:.3f} s '
          f'-> {ec_rate:,.1f}/s, hits={hits}')
    print(f'end-to-end sequential: {total:.3f} s -> {len(cands) / total:,.1f}/s')
    print(f'bottleneck: {"qminsky" if q_rate < ec_rate else "EC"} '
          f'({max(q_rate, ec_rate) / min(q_rate, ec_rate):,.1f}x faster stage)')
    print(f'qminsky share of wall time: {100 * svl_time / total:.2f}%')


if __name__ == '__main__':
    main()
