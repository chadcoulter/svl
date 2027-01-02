#!/usr/bin/env python3
"""Host harness for the SVL agent harness: binds the model, search and output
externs, runs main, and returns the exit code plus a small trace."""
import os, sys
sys.path.insert(0, "/home/sudosudo/svl")
import wasmtime
from svl.compiler_wasm import compile_file_to_wasm


def rd(mem, store, p, n):
    return [int.from_bytes(mem.read(store, p + 4 * i, p + 4 * i + 4), "little", signed=True)
            for i in range(n)]


def wr(mem, store, p, vals):
    data = bytearray()
    for v in vals:
        data += int(v).to_bytes(4, "little", signed=True)
    mem.write(store, data, p)


class Agent:
    def __init__(self, svl_path, responses, corpus=None, verbose=False):
        self.responses = list(responses)
        self.corpus = {k.lower(): v for k, v in (corpus or {}).items()}
        self.verbose = verbose
        self.calls = []
        self.queries = []
        self.src = open(svl_path).read()
        self.wat = compile_file_to_wasm(self.src)
        self.engine = wasmtime.Engine()
        self.module = wasmtime.Module(self.engine, wasmtime.wat2wasm(self.wat))
        self.store = wasmtime.Store(self.engine)
        self.linker = wasmtime.Linker(self.engine)
        self.i32 = wasmtime.ValType.i32()
        self.mem = None
        self.linker.define_func("env", "append_lit", wasmtime.FuncType([self.i32] * 4, [self.i32]), self.append_lit)
        self.linker.define_func("env", "llm", wasmtime.FuncType([self.i32] * 4, [self.i32]), self.llm)
        self.linker.define_func("env", "fnd_search", wasmtime.FuncType([self.i32] * 4, [self.i32]), self.search)
        self.linker.define_func("env", "out", wasmtime.FuncType([self.i32, self.i32], [self.i32]), self.out)
        self.linker.define_func("env", "key_eq", wasmtime.FuncType([self.i32, self.i32, self.i32], [self.i32]), self.key_eq)
        self.linker.define_func("env", "print", wasmtime.FuncType([self.i32, self.i32], []), self.print_host)
        self.linker.define_func("env", "print_int", wasmtime.FuncType([self.i32], []), self.print_int_host)

    def print_host(self, p, n):
        sys.stdout.write(self.mem.read(self.store, p, p + n).decode("ascii", "replace"))

    def print_int_host(self, v):
        sys.stdout.write(str(v))

    def append_lit(self, dst, dlen, lit, cap):
        n = int.from_bytes(self.mem.read(self.store, lit, lit + 4), "little", signed=True)
        # SVL string literals are [length][4 chars per word, little-endian bytes].
        nw = (n + 3) // 4
        chars = []
        for i in range(nw):
            w = int.from_bytes(self.mem.read(self.store, lit + 4 + 4 * i, lit + 8 + 4 * i), "little", signed=True)
            for _ in range(4):
                if len(chars) < n:
                    chars.append(w & 0xFF)
                w >>= 8
        if dlen + n > cap:
            return -1
        wr(self.mem, self.store, dst + 4 * dlen, chars)
        return dlen + n

    def llm(self, prompt, plen, resp, rcap):
        words = rd(self.mem, self.store, prompt, plen)
        text = "".join(chr(w & 0x7F) for w in words)
        if not self.responses:
            raise RuntimeError("model out of scripted responses")
        resp_text = self.responses.pop(0)
        self.calls.append((text, resp_text))
        data = [ord(c) for c in resp_text]
        if len(data) > rcap:
            return -1
        wr(self.mem, self.store, resp, data)
        return len(data)

    def search(self, q, qlen, out, ocap):
        words = rd(self.mem, self.store, q, qlen)
        query = "".join(chr(w & 0x7F) for w in words).lower()
        self.queries.append(query)
        if query not in self.corpus:
            result = f"ERR no result for {query}"
        else:
            result = self.corpus[query]
        data = [ord(c) for c in result]
        if len(data) > ocap:
            return -1
        wr(self.mem, self.store, out, data)
        return len(data)

    def out(self, p, n):
        words = rd(self.mem, self.store, p, n)
        sys.stdout.write("".join(chr(w & 0x7F) for w in words))
        sys.stdout.flush()
        return 0

    def _unpack_lit(self, lit):
        n = int.from_bytes(self.mem.read(self.store, lit, lit + 4), "little", signed=True)
        nw = (n + 3) // 4
        chars = []
        for i in range(nw):
            w = int.from_bytes(self.mem.read(self.store, lit + 4 + 4 * i, lit + 8 + 4 * i), "little", signed=True)
            for _ in range(4):
                if len(chars) < n:
                    chars.append(w & 0xFF)
                w >>= 8
        return chars

    def key_eq(self, a, al, lit):
        chars = self._unpack_lit(lit)
        if al != len(chars):
            return 0
        for i in range(al):
            if rd(self.mem, self.store, a + 4 * i, 1)[0] != chars[i]:
                return 0
        return 1

    def run(self):
        instance = self.linker.instantiate(self.store, self.module)
        self.mem = instance.exports(self.store)["memory"]
        entry = [e.name for e in self.module.exports if e.name.endswith("_main")][0]
        rv = instance.exports(self.store)[entry](self.store)
        return rv


if __name__ == "__main__":
    svl = sys.argv[1]
    responses = sys.argv[2].split("|||")
    corpus = {"weather": "OK sunny, 21C"}
    ag = Agent(svl, responses, corpus)
    rc = ag.run()
    print(f"EXIT {rc}")
    print(f"CALLS {len(ag.calls)}")
    for i, (prompt, resp) in enumerate(ag.calls, 1):
        print(f"--- call {i} ---")
        print(prompt)
        print(f"!! {resp}")