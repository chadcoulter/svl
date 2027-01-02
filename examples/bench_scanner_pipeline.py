#!/usr/bin/env python3
"""
Two-stage throughput model for a qminsky-driven key scanner.

Stage 1 (qminsky): the measured SVL loop in bench_qminsky_loop.svl.  One
iteration = one q_seed candidate-search step.  The loop does not emit the
same candidate keys as the EC stage; it measures the generator/search cost.

Stage 2 (EC): real secp256k1 private-key -> public-key -> 160-bit address
derivation using cryptography/OpenSSL, plus a compare against a dummy target.

This is a throughput/bottleneck experiment, not a functional key-recovery
scanner.  The end-to-end number is the sequential sum of the measured stage
times (N/q_rate + N/ec_rate); a perfectly pipelined design would approach
min(q_rate, ec_rate).  It uses a synthetic key range and a dummy target only.
"""
import re
import subprocess
import sys
import time
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
import hashlib
import random

REPO = Path('/home/sudosudo/svl')
HARNESS = REPO / 'examples' / 'bench_qminsky_harness.py'
Q_CANDIDATES = 200_000
N_EC = 2000


def bench_qminsky():
    proc = subprocess.run(
        [sys.executable, str(HARNESS)],
        cwd=REPO, capture_output=True, text=True, check=True,
    )
    m = re.search(r'^median_s\s+([0-9.]+)$', proc.stdout, re.M)
    if not m:
        raise RuntimeError(f'could not parse harness output:\n{proc.stdout}')
    return Q_CANDIDATES / float(m.group(1)), float(m.group(1))


def bench_ec(n):
    curve = ec.SECP256K1()
    rng = random.Random(12345)
    keys = [rng.randrange(1, 2**256 - 1) for _ in range(n)]
    target = b'\x00' * 20

    def one(d):
        priv = ec.derive_private_key(d, curve)
        pub = priv.public_key().public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        h = hashlib.new('ripemd160', hashlib.sha256(pub).digest()).digest()
        return h == target

    one(keys[0])  # warm up
    t0 = time.perf_counter()
    hits = sum(one(d) for d in keys)
    t1 = time.perf_counter()
    return n / (t1 - t0), t1 - t0, hits


def main():
    q_rate, q_time = bench_qminsky()
    ec_rate, ec_time, hits = bench_ec(N_EC)

    print(f'qminsky stage: {Q_CANDIDATES:,} q_seed iterations in {q_time:.6f} s '
          f'-> {q_rate:,.0f} candidates/s')
    print(f'EC stage: {N_EC:,} secp256k1 derive+address in {ec_time:.3f} s '
          f'-> {ec_rate:,.1f}/s single-core (hits={hits})')

    n = max(Q_CANDIDATES, N_EC)
    t_q = n / q_rate
    t_ec = n / ec_rate
    t_seq = t_q + t_ec
    print(f'\nSequential pipeline for {n:,} candidates:')
    print(f'  qminsky: {t_q:.6f} s   EC: {t_ec:.6f} s   total: {t_seq:.6f} s')
    print(f'  end-to-end: {n / t_seq:,.1f}/s')
    print(f'  bottleneck: {"qminsky" if q_rate < ec_rate else "EC"} '
          f'({max(q_rate, ec_rate) / min(q_rate, ec_rate):,.1f}x slower stage)')

    print('\nSensitivity to EC oracle rate (qminsky fixed):')
    print('  EC rate        end-to-end      bottleneck')
    for ec_r in [1e3, 1e4, 1e5, 1e6, 7.74e6, 1e7, 1e8]:
        t = n / q_rate + n / ec_r
        rate = n / t
        label = 'qminsky' if q_rate < ec_r else 'EC'
        print(f'  {ec_r:>10,.0f}/s   {rate:>14,.1f}/s   {label}')

    print(f'\nCrossover: EC must exceed {q_rate:,.0f}/s for the qminsky to be the bottleneck.')
    print(f'At {ec_rate:,.1f}/s single-core, perfect parallel scaling would need '
          f'~{q_rate / ec_rate:,.0f}x the EC throughput (not a real core count).')


if __name__ == '__main__':
    main()
