import sys, wasmtime
def build(svl_path):
    engine = wasmtime.Engine()
    wat = svl.compile_source(open(svl_path).read())
    return wasmtime.Module(engine, wasmtime.wat2wasm(wat)), engine, wasmtime.Store(engine)

def run(svl_path, stdin_text=b""):
    mod, engine, store = build(svl_path)
    mem = store.memory(wasmtime.MemoryIndex(0))
    # build input word-string: word0=len, data as 4-byte words at +4
    data = stdin_text + b"\n"
    ln = len(data)
    base = 1024
    mem.write(store, ln.to_bytes(4, "little"), base)
    words = [int.from_bytes(data[i:i+4].ljust(4, b"\0"), "little") for i in range(0, ln, 4)]
    blob = b"".join(w.to_bytes(4, "little") for w in words)
    mem.write(store, blob, base + 4)
    in_ptr = base + 4
    def r(p, n=4):
        return mem.read(store, p, n)
    def probe(_ptr):
        p = int(_ptr)
        lnv = int.from_bytes(r(p, 4), "little", signed=True)
        print(f"probe: word0(ln)={lnv}")
        print(f"probe: bytes@+4..{p+4+32}: {r(p+4, 32)!r}")
        for off in (0, 4, 8, 12):
            w = int.from_bytes(r(p+4+off, 4), "little", signed=True)
            print(f"probe: word@{off}={w} hex={w:08x}")
        return 0
    # stub externs used by compiler: input/in_ptr/in_len/print_w/print_int/print/starts_with/...
    def input(): return in_ptr
    def in_ptr2(): return in_ptr
    def in_len(): return ln
    def print_w(p, n):
        d = mem.read(store, int(p), 4*int(n))
        out = bytearray()
        for i in range(int(n)):
            w = int.from_bytes(d[4*i:4*i+4], "little", signed=True)
            out.append((w >> 0) & 0xFF)
        sys.stdout.buffer.write(bytes(out)); sys.stdout.buffer.flush(); return 0
    def print_int(p): print(int.from_bytes(r(int(p),4),"little",signed=True)); return 0
    def print(_p): sys.stdout.write(str(int.from_bytes(r(int(_p),4),"little",signed=True))); return 0
    def starts_with(a,b,c): return 0
    # bind all externs that may appear: map by name — simpler: bind via globals by re-running compile with a hook
    # We'll instead bind using the module's exports/imports dynamically:
    return mod, engine, store, mem, probe

if __name__ == "__main__":
    # generic: bind by inspecting imports
    import wasmtime
    mod, engine, store = build(sys.argv[1])
    mem = store.memory(wasmtime.MemoryIndex(0))
    data = sys.stdin.buffer.read()
    ln = len(data)
    base = 1024
    mem.write(store, ln.to_bytes(4, "little"), base)
    words = [int.from_bytes(data[i:i+4].ljust(4, b"\0"), "little") for i in range(0, ln, 4)]
    mem.write(store, b"".join(w.to_bytes(4,"little") for w in words), base+4)
    in_ptr = base + 4
    def r(p, n=4): return mem.read(store, p, n)
    def input(): return in_ptr
    def in_ptr2(): return in_ptr
    def in_len(): return ln
    def print_w(p, n):
        d = mem.read(store, int(p), 4*int(n)); out = bytearray()
        for i in range(int(n)):
            w = int.from_bytes(d[4*i:4*i+4], "little", signed=True); out.append((w>>0)&0xFF)
        sys.stdout.buffer.write(bytes(out)); sys.stdout.buffer.flush(); return 0
    def print_int(p): print(int.from_bytes(r(int(p),4),"little",signed=True)); return 0
    def print(_p): sys.stdout.write(str(int.from_bytes(r(int(_p),4),"little",signed=True))); return 0
    def starts_with(a,b,c): return 0
    def probe(p):
        p=int(p); lnv=int.from_bytes(r(p,4),"little",signed=True)
        print(f"probe word0(ln)={lnv}")
        print(f"probe raw@+4: {r(p+4, 40)!r}")
        for off in (0,4,8,12):
            w=int.from_bytes(r(p+4+off,4),"little",signed=True); print(f"probe word@{off}={w} hex={w:08x}")
        return 0
    # Bind imports: find the host functions the SVL imports and wire them
    imports = {}
    # Build a linker with the known host funcs; the compiler imports env.input, env.in_ptr, etc.
    # We register a generic set and let wasmtime error reveal missing ones, but instead
    # we register by common names used by the compiler's extern "c" imports.
    # Simpler: use the same import set nmap_host uses by reading the SVL module's import names.
    from wasmtime import ImportModule, ImportKind, FuncType
    # Register all host funcs by their import names (they must match compiler import names)
    linker = wasmtime.Linker(engine)
    def reg(name, fn, ft):
        linker.define(wasmtime.Store(engine) if False else "env", name, wasmtime.Func(store, ft) if False else fn)
    # Use a simpler approach: build a Store, define funcs by name via Linker.define with a typed wrapper is hard here.
    # Instead: use the nmap_host host.py binding mechanism by importing it.
    return mod, engine, store, mem, in_ptr

# Actually simplest: reuse nmap_host.Host by monkeypatching probe. But nmap_host reads stdin via input().
# We'll just directly run layout_test with nmap_host-like binding:
if __name__ == "__main__":
    pass