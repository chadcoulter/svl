from svl.compiler_wasm import compile_file_to_wasm
import wasmtime
import sys

src = open('examples/test_min.svl').read()
wat = compile_file_to_wasm(src)
print(f"WASM compiled, length={len(wat)}")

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

def write_mem(ptr, data):
    mem = memory.get("m")
    if mem is None or ptr < 0:
        return
    mem.write(store, ptr, data)

linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []),
                   lambda p, n: out.extend(read_mem(p, n)))
linker.define_func("env", "print_int", wasmtime.FuncType([i32], []),
                   lambda v: (print(f"DEBUG print_int: v={v} (0x{v:08x})", file=sys.stderr), out.extend(str(v).encode()))[1])
linker.define_func("env", "putc", wasmtime.FuncType([i32], []),
                   lambda c: out.append(c & 0xFF))
linker.define_func("env", "clear", wasmtime.FuncType([], []), lambda: None)
linker.define_func("env", "read_key", wasmtime.FuncType([], [i32]), lambda: -1)

# Bump allocator
_malloc_heap = [0]

def host_malloc(n):
    mem = memory.get("m")
    if mem is None:
        return -1
    n = (n + 3) & ~3
    ptr = _malloc_heap[0]
    needed = ptr + n
    current_size = mem.data_len(store)
    pages_needed = (needed + 65535) // 65536
    current_pages = current_size // 65536
    if pages_needed > current_pages:
        mem.grow(store, pages_needed - current_pages)
    _malloc_heap[0] = needed
    print(f"DEBUG malloc: n={n} ptr={ptr} needed={needed} pages={pages_needed}", file=sys.stderr)
    return ptr

linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]), host_malloc)
linker.define_func("env", "iterator_next", wasmtime.FuncType([i32], [i32]), lambda h: 0)
linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]), lambda x: x)

# Tensor host impls
wasm_tensors = {}

def host_tensor_create(ndim, d1, d2, d3, d4):
    total = d1 * d2 * d3 * d4
    h = len(wasm_tensors) + 10000
    wasm_tensors[h] = {"ndim": ndim, "dims": [d1, d2, d3, d4], "data": [0] * total, "ptr": 0}
    print(f"DEBUG tensor_create: ndim={ndim} dims={[d1,d2,d3,d4]} total={total} handle={h}", file=sys.stderr)
    return h

linker.define_func("env", "tensor_create",
                   wasmtime.FuncType([i32, i32, i32, i32, i32], [i32]), host_tensor_create)

def host_tensor_get(t, i, j, k, l):
    tinfo = wasm_tensors.get(t)
    if tinfo is None:
        print(f"DEBUG tensor_get: t={t} NOT FOUND", file=sys.stderr)
        return 0
    dims = tinfo["dims"]
    ndim = tinfo["ndim"]
    idx = i
    if ndim >= 2:
        idx += j * dims[0]
    if ndim >= 3:
        idx += k * dims[0] * dims[1]
    if ndim >= 4:
        idx += l * dims[0] * dims[1] * dims[2]
    val = tinfo["data"][idx] if idx < len(tinfo["data"]) else 0
    print(f"DEBUG tensor_get: t={t} i={i} j={j} k={k} l={l} idx={idx} val={val}", file=sys.stderr)
    return val

linker.define_func("env", "tensor_get",
                   wasmtime.FuncType([i32, i32, i32, i32, i32], [i32]), host_tensor_get)

def host_tensor_set(t, i, j, k, l, v):
    tinfo = wasm_tensors.get(t)
    if tinfo is None:
        print(f"DEBUG tensor_set: t={t} NOT FOUND", file=sys.stderr)
        return
    dims = tinfo["dims"]
    ndim = tinfo["ndim"]
    idx = i
    if ndim >= 2:
        idx += j * dims[0]
    if ndim >= 3:
        idx += k * dims[0] * dims[1]
    if ndim >= 4:
        idx += l * dims[0] * dims[1] * dims[2]
    print(f"DEBUG tensor_set: t={t} i={i} j={j} k={k} l={l} v={v} idx={idx}", file=sys.stderr)
    if idx < len(tinfo["data"]):
        tinfo["data"][idx] = v
    return None

linker.define_func("env", "tensor_set",
                   wasmtime.FuncType([i32, i32, i32, i32, i32, i32], []), host_tensor_set)

instance = linker.instantiate(store, module)
exports = instance.exports(store)
names = [e.name for e in module.exports]
print(f"Exports: {names}", file=sys.stderr)

# Find main entry
entry = next((n for n in names if n.endswith("_main")), None)
print(f"Entry: {entry}", file=sys.stderr)

if entry:
    if "memory" in names:
        memory["m"] = exports["memory"]
    try:
        rv = exports[entry](store)
        print(f"Return value: {rv}", file=sys.stderr)
        print(f"Output: {out.decode()}", file=sys.stderr)
    except wasmtime.WasmtimeError as e:
        print(f"WASM trap: {e}", file=sys.stderr)
        import traceback
        traceback.print_exc(file=sys.stderr)
