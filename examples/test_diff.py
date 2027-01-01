from svl.reference_interp import ReferenceInterpreter
from svl.compiler_wasm import compile_file_to_wasm
import wasmtime

src = open('examples/test_frontier.svl').read()

# Reference interpreter
ri = ReferenceInterpreter()
val, out = ri.run(src)
print(f'Reference: val={val}, output={out!r}')

# WASM backend
wat = compile_file_to_wasm(src)
engine = wasmtime.Engine()
module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
store = wasmtime.Store(engine)
linker = wasmtime.Linker(engine)
i32 = wasmtime.ValType.i32()
out_wasm = bytearray()
memory = {}
files = {}
next_fd = [3]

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
                   lambda p, n: out_wasm.extend(read_mem(p, n)))
linker.define_func("env", "print_int", wasmtime.FuncType([i32], []),
                   lambda v: out_wasm.extend(str(v).encode()))
linker.define_func("env", "putc", wasmtime.FuncType([i32], []),
                   lambda c: out_wasm.append(c & 0xFF))
linker.define_func("env", "clear", wasmtime.FuncType([], []), lambda: None)
linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]), lambda n: 1 << 20)
linker.define_func("env", "iterator_next", wasmtime.FuncType([i32], [i32]), lambda h: 0)
linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]), lambda x: x)
linker.define_func("env", "fopen", wasmtime.FuncType([i32, i32, i32, i32], [i32]),
                   lambda pp, lp, mp, lp2: _host_fopen(pp, lp, mp, lp2, read_mem, memory, files, next_fd))
linker.define_func("env", "fread", wasmtime.FuncType([i32, i32, i32], [i32]),
                   lambda fd, buf, count: _host_fread(fd, buf, count, read_mem, write_mem, memory, files))
linker.define_func("env", "fwrite", wasmtime.FuncType([i32, i32, i32], [i32]),
                   lambda fd, buf, count: _host_fwrite(fd, buf, count, read_mem, files))
linker.define_func("env", "fclose", wasmtime.FuncType([i32], [i32]),
                   lambda fd: _host_fclose(fd, files))
linker.define_func("env", "fgetc", wasmtime.FuncType([i32], [i32]),
                   lambda fd: _host_fgetc(fd, files))
linker.define_func("env", "fputc", wasmtime.FuncType([i32, i32], [i32]),
                   lambda fd, val: _host_fputc(fd, val, files))

def _host_fopen(pp, lp, mp, lp2, read_mem, memory, files, next_fd):
    path = bytes(read_mem(pp, lp)).decode("utf-8", "replace")
    mode = bytes(read_mem(mp, lp2)).decode("utf-8", "replace")
    if "b" not in mode:
        mode += "b"
    try:
        f = open(path, mode)
    except (OSError, IOError):
        return -1
    fd = next_fd[0]
    next_fd[0] += 1
    files[fd] = f
    return fd

def _host_fread(fd, buf, count, read_mem, write_mem, memory, files):
    f = files.get(fd)
    if f is None:
        return -1
    data = f.read(count)
    write_mem(buf, data)
    return len(data)

def _host_fwrite(fd, buf, count, read_mem, files):
    f = files.get(fd)
    if f is None:
        return -1
    data = read_mem(buf, count)
    f.write(data)
    return count

def _host_fclose(fd, files):
    f = files.pop(fd, None)
    if f is None:
        return -1
    f.close()
    return 0

def _host_fgetc(fd, files):
    f = files.get(fd)
    if f is None:
        return -1
    ch = f.read(1)
    return ord(ch) if ch else -1

def _host_fputc(fd, val, files):
    f = files.get(fd)
    if f is None:
        return -1
    f.write(bytes([val & 0xFF]))
    return 0

instance = linker.instantiate(store, module)
exports = instance.exports(store)
names = [e.name for e in module.exports]
if "memory" in names:
    memory["m"] = exports["memory"]
entry = next((n for n in names if n.endswith("_main")), None)
rv = exports[entry](store)
print(f'WASM: val={rv}, output={out_wasm.decode()!r}')
print(f'Match: {val == rv and out == out_wasm.decode()}')

# Clean up test file
import os
try:
    os.remove('/tmp/svl_test.txt')
except:
    pass
