#!/usr/bin/env python3
"""Minimal wasmtime host for the nmap SVL core (byte-exact output).

Serves the nmap text as a word-string at INPUT_ADDR: word0 = char count, then
one 4-byte little-endian char per word (data at ptr+4).  Exposes input() as a
string, in_ptr()/in_len(), and fill_words(buf,cap) for probing.  print/print_int
are builtins mapped to byte printers; print_w/out are externs (word/byte
printers).  Output is accumulated as RAW BYTES and written to stdout.buffer so
the result is byte-exact for diffing against the Python reference.
"""
import os
import sys

sys.path.insert(0, "/home/sudosudo/svl")
import wasmtime
from svl.compiler_wasm import compile_file_to_wasm

INPUT_ADDR = 0x100000


def load_input(text):
    data = bytearray()
    data += len(text).to_bytes(4, "little", signed=True)
    for ch in text:
        data += ord(ch).to_bytes(4, "little", signed=True)
    return data


class Host:
    def __init__(self, svl_path, text, wasm_path=None):
        if wasm_path:
            # Precompiled artifact: skip SVL compilation entirely.
            self.src = None
            self.wat = None
            self.engine = wasmtime.Engine()
            with open(wasm_path, "rb") as _f:
                _wasm = _f.read()
            self.module = wasmtime.Module(self.engine, _wasm)
        else:
            self.src = open(svl_path).read()
            self.wat = compile_file_to_wasm(self.src, base_dir=os.path.dirname(os.path.abspath(svl_path)))
            self.engine = wasmtime.Engine()
            self.module = wasmtime.Module(self.engine, wasmtime.wat2wasm(self.wat))
        self.store = wasmtime.Store(self.engine)
        self.linker = wasmtime.Linker(self.engine)
        self.i32 = wasmtime.ValType.i32()
        self.text = text
        self.out_bytes = bytearray()

    def rd(self, p, n):
        return self.mem.read(self.store, p, p + n)

    def wr(self, p, data):
        self.mem.write(self.store, data, p)

    def _print(self, p, n):
        self.out_bytes += self.rd(p, n)

    def _print_int(self, v):
        self.out_bytes += str(v).encode()

    def _out(self, p, n):
        self.out_bytes += self.rd(p, n)
        return 0

    def _print_w(self, p, n):
        for i in range(n):
            w = int.from_bytes(self.rd(p + 4 * i, p + 4 * i + 4), "little", signed=True)
            self.out_bytes.append(w & 0xFF)
        return 0

    def _eq_lit(self, p, n, lit):
        ln = int.from_bytes(self.rd(lit, 4), "little", signed=True)
        if ln != n:
            return 0
        for i in range(n):
            w = int.from_bytes(self.rd(lit + 4 + 4 * (i // 4), lit + 8 + 4 * (i // 4)), "little", signed=True)
            ch = (w >> (8 * (i % 4))) & 0xFF
            pw = int.from_bytes(self.rd(p + 4 * i, p + 4 * i + 4), "little", signed=True)
            if (pw & 0xFF) != ch:
                return 0
        return 1

    def _append_lit(self, dst, dlen, lit, cap):
        n = int.from_bytes(self.rd(lit, 4), "little", signed=True)
        if n < 0 or dlen < 0 or dlen + n > cap:
            return -1
        raw = self.rd(lit + 4, 4 * n)
        data = bytearray()
        for b in raw:
            data += int(b).to_bytes(4, "little", signed=True)
        self.wr(dst + 4 * dlen, data)
        return dlen + n

    def _input(self):
        return INPUT_ADDR

    def _in_ptr(self):
        return INPUT_ADDR

    def _in_len(self):
        return len(self.text)

    def _fill_words(self, buf, cap):
        data = load_input(self.text)
        if 4 + len(self.text) > cap:
            return -1
        self.wr(buf, data)
        return len(self.text)

    # --- string primitives: needles arrive as SVL string literals (word-string:
    # word0 = char count, data as 4-byte chars at +4).  The host has the input.
    def _read_str(self, handle):
        # string literals: word0 = length (4 bytes), then N PACKED bytes at +4
        ln = int.from_bytes(self.rd(handle, 4), "little", signed=True)
        return self.rd(handle + 4, ln).decode("latin-1")

    def _starts_with(self, soff, slen, needle):
        n = self._read_str(needle)
        line = self.text[soff:soff + slen]
        return 1 if line.startswith(n) else 0

    def _contains_ci(self, doff, dlen, ooff, olen, needle):
        n = self._read_str(needle).lower()
        seg = self.text[doff:doff + dlen]
        if dlen > 0 and olen > 0:
            seg += " " + self.text[ooff:ooff + olen]
        elif olen > 0 and dlen == 0:
            seg = self.text[ooff:ooff + olen]
        return 1 if n in seg.lower() else 0

    def _equals_ci(self, soff, slen, needle):
        n = self._read_str(needle).lower()
        return 1 if self.text[soff:soff + slen].lower() == n else 0

    def _contains(self, soff, slen, needle):
        n = self._read_str(needle)
        return 1 if n in self.text[soff:soff + slen] else 0

    def _json_str(self, soff, slen):
        # JSON-escape the input slice [soff, soff+slen) and emit it quoted.
        import json as _json
        self.out_bytes += _json.dumps(self.text[int(soff):int(soff) + int(slen)], ensure_ascii=False).encode("utf-8")
        return 0

    def _print_sub(self, soff, slen):
        # soff/slen are char offsets into the input text (self.text)
        self.out_bytes += self.text[int(soff):int(soff) + int(slen)].encode("latin-1")
        return 0

    def _probe_str(self, handle):
        ln = int.from_bytes(self.rd(handle, 4), "little", signed=True)
        print(f"[probe_str] word0={ln}")
        print(f"[probe_str] packed@+4 (32B): {self.rd(handle + 4, 32)!r}")
        for off in (0, 4, 8, 12, 16):
            w = int.from_bytes(self.rd(handle + 4 + off, 4), "little", signed=True)
            print(f"[probe_str] word@{off}={w} hex={w:08x}")
        return 0

    def build(self):
        self.linker.define_func("env", "print", wasmtime.FuncType([self.i32, self.i32], []), self._print)
        self.linker.define_func("env", "print_int", wasmtime.FuncType([self.i32], []), self._print_int)
        self.linker.define_func("env", "print_w", wasmtime.FuncType([self.i32, self.i32], [self.i32]), self._print_w)
        self.linker.define_func("env", "out", wasmtime.FuncType([self.i32, self.i32], [self.i32]), self._out)
        self.linker.define_func("env", "eq_lit", wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]), self._eq_lit)
        self.linker.define_func("env", "append_lit", wasmtime.FuncType([self.i32, self.i32, self.i32, self.i32], [self.i32]), self._append_lit)
        self.linker.define_func("env", "input", wasmtime.FuncType([], [self.i32]), self._input)
        self.linker.define_func("env", "in_ptr", wasmtime.FuncType([], [self.i32]), self._in_ptr)
        self.linker.define_func("env", "in_len", wasmtime.FuncType([], [self.i32]), self._in_len)
        self.linker.define_func("env", "fill_words", wasmtime.FuncType([self.i32, self.i32], [self.i32]), self._fill_words)
        self.linker.define_func("env", "starts_with", wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]), self._starts_with)
        self.linker.define_func("env", "contains_ci", wasmtime.FuncType([self.i32, self.i32, self.i32, self.i32, self.i32], [self.i32]), self._contains_ci)
        self.linker.define_func("env", "equals_ci", wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]), self._equals_ci)
        self.linker.define_func("env", "contains", wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]), self._contains)
        self.linker.define_func("env", "probe_str", wasmtime.FuncType([self.i32], [self.i32]), self._probe_str)
        self.linker.define_func("env", "print_sub", wasmtime.FuncType([self.i32, self.i32], [self.i32]), self._print_sub)
        self.linker.define_func("env", "json_str", wasmtime.FuncType([self.i32, self.i32], [self.i32]), self._json_str)
        self.instance = self.linker.instantiate(self.store, self.module)
        exports = self.instance.exports(self.store)
        self.mem = exports["memory"]
        need = INPUT_ADDR + len(self.text) * 4 + 16
        pages = (need + 65535) // 65536
        cur = self.mem.size(self.store)
        if pages > cur:
            self.mem.grow(self.store, pages - cur)
        self.wr(INPUT_ADDR, load_input(self.text))
        self.entry = next(e.name for e in self.module.exports if e.name.endswith("_main"))

    def run(self):
        rv = self.instance.exports(self.store)[self.entry](self.store)
        return rv


if __name__ == "__main__":
    svl = sys.argv[1]
    text = sys.stdin.read()
    h = Host(svl, text)
    h.build()
    try:
        rv = h.run()
        sys.stdout.buffer.write(h.out_bytes)
    except Exception as e:
        sys.stdout.buffer.write(h.out_bytes)
        sys.stderr.write(f"\n[TRAP/ERR: {e}]\n")