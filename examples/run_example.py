#!/usr/bin/env python3
"""Compile and RUN an SVL example in wasmtime.

    python3 examples/run_example.py examples/sieve.svl

Prints whatever the program wrote via `print`/`print_int`, then its return value.
This also documents the host ABI the backend expects:

    env.print(ptr: i32, len: i32)          -- write len bytes at ptr to stdout
    env.print_int(value: i32)              -- write the decimal value
    env.malloc(size: i32) -> i32           -- optional; programs use the internal allocator
    env.iterator_next(handle: i32) -> i32  -- only for `for x in <iterator>`
    env.await(value: i32) -> i32

Only the imports a program actually calls are emitted, so a host may provide just those.
The export is named `<module>_main`.
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)
sys.path.insert(0, os.path.join(REPO, ".."))          # the svl package when in-tree

import wasmtime                                        # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm     # noqa: E402


def main(argv):
    if len(argv) != 2:
        print(__doc__)
        return 2
    path = argv[1]
    src = open(path).read()

    wat = compile_file_to_wasm(src, base_dir=os.path.dirname(os.path.abspath(path)))
    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    store = wasmtime.Store(engine)
    linker = wasmtime.Linker(engine)

    i32 = wasmtime.ValType.i32()
    out = bytearray()
    memory = {}

    def read_mem(ptr, n):
        mem = memory.get("m")
        if mem is None or ptr < 0 or n < 0:
            return b""
        return bytes(mem.read(store, ptr, ptr + n))

    linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []),
                       lambda p, n: out.extend(read_mem(p, n)))
    linker.define_func("env", "print_int", wasmtime.FuncType([i32], []),
                       lambda v: out.extend(str(v).encode()))
    linker.define_func("env", "putc", wasmtime.FuncType([i32], []),
                       lambda c: out.append(c & 0xFF))
    # Scripted input: consume stdin one byte at a time; -1 at EOF (so a piped run ends
    # instead of spinning). Use examples/run_snake.py for interactive raw-mode keys.
    kb = bytearray()
    def read_key():
        if not kb:
            data = sys.stdin.buffer.read(1)
            if not data:
                return -1
            kb.extend(data)
        return kb.pop(0)
    linker.define_func("env", "read_key", wasmtime.FuncType([], [i32]), read_key)
    linker.define_func("env", "clear", wasmtime.FuncType([], []), lambda: None)
    linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]), lambda n: 1 << 20)
    linker.define_func("env", "iterator_next", wasmtime.FuncType([i32], [i32]), lambda h: 0)
    linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]), lambda x: x)
    # Host sin/cos for the SVL externs: cos_pi_u/sin_pi_u take the integer
    # numerator u_num and return f32 cos(pi*u_num/131072)/sin(...).  The Ry
    # rotation itself runs in SVL; only these transcendentals are host-side.
    f32 = wasmtime.ValType.f32()
    linker.define_func("env", "cos_pi_u", wasmtime.FuncType([i32], [f32]),
                       lambda u: math.cos(math.pi * u / 131072.0))
    linker.define_func("env", "sin_pi_u", wasmtime.FuncType([i32], [f32]),
                       lambda u: math.sin(math.pi * u / 131072.0))

    instance = linker.instantiate(store, module)
    exports = instance.exports(store)
    names = [e.name for e in module.exports]
    if "memory" in names:
        memory["m"] = exports["memory"]
    entry = next((n for n in names if n.endswith("_main")), None)
    if entry is None:
        print("no exported entry point (expected `<module>_main`)", file=sys.stderr)
        return 1

    rv = exports[entry](store)
    sys.stdout.write(out.decode("utf-8", "replace"))
    print(f"[{entry}() returned {rv}]")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
