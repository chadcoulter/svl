#!/usr/bin/env python3
"""Time the compiled SVL secp256k1 batch public-key benchmark.

The bench file derives 32 public keys from consecutive scalars and prints a
checksum over the affine X/Y limbs.  This harness recomputes the same checksum
with an independent Python EC, checks every run is identical, and reports the
median wasm-only wall time (compile excluded) and keys/s for the EC stage.
"""
import re
import statistics
import sys
import time

sys.path.insert(0, '/home/sudosudo/svl')
sys.path.insert(0, '/home/sudosudo/svl/examples')
import wasmtime
from svl.compiler_wasm import compile_file_to_wasm
import secp256k1_core_harness as core

SRC = '/home/sudosudo/svl/examples/secp256k1_bench.svl'
N = 32
FARM_RATE = 6042.9  # measured 8-worker EC stage, secp256k1 derive+address


def python_checksum(n):
    acc = 0
    for i in range(n):
        x, y = core._mul(core.D_RANDOM + i)
        ax = core.int_to_limbs(x)
        ay = core.int_to_limbs(y)
        for j in range(16):
            acc = (acc * 31 + ax[j] + ay[j]) % 65537
    return acc


def main():
    src = open(SRC).read()
    wat = compile_file_to_wasm(src, base_dir='/home/sudosudo/svl/examples')
    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    store = wasmtime.Store(engine)
    linker = wasmtime.Linker(engine)

    i32 = wasmtime.ValType.i32()
    out = bytearray()
    memory = {}

    def read_mem(ptr, n):
        mem = memory.get('m')
        if mem is None or ptr < 0 or n < 0:
            return b''
        return bytes(mem.read(store, ptr, ptr + n))

    linker.define_func('env', 'print', wasmtime.FuncType([i32, i32], []),
                       lambda p, n: out.extend(read_mem(p, n)))
    linker.define_func('env', 'print_int', wasmtime.FuncType([i32], []),
                       lambda v: out.extend(str(v).encode()))
    linker.define_func('env', 'putc', wasmtime.FuncType([i32], []),
                       lambda c: out.append(c & 0xFF))
    linker.define_func('env', 'read_key', wasmtime.FuncType([], [i32]), lambda: -1)
    linker.define_func('env', 'clear', wasmtime.FuncType([], []), lambda: None)
    linker.define_func('env', 'malloc', wasmtime.FuncType([i32], [i32]), lambda n: 1 << 20)
    linker.define_func('env', 'iterator_next', wasmtime.FuncType([i32], [i32]), lambda h: 0)
    linker.define_func('env', 'await', wasmtime.FuncType([i32], [i32]), lambda x: x)

    instance = linker.instantiate(store, module)
    exports = instance.exports(store)
    names = [e.name for e in module.exports]
    if 'memory' in names:
        memory['m'] = exports['memory']
    entry = exports[next(n for n in names if n.endswith('_main'))]

    def run():
        out.clear()
        entry(store)
        return out.decode()

    py = python_checksum(N)
    text = run()
    m = re.search(r'BENCH %d (\d+)' % N, text)
    if not m:
        print('NO BENCH LINE', repr(text))
        return 1
    svl = int(m.group(1))
    print('bench_keys', N)
    print('checksum', svl)
    print('python_checksum', py)
    if svl != py:
        print('CHECKSUM MISMATCH')
        return 1

    times = []
    for _ in range(5):
        t0 = time.perf_counter()
        text = run()
        t1 = time.perf_counter()
        times.append(t1 - t0)
        m2 = re.search(r'BENCH %d (\d+)' % N, text)
        if not m2 or int(m2.group(1)) != py:
            print('MISMATCH IN TIMED RUN')
            return 1

    med = statistics.median(times)
    rate = N / med
    print('times_s', [round(t, 4) for t in times])
    print('median_s', med)
    print('rate_keys_per_s', rate)
    print('farm_rate_keys_per_s', FARM_RATE)
    print('svl_is_slow_by', FARM_RATE / rate)
    print('RESULT OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())