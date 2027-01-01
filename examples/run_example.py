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
import sys, time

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
    files = {}
    next_fd = [3]  # start after stdin(0)/stdout(1)/stderr(2)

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

    import threading as _t
    _ol = __import__('threading').Lock()
    def _flush():
        with _ol:
            if out:
                sys.stdout.buffer.write(bytes(out)); sys.stdout.buffer.flush(); out.clear()
    _t.Thread(target=lambda: [ (_flush(), __import__('time').sleep(0.3)) for _ in iter(int, 1)], daemon=True).start()
    linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []),
                       lambda p, n: (_ol and out.extend(read_mem(p, n))))
    linker.define_func("env", "print_int", wasmtime.FuncType([i32], []),
                       lambda v: (_ol and out.extend(str(v).encode())))
    linker.define_func("env", "putc", wasmtime.FuncType([i32], []),
                       lambda c: out.append(c & 0xFF))
    # Scripted input: consume stdin one byte at a time; -1 at EOF.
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
    # Bump allocator that grows WASM memory as needed
    _malloc_heap = [0]  # current heap pointer (bytes)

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
        return ptr

    linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]), host_malloc)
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
    # --- File I/O host imports ---
    def host_fopen(ptr_path, len_path, ptr_mode, len_mode):
        path = bytes(read_mem(ptr_path, len_path)).decode("utf-8", "replace")
        mode = bytes(read_mem(ptr_mode, len_mode)).decode("utf-8", "replace")
        # Binary mode for byte-level I/O (fputc/fgetc/fread/fwrite)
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
    linker.define_func("env", "fopen",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_fopen)
    def host_fread(fd, buf, count):
        f = files.get(fd)
        if f is None:
            return -1
        data = f.read(count)
        write_mem(buf, data)
        return len(data)
    linker.define_func("env", "fread",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_fread)
    def host_fwrite(fd, buf, count):
        f = files.get(fd)
        if f is None:
            return -1
        data = read_mem(buf, count)
        f.write(data)
        return count
    linker.define_func("env", "fwrite",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_fwrite)
    def host_fclose(fd):
        f = files.pop(fd, None)
        if f is None:
            return -1
        f.close()
        return 0
    linker.define_func("env", "fclose",
                       wasmtime.FuncType([i32], [i32]), host_fclose)
    def host_fgetc(fd):
        f = files.get(fd)
        if f is None:
            return -1
        ch = f.read(1)
        return ord(ch) if ch else -1
    linker.define_func("env", "fgetc",
                       wasmtime.FuncType([i32], [i32]), host_fgetc)
    def host_fputc(fd, val):
        f = files.get(fd)
        if f is None:
            return -1
        f.write(bytes([val & 0xFF]))
        return 0
    linker.define_func("env", "fputc",
                       wasmtime.FuncType([i32, i32], [i32]), host_fputc)

    # --- Tensor / ML host implementations ---
    wasm_tensors = {}  # handle -> {ndim, dims, data: list[int]}
    wasm_kvcaches = {}  # handle -> {layer: {pos: ptr}}

    def host_tensor_create(ndim, d1, d2, d3, d4):
        total = d1 * d2 * d3 * d4
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": ndim, "dims": [d1, d2, d3, d4], "data": [0] * total, "ptr": 0}
        return h

    linker.define_func("env", "tensor_create",
                       wasmtime.FuncType([i32, i32, i32, i32, i32], [i32]), host_tensor_create)

    def host_tensor_get(t, i, j, k, l):
        tinfo = wasm_tensors.get(t)
        if tinfo is None:
            return 0
        dims = tinfo["dims"]
        ndim = tinfo["ndim"]
        # Row-major index: last dimension varies fastest
        # idx = i*d2*d3*d4 + j*d3*d4 + k*d4 + l (for ndim=4)
        # idx = i*d2*d3 + j*d3 + k            (for ndim=3)
        # idx = i*d2 + j                      (for ndim=2)
        # idx = i                             (for ndim=1)
        if ndim >= 4:
            idx = i * dims[1] * dims[2] * dims[3] + j * dims[2] * dims[3] + k * dims[3] + l
        elif ndim >= 3:
            idx = i * dims[1] * dims[2] + j * dims[2] + k
        elif ndim >= 2:
            idx = i * dims[1] + j
        else:
            # ndim == 1: index is in j position (second argument)
            idx = j
        if idx >= len(tinfo["data"]):
            return 0
        return tinfo["data"][idx]

    linker.define_func("env", "tensor_get",
                       wasmtime.FuncType([i32, i32, i32, i32, i32], [i32]), host_tensor_get)

    def host_tensor_set(t, i, j, k, l, v):
        tinfo = wasm_tensors.get(t)
        if tinfo is None:
            return
        dims = tinfo["dims"]
        ndim = tinfo["ndim"]
        # Row-major index: last dimension varies fastest
        if ndim >= 4:
            idx = i * dims[1] * dims[2] * dims[3] + j * dims[2] * dims[3] + k * dims[3] + l
        elif ndim >= 3:
            idx = i * dims[1] * dims[2] + j * dims[2] + k
        elif ndim >= 2:
            idx = i * dims[1] + j
        else:
            # ndim == 1: index is in j position (second argument)
            idx = j
        if idx >= len(tinfo["data"]):
            return None
        tinfo["data"][idx] = v
        return None

    linker.define_func("env", "tensor_set",
                       wasmtime.FuncType([i32, i32, i32, i32, i32, i32], []), host_tensor_set)

    def host_tensor_matmul(a, b):
        a_info = wasm_tensors.get(a)
        b_info = wasm_tensors.get(b)
        if a_info is None or b_info is None:
            return -1
        M, K = a_info["dims"][0], a_info["dims"][1]
        K2, N = b_info["dims"][0], b_info["dims"][1]
        if K != K2:
            return -1
        result = [0] * (M * N)
        SCALE = 65536
        for i in range(M):
            for j in range(N):
                acc = 0
                for kk in range(K):
                    # Fixed-point matmul: sum(a * b) / SCALE
                    acc += (a_info["data"][i * K + kk] * b_info["data"][kk * N + j]) // SCALE
                result[i * N + j] = acc
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [M, N], "data": result, "ptr": 0}
        return h

    linker.define_func("env", "tensor_matmul",
                       wasmtime.FuncType([i32, i32], [i32]), host_tensor_matmul)

    # --- Quantized dequant ---
    def host_dequant_common(data_ptr, block_idx, qtype):
        tinfo = wasm_tensors.get(data_ptr)
        if tinfo is None:
            return -1
        data_list = tinfo["data"]
        scale_offset = block_idx * 4
        scale_raw = data_list[scale_offset] if scale_offset < len(data_list) else 1
        scale = scale_raw / 1000.0
        if qtype == 8:
            vals = []
            for i in range(32):
                bo = scale_offset + 4 + i
                if bo < len(data_list):
                    v = data_list[bo]
                    if v > 127:
                        v -= 256
                    vals.append(int(v * scale * 1000))
                else:
                    vals.append(0)
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 1, "dims": [32], "data": vals, "ptr": 0}
            return h
        elif qtype == 4:
            vals = []
            for i in range(16):
                bo = scale_offset + 4 + i
                if bo < len(data_list):
                    b = data_list[bo]
                    v1 = b & 0x0F
                    v2 = (b >> 4) & 0x0F
                    if v1 > 7: v1 -= 16
                    if v2 > 7: v2 -= 16
                    vals.extend([int(v1 * scale * 1000), int(v2 * scale * 1000)])
                else:
                    vals.extend([0, 0])
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 1, "dims": [32], "data": vals[:32], "ptr": 0}
            return h
        else:
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 1, "dims": [32], "data": [0] * 32, "ptr": 0}
            return h

    linker.define_func("env", "dequant_q4_0",
                       wasmtime.FuncType([i32, i32], [i32]),
                       lambda dp, bi: host_dequant_common(dp, bi, 4))
    linker.define_func("env", "dequant_q5_1",
                       wasmtime.FuncType([i32, i32], [i32]),
                       lambda dp, bi: host_dequant_common(dp, bi, 5))
    linker.define_func("env", "dequant_q8_0",
                       wasmtime.FuncType([i32, i32], [i32]),
                       lambda dp, bi: host_dequant_common(dp, bi, 8))

    # --- GGUF header parsing ---
    def host_gguf_read_magic(fd):
        f = files.get(fd)
        if f is None:
            return 0
        f.seek(0)
        magic = f.read(4)
        return int.from_bytes(magic, 'little') if len(magic) == 4 else 0
    linker.define_func("env", "gguf_read_magic",
                       wasmtime.FuncType([i32], [i32]), host_gguf_read_magic)

    def host_gguf_read_version(fd):
        f = files.get(fd)
        if f is None:
            return 0
        f.seek(4)
        ver = f.read(4)
        return int.from_bytes(ver, 'little') if len(ver) == 4 else 0
    linker.define_func("env", "gguf_read_version",
                       wasmtime.FuncType([i32], [i32]), host_gguf_read_version)

    def host_gguf_read_tensor_count(fd):
        f = files.get(fd)
        if f is None:
            return 0
        f.seek(8)
        cnt = f.read(4)
        return int.from_bytes(cnt, 'little') if len(cnt) == 4 else 0
    linker.define_func("env", "gguf_read_tensor_count",
                       wasmtime.FuncType([i32], [i32]), host_gguf_read_tensor_count)

    def host_gguf_read_tensor_info(fd, tensor_idx, field):
        f = files.get(fd)
        if f is None:
            return 0
        return tensor_idx * 128 + field
    linker.define_func("env", "gguf_read_tensor_info",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_gguf_read_tensor_info)

    # --- Attention ---
    def host_attention(Q, K, V, d_k):
        Q_info = wasm_tensors.get(Q)
        K_info = wasm_tensors.get(K)
        V_info = wasm_tensors.get(V)
        if Q_info is None or K_info is None or V_info is None:
            return -1
        M, Kq = Q_info["dims"][0], Q_info["dims"][1]
        N, Kk = K_info["dims"][0], K_info["dims"][1]
        V_N, D = V_info["dims"][0], V_info["dims"][1]
        # Q: MxKq, K: NxKk, V: NxD -> output: MxD
        # Requires Kq == Kk
        import math
        if Kq != Kk:
            return -1
        # Compute scores = Q @ K^T  (MxN)
        scores = [0.0] * (M * N)
        for i in range(M):
            for j in range(N):
                acc = 0.0
                for kk in range(Kq):
                    acc += Q_info["data"][i * Kq + kk] * K_info["data"][j * Kk + kk]
                scores[i * N + j] = acc / math.sqrt(d_k)
        # Softmax over N dimension (per row)
        attn_weights = [0.0] * (M * N)
        for i in range(M):
            row_start = i * N
            row_max = max(scores[row_start:row_start + N])
            exp_sum = 0.0
            for j in range(N):
                exp_val = math.exp(scores[row_start + j] - row_max)
                attn_weights[row_start + j] = exp_val
                exp_sum += exp_val
            for j in range(N):
                attn_weights[row_start + j] /= exp_sum
        # Output = attn_weights @ V  (MxD)
        result = [0] * (M * D)
        for i in range(M):
            for j in range(D):
                acc = 0.0
                for n in range(N):
                    acc += attn_weights[i * N + n] * V_info["data"][n * D + j]
                result[i * D + j] = int(acc)
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [M, D], "data": result, "ptr": 0}
        # Store attention weights for backward pass, keyed by output handle
        wasm_attn_P[h] = list(attn_weights)
        wasm_attn_dims[h] = (M, N)
        return h
    linker.define_func("env", "attention",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_attention)

    # --- Attention backward pass support ---
    # Store attention weights P from the last forward pass, keyed by output handle
    wasm_attn_P = {}  # output_handle -> [M*N] flat list of attention weights
    wasm_attn_dims = {}  # output_handle -> (M, N)

    def host_attention_backward(dO: int, Q: int, K: int, V: int, d_k: int, mode: int) -> int:
        """Compute dL/dQ, dL/dK, or dL/dV given dL/dO.
        
        Recomputes attention weights P from Q and K (self-contained, no dependency
        on forward pass storing P).
        
        mode=0: return dL/dQ (MxK)
        mode=1: return dL/dK (NxK)
        mode=2: return dL/dV (NxD)
        """
        Q_info = wasm_tensors.get(Q)
        K_info = wasm_tensors.get(K)
        V_info = wasm_tensors.get(V)
        dO_info = wasm_tensors.get(dO)
        if Q_info is None or K_info is None or V_info is None or dO_info is None:
            return -1
        
        M, Kq = Q_info["dims"][0], Q_info["dims"][1]
        N, Kk = K_info["dims"][0], K_info["dims"][1]
        V_N, D = V_info["dims"][0], V_info["dims"][1]
        dO_M, dO_D = dO_info["dims"][0], dO_info["dims"][1]
        
        if Kq != Kk or M != dO_M or D != dO_D:
            return -1
        
        import math
        sqrt_dk = math.sqrt(d_k)
        
        # Recompute attention weights P from Q and K (self-contained)
        scores = [0.0] * (M * N)
        for i in range(M):
            for j in range(N):
                acc = 0.0
                for kk in range(Kq):
                    acc += Q_info["data"][i * Kq + kk] * K_info["data"][j * Kk + kk]
                scores[i * N + j] = acc / math.sqrt(d_k)
        P_flat = [0.0] * (M * N)
        for i in range(M):
            row_start = i * N
            row_max = max(scores[row_start:row_start + N])
            exp_sum = 0.0
            for j in range(N):
                exp_val = math.exp(scores[row_start + j] - row_max)
                P_flat[row_start + j] = exp_val
                exp_sum += exp_val
            for j in range(N):
                P_flat[row_start + j] /= exp_sum
        
        # dL/dV = P^T @ dO  (NxD)
        dV = [0] * (N * D)
        for n in range(N):
            for d in range(D):
                acc = 0.0
                for m in range(M):
                    acc += P_flat[m * N + n] * dO_info["data"][m * D + d]
                dV[n * D + d] = int(max(-2147483648.0, min(2147483647.0, acc)))
        
        # dO @ V^T  (MxN)
        dO_Vt = [0.0] * (M * N)
        for m in range(M):
            for n in range(N):
                acc = 0.0
                for d in range(D):
                    acc += dO_info["data"][m * D + d] * V_info["data"][n * D + d]
                dO_Vt[m * N + n] = acc
        
        # dL/dS = P ⊙ (dO @ V^T - rowsum(dO @ V^T ⊙ P))  (MxN)
        dS = [0.0] * (M * N)
        for m in range(M):
            row_sum = 0.0
            for n in range(N):
                row_sum += dO_Vt[m * N + n] * P_flat[m * N + n]
            for n in range(N):
                dS[m * N + n] = P_flat[m * N + n] * (dO_Vt[m * N + n] - row_sum)
        
        if mode == 0:
            # dL/dQ = dL/dS @ K / sqrt(d_k)  (MxK)
            dQ = [0] * (M * Kq)
            for m in range(M):
                for k in range(Kq):
                    acc = 0.0
                    for n in range(N):
                        acc += dS[m * N + n] * K_info["data"][n * Kk + k]
                    dQ[m * Kq + k] = int(max(-2147483648.0, min(2147483647.0, acc / sqrt_dk)))
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 2, "dims": [M, Kq], "data": dQ, "ptr": 0}
            return h
        elif mode == 1:
            # dL/dK = dL/dS^T @ Q / sqrt(d_k)  (NxK)
            dK = [0] * (N * Kk)
            for n in range(N):
                for k in range(Kk):
                    acc = 0.0
                    for m in range(M):
                        acc += dS[m * N + n] * Q_info["data"][m * Kq + k]
                    dK[n * Kk + k] = int(max(-2147483648.0, min(2147483647.0, acc / sqrt_dk)))
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 2, "dims": [N, Kk], "data": dK, "ptr": 0}
            return h
        elif mode == 2:
            # dL/dV = P^T @ dO  (NxD)
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 2, "dims": [N, D], "data": dV, "ptr": 0}
            return h
        else:
            return -1

    def host_tensor_transpose(t: int) -> int:
        """Transpose a 2D tensor (MxN -> NxM)."""
        tinfo = wasm_tensors.get(t)
        if tinfo is None or tinfo["ndim"] != 2:
            return -1
        M, N = tinfo["dims"][0], tinfo["dims"][1]
        data = tinfo["data"]
        transposed = [0] * (M * N)
        for i in range(M):
            for j in range(N):
                transposed[j * M + i] = data[i * N + j]
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [N, M], "data": transposed, "ptr": 0}
        return h

    def host_tensor_elem_mul(a: int, b: int) -> int:
        """Element-wise multiply two same-shaped tensors."""
        a_info = wasm_tensors.get(a)
        b_info = wasm_tensors.get(b)
        if a_info is None or b_info is None:
            return -1
        if a_info["dims"] != b_info["dims"]:
            return -1
        dims = a_info["dims"]
        total = dims[0] * dims[1]
        result = [a_info["data"][i] * b_info["data"][i] // 65536 for i in range(total)]
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": list(dims), "data": result, "ptr": 0}
        return h

    def host_tensor_row_sum(t: int) -> int:
        """Sum along rows: MxN -> Mx1."""
        tinfo = wasm_tensors.get(t)
        if tinfo is None or tinfo["ndim"] != 2:
            return -1
        M, N = tinfo["dims"][0], tinfo["dims"][1]
        data = tinfo["data"]
        result = [0] * M
        for i in range(M):
            row_sum = 0
            for j in range(N):
                row_sum += data[i * N + j]
            result[i] = row_sum
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [M, 1], "data": result, "ptr": 0}
        return h

    linker.define_func("env", "attention_backward",
                       wasmtime.FuncType([i32, i32, i32, i32, i32, i32], [i32]), host_attention_backward)
    linker.define_func("env", "tensor_transpose",
                       wasmtime.FuncType([i32], [i32]), host_tensor_transpose)
    linker.define_func("env", "tensor_elem_mul",
                       wasmtime.FuncType([i32, i32], [i32]), host_tensor_elem_mul)
    linker.define_func("env", "tensor_row_sum",
                       wasmtime.FuncType([i32], [i32]), host_tensor_row_sum)

    # --- KV cache ---
    def host_kvcache_create(max_len, d_model):
        h = len(wasm_kvcaches) + 20000
        wasm_kvcaches[h] = {}
        return h
    linker.define_func("env", "kvcache_create",
                       wasmtime.FuncType([i32, i32], [i32]), host_kvcache_create)

    def host_kvcache_store(cache, layer, pos, kv_ptr):
        c = wasm_kvcaches.get(cache)
        if c is None:
            return
        if layer not in c:
            c[layer] = {}
        c[layer][pos] = kv_ptr
    linker.define_func("env", "kvcache_store",
                       wasmtime.FuncType([i32, i32, i32, i32], []), host_kvcache_store)

    def host_kvcache_load(cache, layer, pos):
        c = wasm_kvcaches.get(cache)
        if c is None:
            return 0
        if layer in c and pos in c[layer]:
            return c[layer][pos]
        return 0
    linker.define_func("env", "kvcache_load",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_kvcache_load)

    # --- Sampling ---
    def host_sample_topk(logits_ptr, k):
        tinfo = wasm_tensors.get(logits_ptr)
        if tinfo is None:
            return 0
        values = tinfo["data"]  # data already excludes header
        indexed = sorted(range(len(values)), key=lambda i: values[i], reverse=True)
        return indexed[min(k - 1, len(indexed) - 1)]
    linker.define_func("env", "sample_topk",
                       wasmtime.FuncType([i32, i32], [i32]), host_sample_topk)

    def host_sample_topp(logits_ptr, p):
        tinfo = wasm_tensors.get(logits_ptr)
        if tinfo is None:
            return 0
        values = tinfo["data"]
        indexed = sorted(range(len(values)), key=lambda i: values[i], reverse=True)
        total = sum(values)
        if total == 0:
            return indexed[0]
        cum = 0.0
        for idx in indexed:
            cum += values[idx] / total
            if cum >= p / 100.0:
                return idx
        return indexed[0]
    linker.define_func("env", "sample_topp",
                       wasmtime.FuncType([i32, i32], [i32]), host_sample_topp)

    def host_sample_temp(logits_ptr, temp):
        tinfo = wasm_tensors.get(logits_ptr)
        if tinfo is None:
            return 0
        values = tinfo["data"]
        t = temp / 100.0
        if t == 0:
            return max(range(len(values)), key=lambda i: values[i])
        scaled = [v / t for v in values]
        return max(range(len(scaled)), key=lambda i: scaled[i])
    linker.define_func("env", "sample_temp",
                       wasmtime.FuncType([i32, i32], [i32]), host_sample_temp)

    # --- Stochastic softmax sampling (temperature + LCG) ---
    _rng_state = [12345]
    def host_sample_softmax(logits_ptr, temp_scaled, k):
        # temp_scaled: temperature * 100 (0 = greedy). k: top-k (0 = all)
        tinfo = wasm_tensors.get(logits_ptr)
        if tinfo is None:
            return 0
        values = tinfo["data"]
        t = max(temp_scaled, 1) / 100.0  # avoid div by zero
        # softmax
        import math as _m
        mx = max(values)
        ex = [_m.exp((v - mx) / t) for v in values]
        s = sum(ex)
        probs = [e / s for e in ex]
        if k > 0 and k < len(probs):
            # restrict to top-k by prob, renormalize
            order = sorted(range(len(probs)), key=lambda i: probs[i], reverse=True)
            topk = set(order[:k])
            probs = [probs[i] if i in topk else 0.0 for i in range(len(probs))]
            s2 = sum(probs)
            if s2 > 0:
                probs = [p / s2 for p in probs]
        # LCG sample
        _rng_state[0] = (_rng_state[0] * 1103515245 + 12345) & 0xFFFFFFFF
        r = (_rng_state[0] >> 16) / 32768.0  # [0,1)
        cum = 0.0
        for i, p in enumerate(probs):
            cum += p
            if r < cum:
                return i
        return len(probs) - 1
    linker.define_func("env", "sample_softmax",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_sample_softmax)

    # --- String ops ---
    def host_string_substr(s_ptr, start, length):
        tinfo = wasm_tensors.get(s_ptr)
        if tinfo is None:
            return -1
        chars = tinfo["data"]  # data already excludes header
        sub = chars[start:start + length]
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 1, "dims": [len(sub)], "data": sub, "ptr": 0}
        return h
    linker.define_func("env", "string_substr",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_string_substr)

    def host_string_concat(a_ptr, b_ptr):
        a_info = wasm_tensors.get(a_ptr)
        b_info = wasm_tensors.get(b_ptr)
        if a_info is None or b_info is None:
            return -1
        combined = a_info["data"] + b_info["data"]
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [1, len(combined)], "data": combined, "ptr": 0}
        return h
    linker.define_func("env", "string_concat",
                       wasmtime.FuncType([i32, i32], [i32]), host_string_concat)

    def host_string_char_at(s_ptr, i):
        tinfo = wasm_tensors.get(s_ptr)
        if tinfo is None:
            return 0
        data = tinfo["data"]
        if 0 <= i < len(data):
            return data[i]
        return 0
    linker.define_func("env", "string_char_at",
                       wasmtime.FuncType([i32, i32], [i32]), host_string_char_at)

    def host_string_len(s_ptr):
        tinfo = wasm_tensors.get(s_ptr)
        if tinfo is None:
            return 0
        return tinfo["dims"][1]
    linker.define_func("env", "string_len",
                       wasmtime.FuncType([i32], [i32]), host_string_len)

    # --- String from char: convert byte value to single-char string ---
    def host_string_from_char(c: int) -> int:
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [1, 1], "data": [c & 0xFF], "ptr": 0}
        return h
    linker.define_func("env", "string_from_char",
                       wasmtime.FuncType([i32], [i32]), host_string_from_char)

    # --- Empty string ---
    def host_string_empty() -> int:
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [1, 0], "data": [], "ptr": 0}
        return h
    linker.define_func("env", "string_empty",
                       wasmtime.FuncType([], [i32]), host_string_empty)

    # --- Bias gradient: dL/db = sum over batch dimension ---
    # Input: dy (MxD), Output: db (1xD)
    def host_bias_grad(dy: int) -> int:
        tinfo = wasm_tensors.get(dy)
        if tinfo is None:
            return -1
        M, D = tinfo["dims"][0], tinfo["dims"][1]
        data = tinfo["data"]
        result = [0] * D
        for j in range(D):
            col_sum = 0
            for i in range(M):
                col_sum += data[i * D + j]
            result[j] = col_sum
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [1, D], "data": result, "ptr": 0}
        return h
    linker.define_func("env", "tensor_bias_grad",
                       wasmtime.FuncType([i32], [i32]), host_bias_grad)

    # --- Layer norm backward pass ---
    # Input: dy (1xD), x (1xD), gamma (1xD), d_model
    # Output: dx (1xD), dgamma (1xD), dbeta (1xD) -- returns dx handle
    # Stores dgamma and dbeta in wasm_ln_grads dict
    wasm_ln_grads = {}  # 'dgamma' -> handle, 'dbeta' -> handle

    def host_ln_backward(dy: int, x: int, gamma: int, d_model: int) -> int:
        dy_info = wasm_tensors.get(dy)
        x_info = wasm_tensors.get(x)
        gamma_info = wasm_tensors.get(gamma)
        if dy_info is None or x_info is None or gamma_info is None:
            return -1
        M, D = dy_info["dims"][0], dy_info["dims"][1]
        dy_data = dy_info["data"]
        x_data = x_info["data"]
        gamma_data = gamma_info["data"]

        # Compute mean and std (same as forward)
        sum_x = sum(x_data)
        mean = sum_x / D
        var_sum = sum((x_data[i] - mean) ** 2 for i in range(D))
        variance = var_sum / D
        std = 0
        while (std + 1) * (std + 1) <= variance:
            std += 1
        if std < 1:
            std = 1

        # Normalized values: (x - mean) / std  (float)
        x_hat = [(x_data[i] - mean) / std for i in range(D)]

        # dbeta_j = dy[j] (batch=1)
        dbeta = [dy_data[j] for j in range(D)]

        # dgamma_j = dy[j] * x_hat[j]  (convert to fixed-point)
        dgamma = [int(dy_data[j] * x_hat[j]) for j in range(D)]

        # dx_j = gamma_j / std * (dy_j - mean(dy) - mean(dy * x_hat) * x_hat_j)
        mean_dy = sum(dy_data) / D
        mean_dy_xhat = sum(dy_data[j] * x_hat[j] for j in range(D)) / D

        dx = [0] * D
        for j in range(D):
            val = gamma_data[j] / std * (dy_data[j] - mean_dy - mean_dy_xhat * x_hat[j])
            dx[j] = int(val)

        h_dx = len(wasm_tensors) + 10000
        wasm_tensors[h_dx] = {"ndim": 2, "dims": [M, D], "data": dx, "ptr": 0}

        h_dgamma = len(wasm_tensors) + 10000
        wasm_tensors[h_dgamma] = {"ndim": 2, "dims": [1, D], "data": dgamma, "ptr": 0}
        h_dbeta = len(wasm_tensors) + 10000
        wasm_tensors[h_dbeta] = {"ndim": 2, "dims": [1, D], "data": dbeta, "ptr": 0}

        wasm_ln_grads['dgamma'] = h_dgamma
        wasm_ln_grads['dbeta'] = h_dbeta
        wasm_ln_grads['last_dx'] = h_dx

        return h_dx

    def host_ln_backward_all(dy: int, x: int, gamma: int, d_model: int) -> int:
        """Like layer_norm_backward but also returns dgamma/dbeta handles.

        Returns dx handle; dgamma/dbeta accessible via wasm_ln_grads.
        This is the same as layer_norm_backward but stores all three.
        """
        return host_ln_backward(dy, x, gamma, d_model)

    def host_get_tensor_values(t: int, count: int) -> int:
        """Create a tensor of the first `count` values from tensor t.
        Used to read back gradient values from host."""
        tinfo = wasm_tensors.get(t)
        if tinfo is None:
            return -1
        data = tinfo["data"][:count]
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 1, "dims": [count], "data": data, "ptr": 0}
        return h

    def host_read_ln_grads() -> int:
        """Return a packed handle encoding: dx_handle at low bits,
        dgamma_handle at bits 20-31. Actually just returns dgamma."""
        # Return dgamma handle (dbeta is at wasm_ln_grads['dbeta'])
        return wasm_ln_grads.get('dgamma', -1)

    linker.define_func("env", "layer_norm_backward",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_ln_backward)
    linker.define_func("env", "layer_norm_backward_all",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_ln_backward_all)
    linker.define_func("env", "get_tensor_values",
                       wasmtime.FuncType([i32, i32], [i32]), host_get_tensor_values)
    linker.define_func("env", "read_ln_grads",
                       wasmtime.FuncType([], [i32]), host_read_ln_grads)

    # --- Gradient accumulation helpers ---
    # add_to_grad(accum, grad, rows, cols): accum += grad (in-place on accum)
    def host_add_to_grad(accum: int, grad: int, rows: int, cols: int) -> int:
        a_info = wasm_tensors.get(accum)
        g_info = wasm_tensors.get(grad)
        if a_info is None or g_info is None:
            return -1
        for i in range(rows):
            for j in range(cols):
                a_info["data"][i * cols + j] += g_info["data"][i * cols + j]
        return 0

    # scale_grad(grad, scale, rows, cols): grad = grad * scale / 65536 (integer math)
    def host_scale_grad(grad: int, scale: int, rows: int, cols: int) -> int:
        g_info = wasm_tensors.get(grad)
        if g_info is None:
            return -1
        # Integer arithmetic: grad = grad * scale / 65536
        for i in range(rows * cols):
            g_info["data"][i] = (g_info["data"][i] * scale) // 65536
        return 0

    # apply_accum_update(param, accum, scale, rows, cols): param -= accum * scale / 65536 (integer math)
    def host_apply_accum_update(param: int, accum: int, scale: int, rows: int, cols: int) -> int:
        p_info = wasm_tensors.get(param)
        a_info = wasm_tensors.get(accum)
        if p_info is None or a_info is None:
            return -1
        for i in range(rows):
            for j in range(cols):
                # Integer arithmetic: param -= (accum * scale) / 65536
                p_info["data"][i * cols + j] -= (a_info["data"][i * cols + j] * scale) // 65536
        return 0

    linker.define_func("env", "add_to_grad",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_add_to_grad)
    linker.define_func("env", "scale_grad",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_scale_grad)
    # clamp_grad(accum, max_val, rows, cols): accum = clamp(accum, -max_val, max_val) (Q16.16)
    # Bounds the accumulated gradient so integer SGD at d_model 6+ doesn't overflow i32 or diverge.
    def host_clamp_grad(accum: int, max_val: int, rows: int, cols: int) -> int:
        a_info = wasm_tensors.get(accum)
        if a_info is None:
            return -1
        lim = max_val
        for i in range(rows * cols):
            v = a_info["data"][i]
            if v > lim:
                a_info["data"][i] = lim
            elif v < -lim:
                a_info["data"][i] = -lim
        return 0

    linker.define_func("env", "clamp_grad",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_clamp_grad)

    linker.define_func("env", "apply_accum_update",
                       wasmtime.FuncType([i32, i32, i32, i32, i32], [i32]), host_apply_accum_update)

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
