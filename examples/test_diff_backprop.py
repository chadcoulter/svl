#!/usr/bin/env python3
"""
Differential execution test for SVL backprop primitives.
Runs diff_test_backprop.svl through BOTH the reference interpreter and WASM backend,
comparing outputs to verify they match.
"""
import sys
import os

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

import wasmtime
from svl.compiler_wasm import compile_file_to_wasm
from svl.reference_interp import ReferenceInterpreter


def run_reference(src: str):
    """Run source through reference interpreter."""
    ri = ReferenceInterpreter()
    val, out = ri.run(src)
    return val, out


def run_wasm(src: str):
    """Run source through WASM backend."""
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
    kb = bytearray()

    def read_key():
        if not kb:
            data = sys.stdin.buffer.read(1)
            if not data:
                return -1
            kb.extend(data)
        return kb.pop(0)

    linker.define_func("env", "read_key", wasmtime.FuncType([], [i32]), read_key)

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
        return ptr

    linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]), host_malloc)
    linker.define_func("env", "iterator_next", wasmtime.FuncType([i32], [i32]), lambda h: 0)
    linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]), lambda x: x)

    # Tensor implementations
    wasm_tensors = {}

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
        if ndim >= 4:
            idx = i * dims[1] * dims[2] * dims[3] + j * dims[2] * dims[3] + k * dims[3] + l
        elif ndim >= 3:
            idx = i * dims[1] * dims[2] + j * dims[2] + k
        elif ndim >= 2:
            idx = i * dims[1] + j
        else:
            idx = i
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
        if ndim >= 4:
            idx = i * dims[1] * dims[2] * dims[3] + j * dims[2] * dims[3] + k * dims[3] + l
        elif ndim >= 3:
            idx = i * dims[1] * dims[2] + j * dims[2] + k
        elif ndim >= 2:
            idx = i * dims[1] + j
        else:
            idx = i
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
                    acc += (a_info["data"][i * K + kk] * b_info["data"][kk * N + j]) // SCALE
                result[i * N + j] = acc
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [M, N], "data": result, "ptr": 0}
        return h

    linker.define_func("env", "tensor_matmul",
                       wasmtime.FuncType([i32, i32], [i32]), host_tensor_matmul)

    def host_dequant_common(data_ptr, block_idx, qtype):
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

    # GGUF
    def host_gguf_read_magic(fd): return 0
    def host_gguf_read_version(fd): return 0
    def host_gguf_read_tensor_count(fd): return 0
    def host_gguf_read_tensor_info(fd, ti, field): return 0
    linker.define_func("env", "gguf_read_magic", wasmtime.FuncType([i32], [i32]), host_gguf_read_magic)
    linker.define_func("env", "gguf_read_version", wasmtime.FuncType([i32], [i32]), host_gguf_read_version)
    linker.define_func("env", "gguf_read_tensor_count", wasmtime.FuncType([i32], [i32]), host_gguf_read_tensor_count)
    linker.define_func("env", "gguf_read_tensor_info", wasmtime.FuncType([i32, i32, i32], [i32]), host_gguf_read_tensor_info)

    # Attention
    wasm_attn_P = {}

    def host_attention(Q, K, V, d_k):
        Q_info = wasm_tensors.get(Q)
        K_info = wasm_tensors.get(K)
        V_info = wasm_tensors.get(V)
        if Q_info is None or K_info is None or V_info is None:
            return -1
        M, Kq = Q_info["dims"][0], Q_info["dims"][1]
        N, Kk = K_info["dims"][0], K_info["dims"][1]
        V_N, D = V_info["dims"][0], V_info["dims"][1]
        import math
        if Kq != Kk:
            return -1
        scores = [0.0] * (M * N)
        for i in range(M):
            for j in range(N):
                acc = 0.0
                for kk in range(Kq):
                    acc += Q_info["data"][i * Kq + kk] * K_info["data"][j * Kk + kk]
                scores[i * N + j] = acc / math.sqrt(d_k)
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
        result = [0] * (M * D)
        for i in range(M):
            for j in range(D):
                acc = 0.0
                for n in range(N):
                    acc += attn_weights[i * N + n] * V_info["data"][n * D + j]
                result[i * D + j] = int(acc)
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [M, D], "data": result, "ptr": 0}
        wasm_attn_P[h] = list(attn_weights)
        return h

    linker.define_func("env", "attention",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_attention)

    # Attention backward
    def host_attention_backward(dO, Q, K, V, d_k, mode):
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
        P_flat = wasm_attn_P.get(dO)
        if P_flat is None:
            return -1
        # dL/dV = P^T @ dO  (NxD)
        dV = [0] * (N * D)
        for n in range(N):
            for d in range(D):
                acc = 0.0
                for m in range(M):
                    acc += P_flat[m * N + n] * dO_info["data"][m * D + d]
                dV[n * D + d] = int(acc)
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
            dQ = [0] * (M * Kq)
            for m in range(M):
                for k in range(Kq):
                    acc = 0.0
                    for n in range(N):
                        acc += dS[m * N + n] * K_info["data"][n * Kk + k]
                    dQ[m * Kq + k] = int(acc / sqrt_dk)
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 2, "dims": [M, Kq], "data": dQ, "ptr": 0}
            return h
        elif mode == 1:
            dK = [0] * (N * Kk)
            for n in range(N):
                for k in range(Kk):
                    acc = 0.0
                    for m in range(M):
                        acc += dS[m * N + n] * Q_info["data"][m * Kq + k]
                    dK[n * Kk + k] = int(acc / sqrt_dk)
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 2, "dims": [N, Kk], "data": dK, "ptr": 0}
            return h
        elif mode == 2:
            h = len(wasm_tensors) + 10000
            wasm_tensors[h] = {"ndim": 2, "dims": [N, D], "data": dV, "ptr": 0}
            return h
        return -1

    linker.define_func("env", "attention_backward",
                       wasmtime.FuncType([i32, i32, i32, i32, i32, i32], [i32]), host_attention_backward)

    # Tensor ops
    def host_tensor_transpose(t):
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

    linker.define_func("env", "tensor_transpose",
                       wasmtime.FuncType([i32], [i32]), host_tensor_transpose)

    def host_tensor_elem_mul(a, b):
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [1, 1], "data": [0], "ptr": 0}
        return h

    linker.define_func("env", "tensor_elem_mul",
                       wasmtime.FuncType([i32, i32], [i32]), host_tensor_elem_mul)

    def host_tensor_row_sum(t):
        h = len(wasm_tensors) + 10000
        wasm_tensors[h] = {"ndim": 2, "dims": [1, 1], "data": [0], "ptr": 0}
        return h

    linker.define_func("env", "tensor_row_sum",
                       wasmtime.FuncType([i32], [i32]), host_tensor_row_sum)

    # Bias gradient
    def host_bias_grad(dy):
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

    # Layer norm backward
    wasm_ln_grads = {}

    def host_ln_backward(dy, x, gamma, d_model):
        dy_info = wasm_tensors.get(dy)
        x_info = wasm_tensors.get(x)
        gamma_info = wasm_tensors.get(gamma)
        if dy_info is None or x_info is None or gamma_info is None:
            return -1
        M, D = dy_info["dims"][0], dy_info["dims"][1]
        dy_data = dy_info["data"]
        x_data = x_info["data"]
        gamma_data = gamma_info["data"]

        sum_x = sum(x_data)
        mean = sum_x / D
        var_sum = sum((x_data[i] - mean) ** 2 for i in range(D))
        variance = var_sum / D
        std = 0
        while (std + 1) * (std + 1) <= variance:
            std += 1
        if std < 1:
            std = 1

        x_hat = [(x_data[i] - mean) / std for i in range(D)]
        dbeta = [dy_data[j] for j in range(D)]
        dgamma = [int(dy_data[j] * x_hat[j]) for j in range(D)]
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

        return h_dx

    linker.define_func("env", "layer_norm_backward",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_ln_backward)

    # KV cache
    def host_kvcache_create(max_len, d_model):
        return len(wasm_tensors) + 20000
    linker.define_func("env", "kvcache_create",
                       wasmtime.FuncType([i32, i32], [i32]), host_kvcache_create)

    def host_kvcache_store(cache, layer, pos, kv_ptr):
        pass
    linker.define_func("env", "kvcache_store",
                       wasmtime.FuncType([i32, i32, i32, i32], []), host_kvcache_store)

    def host_kvcache_load(cache, layer, pos):
        return 0
    linker.define_func("env", "kvcache_load",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_kvcache_load)

    # Sampling
    def host_sample_topk(logits_ptr, k):
        return 0
    linker.define_func("env", "sample_topk",
                       wasmtime.FuncType([i32, i32], [i32]), host_sample_topk)

    def host_sample_topp(logits_ptr, p):
        return 0
    linker.define_func("env", "sample_topp",
                       wasmtime.FuncType([i32, i32], [i32]), host_sample_topp)

    def host_sample_temp(logits_ptr, temp):
        return 0
    linker.define_func("env", "sample_temp",
                       wasmtime.FuncType([i32, i32], [i32]), host_sample_temp)

    # String ops
    def host_string_substr(s_ptr, start, length):
        return -1
    linker.define_func("env", "string_substr",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_string_substr)

    def host_string_concat(a_ptr, b_ptr):
        return -1
    linker.define_func("env", "string_concat",
                       wasmtime.FuncType([i32, i32], [i32]), host_string_concat)

    def host_string_char_at(s_ptr, i):
        return 0
    linker.define_func("env", "string_char_at",
                       wasmtime.FuncType([i32, i32], [i32]), host_string_char_at)

    def host_string_len(s_ptr):
        return 0
    linker.define_func("env", "string_len",
                       wasmtime.FuncType([i32], [i32]), host_string_len)

    # File I/O
    def host_fopen(ptr_path, len_path, ptr_mode, len_mode):
        return -1
    linker.define_func("env", "fopen",
                       wasmtime.FuncType([i32, i32, i32, i32], [i32]), host_fopen)

    def host_fread(fd, buf, count):
        return 0
    linker.define_func("env", "fread",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_fread)

    def host_fwrite(fd, buf, count):
        return 0
    linker.define_func("env", "fwrite",
                       wasmtime.FuncType([i32, i32, i32], [i32]), host_fwrite)

    def host_fclose(fd):
        return 0
    linker.define_func("env", "fclose",
                       wasmtime.FuncType([i32], [i32]), host_fclose)

    def host_fgetc(fd):
        return -1
    linker.define_func("env", "fgetc",
                       wasmtime.FuncType([i32], [i32]), host_fgetc)

    def host_fputc(fd, val):
        return 0
    linker.define_func("env", "fputc",
                       wasmtime.FuncType([i32, i32], [i32]), host_fputc)

    instance = linker.instantiate(store, module)
    exports = instance.exports(store)
    names = [e.name for e in module.exports]
    if "memory" in names:
        memory["m"] = exports["memory"]
    entry = next((n for n in names if n.endswith("_main")), None)
    if entry is None:
        print("no exported entry point", file=sys.stderr)
        return None, b""
    rv = exports[entry](store)
    return rv, bytes(out_wasm)


def main():
    src_path = "examples/diff_test_backprop.svl"
    src = open(src_path).read()

    print("=" * 60)
    print("SVL Differential Execution Test: Backprop Primitives")
    print("=" * 60)
    print()

    # Reference interpreter
    print("Running reference interpreter...")
    ref_val, ref_out = run_reference(src)
    print(f"Reference: val={ref_val}, output={ref_out!r}")
    print()

    # WASM backend
    print("Running WASM backend...")
    wasm_val, wasm_out = run_wasm(src)
    print(f"WASM: val={wasm_val}, output={wasm_out!r}")
    print()

    # Compare
    ref_str = ref_out.decode() if isinstance(ref_out, bytes) else str(ref_out)
    wasm_str = wasm_out.decode() if isinstance(wasm_out, bytes) else str(wasm_out)

    match = (ref_val == wasm_val) and (ref_str == wasm_str)

    print("=" * 60)
    if match:
        print("DIFFERENTIAL TEST: PASSED")
        print("Reference interpreter and WASM backend produce identical output.")
    else:
        print("DIFFERENTIAL TEST: FAILED")
        print("Outputs differ between reference interpreter and WASM backend.")
        print(f"  Reference val: {ref_val}")
        print(f"  WASM val: {wasm_val}")
        if ref_str != wasm_str:
            print(f"  Reference output: {ref_str[:200]}")
            print(f"  WASM output: {wasm_str[:200]}")
    print("=" * 60)

    return 0 if match else 1


if __name__ == "__main__":
    sys.exit(main())
