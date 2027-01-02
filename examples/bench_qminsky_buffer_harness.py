#!/usr/bin/env python3
"""Run the in-memory qminsky candidate buffer and read the ints from wasm linear memory."""
import struct
import sys
import time
from pathlib import Path

sys.path.insert(0, '/home/sudosudo/svl')
import wasmtime
from svl.compiler_wasm import compile_file_to_wasm

SVLS = Path('/home/sudosudo/svl/examples/bench_qminsky_buffer.svl')
OUT = Path('/tmp/qminsky_buffer_candidates.txt')
N = 20000

src = SVLS.read_text()
wat = compile_file_to_wasm(src)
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

t0 = time.perf_counter()
ptr = entry(store)
t1 = time.perf_counter()
mem = exports['memory']
raw = mem.read(store, ptr, ptr + N * 4)
cands = list(struct.unpack(f'<{N}i', raw))
OUT.write_text('\n'.join(map(str, cands)))
print(f'buffer_run_s {t1 - t0:.6f}')
print(f'first {cands[:5]}')
print(f'last {cands[-5:]}')
print(f'unique {len(set(cands))}')
