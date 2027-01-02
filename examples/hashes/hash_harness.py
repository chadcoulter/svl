#!/usr/bin/env python3
"""Differential test for examples/hashes/hashes.svl against hashlib."""

from __future__ import annotations

import hashlib
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, REPO)

import wasmtime  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SOURCE = os.path.join(HERE, "hashes.svl")
ALGOS = {"sha1": hashlib.sha1, "sha256": hashlib.sha256, "md5": hashlib.md5}


class Kernel:
    def __init__(self, source: str = SOURCE) -> None:
        self.engine = wasmtime.Engine()
        wat = compile_file_to_wasm(open(source).read(), base_dir=os.path.dirname(source),
                                   export_all=True)
        self.module = wasmtime.Module(self.engine, wasmtime.wat2wasm(wat))
        self.payload = b""
        self.out = bytearray()

    def hex(self, algo: str, data: bytes) -> str:
        self.payload = data
        self.out = bytearray()
        store = wasmtime.Store(self.engine)
        linker = wasmtime.Linker(self.engine)
        i32 = wasmtime.ValType.i32()
        linker.define_func("env", "req_byte", wasmtime.FuncType([i32], [i32]),
                           lambda i: self.payload[i] if 0 <= i < len(self.payload) else 0)
        linker.define_func("env", "req_len", wasmtime.FuncType([], [i32]), lambda: len(self.payload))
        linker.define_func("env", "emit_byte", wasmtime.FuncType([i32], [i32]),
                           lambda b: (self.out.append(b & 0xFF), b & 0xFF)[1])
        linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []), lambda p, n: None)
        linker.define_func("env", "print_int", wasmtime.FuncType([i32], []), lambda v: None)
        inst = linker.instantiate(store, self.module)
        rc = inst.exports(store)[f"hashes_{algo}_main"](store)
        if rc != 0:
            raise RuntimeError(f"{algo} returned {rc}")
        data = bytes(self.out)
        if not data or data[0] != 2:
            raise RuntimeError(f"{algo}: bad reply {data[:8]!r}")
        n = int.from_bytes(data[1:5], "big")
        return data[5:5 + n].decode()


def main() -> int:
    k = Kernel()
    rng = random.Random(20261212)
    corpus = [b"", b"a", b"abc", b"hello\n", b"\x00" * 55, b"\x00" * 56, b"\x00" * 63,
              b"\x00" * 64, b"\x00" * 65, bytes(range(256)), bytes(range(256)) * 16]
    corpus.append(bytes(rng.randrange(256) for _ in range(5000)))
    failures = 0
    checks = 0

    def check(name, ok, detail=""):
        nonlocal failures, checks
        checks += 1
        if not ok:
            failures += 1
            print(f"  FAIL {name}  {detail}")

    for algo, ref in ALGOS.items():
        for data in corpus:
            got = k.hex(algo, data)
            want = ref(data).hexdigest()
            check(f"{algo} len={len(data)}", got == want, f"{got} != {want}")
        a = k.hex(algo, b"determinism")
        b = k.hex(algo, b"determinism")
        check(f"{algo} deterministic", a == b)

    # negative control: a mutated constant must change the SHA-256 digest
    src = open(SOURCE).read()
    tmp = os.path.join(HERE, "_mutated_hashes.svl")
    open(tmp, "w").write(src.replace("1116352408", "1116352409", 1))
    try:
        mutated = Kernel(tmp)
        got = mutated.hex("sha256", b"abc")
    finally:
        os.remove(tmp)
    check("mutated SHA-256 constant detected", got != hashlib.sha256(b"abc").hexdigest(), got)

    print(f"{checks - failures}/{checks} checks passed")
    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
