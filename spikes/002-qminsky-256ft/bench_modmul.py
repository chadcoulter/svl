#!/usr/bin/env python3
"""Benchmark the SVL secp256k1 mod_mul against the old naive method and a
conventional 16-bit-limb Montgomery REDC, all in the same SVL/wasmtime runtime.

Methods:
  naive     double-and-add over the 256 bits of b (the old generic fallback)
  mont      schoolbook 512-bit product + Montgomery REDC (16-bit limbs,
            32-bit products split because SVL int is i32)
  fast      schoolbook 512-bit product + secp256k1 special form
            (2^256 = 2^32 + 977), the path used for the field prime P
  loop      loop/checksum-only baseline (no mod_mul)

The benchmark runs N calls per method, warms up once, then takes the median
of N_TIMED runs.  It verifies the low limb and the running checksum against
an independent Python simulation of the same operand sequence.

Run: python3 bench_modmul.py
"""

import statistics
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "examples"))

import wasmtime  # noqa: E402

import secp256k1_core_harness as core  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

P = core.P
R = 1 << 256
INV_R = pow(R, -1, P)
NINV = 13617  # -P^{-1} mod 2^16
N = 100_000
N_TIMED = 5

MONT_FUNCTION = r'''
  func mod_mul_mont(a: int, b: int, p: int, out: int, n_inv: int) type void {
    let t: int = zeros(40)
    let res: int = zeros(16)
    let m: int = 0
    let carry: int = 0
    let s: int = 0
    let mp: int = 0
    let lo: int = 0
    let hi: int = 0
    let i: int = 0
    let j: int = 0
    let k: int = 0

    prod32(a, b, t)
    i = 0
    while i < 16 {
      m = (t[i] * n_inv) & 65535
      carry = 0
      j = 0
      while j < 16 {
        mp = m * p[j]
        lo = mp & 65535
        hi = ((mp - lo) / 65536) & 65535
        s = t[i+j] + lo + carry
        t[i+j] = s & 65535
        carry = s / 65536 + hi
        j += 1
      }
      k = i + 16
      while carry != 0 && k < 40 {
        s = t[k] + carry
        t[k] = s & 65535
        carry = s / 65536
        k += 1
      }
      i += 1
    }
    j = 0
    while j < 16 {
      res[j] = t[16+j]
      j += 1
    }
    let hv: int = t[32]
    if hv != 0 || cmp16(res, p) >= 0 then {
      carry = 0
      j = 0
      while j < 16 {
        s = res[j] - p[j] - carry
        if s < 0 then {
          res[j] = s + 65536
          carry = 1
        } else {
          res[j] = s
          carry = 0
        }
        j += 1
      }
      if hv != 0 && carry == 1 then {
        hv = 0
      } else { }
    } else { }
    copy16(res, out)
    free(t)
    free(res)
  }
'''


def set_limbs(var, limbs, indent="    "):
    return "\n".join(f"{indent}{var}[{i}] = {v}" for i, v in enumerate(limbs))


def make_src(call: str, n: int) -> str:
    body = f"""  func main() type int {{
    let a: int = zeros(16)
    let b: int = zeros(16)
    let p: int = zeros(16)
    let out: int = zeros(16)
{set_limbs("p", core.int_to_limbs(P))}
{set_limbs("a", core.int_to_limbs(P // 2))}
{set_limbs("b", core.int_to_limbs(P // 3))}
    let i: int = 0
    let sum: int = 0
    while i < {n} {{
      {call}
      a[0] = (a[0] + 1) & 65535
      b[0] = (b[0] + 1) & 65535
      sum = (sum + out[0]) & 65535
      i += 1
    }}
    print_int(out[0])
    print(" ")
    print_int(sum)
    print("\\n")
    free(a)
    free(b)
    free(p)
    free(out)
    return 0
  }}
}}
"""
    return f'''import "secp256k1_lib.svl"

module modmul_bench {{
{MONT_FUNCTION}
{body}
'''


def make_loop_src(n: int) -> str:
    body = f"""  func main() type int {{
    let a: int = zeros(16)
    let b: int = zeros(16)
    let p: int = zeros(16)
    let out: int = zeros(16)
{set_limbs("p", core.int_to_limbs(P))}
{set_limbs("a", core.int_to_limbs(P // 2))}
{set_limbs("b", core.int_to_limbs(P // 3))}
    let i: int = 0
    let sum: int = 0
    while i < {n} {{
      a[0] = (a[0] + 1) & 65535
      b[0] = (b[0] + 1) & 65535
      sum = (sum + a[0]) & 65535
      i += 1
    }}
    print_int(out[0])
    print(" ")
    print_int(sum)
    print("\\n")
    free(a)
    free(b)
    free(p)
    free(out)
    return 0
  }}
}}
"""
    return f'''import "secp256k1_lib.svl"

module modmul_bench {{
{body}
'''


def run_compiled(src: str):
    wat = compile_file_to_wasm(src, base_dir=str(REPO / "examples"))
    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    store = wasmtime.Store(engine)
    linker = wasmtime.Linker(engine)
    i32 = wasmtime.ValType.i32()
    outb = bytearray()
    memory = {}

    def read_mem(ptr, n):
        mem = memory.get("m")
        if mem is None or ptr < 0 or n < 0:
            return b""
        return bytes(mem.read(store, ptr, ptr + n))

    linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []),
                       lambda p, n: outb.extend(read_mem(p, n)))
    linker.define_func("env", "print_int", wasmtime.FuncType([i32], []),
                       lambda v: outb.extend(str(v).encode()))
    linker.define_func("env", "putc", wasmtime.FuncType([i32], []),
                       lambda c: outb.append(c & 0xFF))
    linker.define_func("env", "read_key", wasmtime.FuncType([], [i32]), lambda: -1)
    linker.define_func("env", "clear", wasmtime.FuncType([], []), lambda: None)
    linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]), lambda n: 1 << 20)
    linker.define_func("env", "iterator_next", wasmtime.FuncType([i32], [i32]), lambda h: 0)
    linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]), lambda x: x)

    inst = linker.instantiate(store, module)
    exports = inst.exports(store)
    names = [e.name for e in module.exports]
    if "memory" in names:
        memory["m"] = exports["memory"]
    entry = next(n for n in names if n.endswith("_main"))

    def run():
        outb.clear()
        exports[entry](store)
        return outb.decode()

    return run


def expected_last_sum(n: int, method: str):
    """Simulate the operand sequence and return (last low16, checksum)."""
    a_lim = core.int_to_limbs(P // 2)
    b_lim = core.int_to_limbs(P // 3)
    a0, b0 = a_lim[0], b_lim[0]
    total = 0
    last = 0
    for _ in range(n):
        aa = 0
        for j in range(15, -1, -1):
            v = a0 if j == 0 else a_lim[j]
            aa = (aa << 16) | v
        bb = 0
        for j in range(15, -1, -1):
            v = b0 if j == 0 else b_lim[j]
            bb = (bb << 16) | v
        if method == "mont":
            last = (aa * bb) % P * INV_R % P
        else:
            last = (aa * bb) % P
        total = (total + (last & 0xFFFF)) & 0xFFFF
        a0 = (a0 + 1) & 0xFFFF
        b0 = (b0 + 1) & 0xFFFF
    return last & 0xFFFF, total


def bench(run, n_timed=N_TIMED):
    run()  # warm-up
    times = []
    last = None
    for _ in range(n_timed):
        t0 = time.perf_counter()
        text = run()
        times.append(time.perf_counter() - t0)
        last = text
    return statistics.median(times), last


def main() -> int:
    methods = {
        "naive": "mod_mul_generic(a, b, p, out)",
        "mont": "mod_mul_mont(a, b, p, out, 13617)",
        "fast": "mod_mul_fast(a, b, p, out)",
    }
    results = {}
    for name, call in methods.items():
        src = make_src(call, N)
        run = run_compiled(src)
        med, last = bench(run)
        low, checksum = map(int, last.strip().split())
        exp_low, exp_sum = expected_last_sum(N, name)
        ok = (low == exp_low and checksum == exp_sum)
        results[name] = (med, ok, last.strip())
        print(f"{name:6s} median={med:.4f}s checksum_ok={ok} out={last.strip()}", flush=True)

    loop_run = run_compiled(make_loop_src(N))
    med_loop, last_loop = bench(loop_run)
    results["loop"] = (med_loop, True, last_loop.strip())
    print(f"{'loop':6s} median={med_loop:.4f}s (baseline)", flush=True)

    med_naive = results["naive"][0]
    med_fast = results["fast"][0]
    med_mont = results["mont"][0]
    print()
    print(f"{'method':8s} {'median_s':>10s} {'us_per_call':>12s} {'vs_naive':>10s} {'vs_fast':>10s}")
    for name in ("naive", "mont", "fast", "loop"):
        med = results[name][0]
        if name == "loop":
            print(f"{name:8s} {med:10.4f} {med / N * 1e6:12.3f} {'baseline':>10s} {'baseline':>10s}")
            continue
        vs_naive = med_naive / med if med else float("inf")
        vs_fast = med_fast / med if med else float("inf")
        print(f"{name:8s} {med:10.4f} {med / N * 1e6:12.3f} {vs_naive:9.2f}x {vs_fast:9.2f}x")
    print()
    print(f"fast vs naive: {med_naive / med_fast:.2f}x")
    print(f"fast vs mont:  {med_mont / med_fast:.2f}x")
    print(f"mont vs naive: {med_naive / med_mont:.2f}x")
    if not all(results[name][1] for name in methods):
        print("CHECKSUM MISMATCH")
        return 1
    print("RESULT OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())