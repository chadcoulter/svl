#!/usr/bin/env python3
"""Host for the SVL hashcat-lite attack core.

The SVL file owns the attack loop: it reads the target, the wordlist or mask,
expands candidates, computes MD5 (examples/md5.svl), compares and
prints the plaintext.  This host only binds the byte externs, runs main and
captures stdout.  It has no hash logic of its own.

    python3 examples/hashcat_lite_harness.py --mode 0 --hash <hex> --wordlist words.txt
    python3 examples/hashcat_lite_harness.py --mode 3 --hash <hex> --mask '?d?d?d?d'
"""

import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

import wasmtime  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SOURCE = os.path.join(HERE, "md5_lite.svl")


class MD5Lite:
    def __init__(self, mode, target_hex, wordlist=b"", mask=b"", source=SOURCE, base_dir=None):
        if base_dir is None:
            base_dir = os.path.dirname(source)
        self.mode = mode
        self.target = target_hex.encode() if isinstance(target_hex, str) else target_hex
        self.wordlist = wordlist
        self.mask = mask
        self.inputs = {0: self.target, 1: self.wordlist, 2: self.mask}
        self.out_buf = bytearray()
        self.mem = None
        self.store = None
        self.wat = compile_file_to_wasm(open(source, encoding="utf-8").read(), base_dir=base_dir)
        self.engine = wasmtime.Engine()
        self.store = wasmtime.Store(self.engine)
        self.module = wasmtime.Module(self.engine, wasmtime.wat2wasm(self.wat))
        self.i32 = wasmtime.ValType.i32()
        self.linker = wasmtime.Linker(self.engine)
        self.linker.define_func("env", "hc_mode", wasmtime.FuncType([], [self.i32]), lambda: self.mode)
        self.linker.define_func("env", "hc_len", wasmtime.FuncType([self.i32], [self.i32]), self.hc_len)
        self.linker.define_func("env", "hc_read", wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]), self.hc_read)
        self.linker.define_func("env", "out", wasmtime.FuncType([self.i32, self.i32], [self.i32]), self.out)
        self.linker.define_func("env", "print", wasmtime.FuncType([self.i32, self.i32], []), self.print_host)
        self.linker.define_func("env", "print_int", wasmtime.FuncType([self.i32], []), self.print_int_host)

    def hc_len(self, which):
        return len(self.inputs.get(which, b""))

    def hc_read(self, dst, which, length):
        data = self.inputs.get(which, b"")
        n = min(length, len(data))
        # `dst` is a zeros block (md5_lite.svl declares it `int` and indexes it
        # header-aware at dst + 4 + 4*i), so skip the 4-byte length word.
        for i in range(n):
            self.mem.write(self.store, data[i:i + 1], dst + 4 + 4 * i)
        return n

    def out(self, p, n):
        for i in range(n):
            w = int.from_bytes(self.mem.read(self.store, p + 4 * i, p + 4 * i + 4), "little", signed=True)
            self.out_buf.append(w & 0xFF)
        return 0

    def print_host(self, p, n):
        self.out_buf.extend(self.mem.read(self.store, p, p + n))

    def print_int_host(self, v):
        self.out_buf.extend(str(v).encode())

    def run(self):
        instance = self.linker.instantiate(self.store, self.module)
        self.mem = instance.exports(self.store)["memory"]
        entry = next(e.name for e in self.module.exports if e.name.endswith("_main"))
        rv = instance.exports(self.store)[entry](self.store)
        return rv, bytes(self.out_buf)


def main(argv):
    ap = argparse.ArgumentParser(description="hashcat-lite attack core in SVL")
    ap.add_argument("--mode", type=int, required=True, choices=(0, 3))
    ap.add_argument("--hash", required=True, help="64-char MD5 hex digest")
    ap.add_argument("--wordlist", help="file with one candidate per line (mode 0)")
    ap.add_argument("--mask", help="mask, e.g. '?d?d?d?d' (mode 3)")
    args = ap.parse_args(argv)
    wordlist = open(args.wordlist, "rb").read() if args.wordlist else b""
    mask = args.mask.encode() if args.mask else b""
    hc = MD5Lite(args.mode, args.hash.strip(), wordlist, mask)
    rc, out = hc.run()
    sys.stdout.write(out.decode("latin1"))
    print(f"EXIT {rc}")
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))