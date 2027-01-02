#!/usr/bin/env python3
"""Throwaway spike: can the qminsky SVL substrate host secp256k1 work?

This is not a production tool. It generates small SVL programs, compiles them
with the repo's SVL Wasm backend (import base_dir = examples/), runs them in
Wasmtime, and compares the output with the independent Python oracle.
"""
import os
import sys
from pathlib import Path

import wasmtime

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
EXAMPLES = REPO / "examples"
sys.path.insert(0, str(EXAMPLES))
sys.path.insert(0, str(REPO))

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

import secp256k1_core_harness as core  # noqa: E402


def run_svl(src, name="probe.svl"):
    path = HERE / name
    path.write_text(src)
    wat = compile_file_to_wasm(src, base_dir=str(EXAMPLES))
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

    linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []),
                       lambda p, n: out.extend(read_mem(p, n)))
    linker.define_func("env", "print_int", wasmtime.FuncType([i32], []),
                       lambda v: out.extend(str(v).encode()))
    linker.define_func("env", "putc", wasmtime.FuncType([i32], []),
                       lambda c: out.append(c & 0xFF))
    linker.define_func("env", "read_key", wasmtime.FuncType([], [i32]), lambda: -1)
    linker.define_func("env", "clear", wasmtime.FuncType([], []), lambda: None)
    linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]), lambda n: 1 << 20)
    linker.define_func("env", "iterator_next", wasmtime.FuncType([i32], [i32]), lambda h: 0)
    linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]), lambda x: x)

    instance = linker.instantiate(store, module)
    exports = instance.exports(store)
    names = [e.name for e in module.exports]
    if "memory" in names:
        memory["m"] = exports["memory"]
    entry = next((n for n in names if n.endswith("_main")), None)
    if entry is None:
        raise RuntimeError("no _main export")
    rv = exports[entry](store)
    return out.decode("utf-8", "replace"), rv


D_TO_Q = '''import "secp256k1_lib.svl"

module probe_d_to_q {
  func print16(a: int) type void {
    let i: int = 0
    while i < 16 {
      print_int(a[i])
      print(" ")
      i += 1
    }
    print("\\n")
  }

  func main() type int {
    let p: int = __P__
    let gx: int = __GX__
    let gy: int = __GY__
    let two: int = zeros(16)
    two[0] = 2
    let exp: int = zeros(16)
    sub16(p, two, exp)
    let d: int = __D__
    let px: int = zeros(16)
    let py: int = zeros(16)
    let pz: int = zeros(16)
    let ax: int = zeros(16)
    let ay: int = zeros(16)
    scalar_mul(d, gx, gy, px, py, pz, p)
    to_affine(px, py, pz, ax, ay, p, exp)
    print16(ax)
    print16(ay)
    return 0
  }
}
'''


Q_TO_D = '''import "secp256k1_lib.svl"

module probe_q_to_d {
  func inc(ctr: int, ctl: int, reg: int, n: int, bits: int) type int {
    let old: int = ctr[reg]
    let new: int = (old + 1) % n
    ctr[reg] = new
    if old == n - 1 then {
      let mask: int = (1 << bits) - 1
      ctl[reg] = (ctl[reg] + 1) & mask
    } else { }
    return new
  }

  func print16(a: int) type void {
    let i: int = 0
    while i < 16 {
      print_int(a[i])
      print(" ")
      i += 1
    }
    print("\\n")
  }

  func main() type int {
    let p: int = __P__
    let gx: int = __GX__
    let gy: int = __GY__
    let two: int = zeros(16)
    two[0] = 2
    let exp: int = zeros(16)
    sub16(p, two, exp)
    let qx: int = __QX__
    let qy: int = __QY__
    let d: int = __DSTART__
    let px: int = zeros(16)
    let py: int = zeros(16)
    let pz: int = zeros(16)
    let ax: int = zeros(16)
    let ay: int = zeros(16)
    let ctr: int = zeros(4)
    let ctl: int = zeros(4)
    let found: int = 0
    let attempts: int = 0
    while (ctl[0] == 0) && (ctr[0] < __B__) && (found == 0) {
      attempts += 1
      scalar_mul(d, gx, gy, px, py, pz, p)
      to_affine(px, py, pz, ax, ay, p, exp)
      if (cmp16(ax, qx) == 0) && (cmp16(ay, qy) == 0) then {
        found = 1
      } else { }
      if found == 0 then {
        let carry: int = 1
        let j: int = 0
        while j < 16 && carry == 1 {
          let v: int = d[j] + carry
          if v >= 65536 then {
            d[j] = v - 65536
            carry = 1
          } else {
            d[j] = v
            carry = 0
          }
          j += 1
        }
        inc(ctr, ctl, 0, __B__, 6)
      }
    }
    if found == 1 then {
      print("FOUND ")
      print_int(__START__ + ctr[0])
    } else {
      print("NOT FOUND")
    }
    print("\\nATTEMPTS ")
    print_int(attempts)
    print("\\n")
    return 0
  }
}
'''


def limbs_lit(limbs):
    return "[" + ", ".join(str(x) for x in limbs) + "]"


def q_to_d(target_d, bound, start=1):
    qx, qy = core.public_key(target_d)
    src = Q_TO_D.replace("__P__", limbs_lit(core.int_to_limbs(core.P)))
    src = src.replace("__GX__", limbs_lit(core.int_to_limbs(core.G[0])))
    src = src.replace("__GY__", limbs_lit(core.int_to_limbs(core.G[1])))
    src = src.replace("__QX__", limbs_lit(core.int_to_limbs(qx)))
    src = src.replace("__QY__", limbs_lit(core.int_to_limbs(qy)))
    src = src.replace("__B__", str(bound))
    src = src.replace("__START__", str(start))
    src = src.replace("__DSTART__", limbs_lit(core.int_to_limbs(start)))
    import time
    t = time.perf_counter()
    out, rv = run_svl(src, f"probe_q_to_d_{target_d}_{bound}.svl")
    dt = time.perf_counter() - t
    print(f"target d={target_d} bound={bound} return={rv} time={dt:.2f}s")
    print(out.strip())
    return out, dt


def main():
    for i, d in enumerate((12345, core.D_RANDOM)):
        src = D_TO_Q.replace("__P__", limbs_lit(core.int_to_limbs(core.P)))
        src = src.replace("__GX__", limbs_lit(core.int_to_limbs(core.G[0])))
        src = src.replace("__GY__", limbs_lit(core.int_to_limbs(core.G[1])))
        src = src.replace("__D__", limbs_lit(core.int_to_limbs(d)))
        out, rv = run_svl(src, f"probe_d_to_q_{i}.svl")
        qx, qy = core.public_key(d)
        got = [list(map(int, line.split())) for line in out.strip().splitlines()]
        print(f"d->Q d={d} return={rv} match={len(got) == 2 and got[0] == core.int_to_limbs(qx) and got[1] == core.int_to_limbs(qy)}")
    print()
    q_to_d(13, 20)
    print()
    q_to_d(1, 1)
    print()
    q_to_d(16, 16)
    print()
    q_to_d(20, 20)
    print()
    q_to_d(17, 16)
    print()
    q_to_d(65535, 1, start=65535)
    print()
    q_to_d(65536, 2, start=65535)
    print()
    q_to_d(100, 16)
    print()
    q_to_d(100, 32)
    print()
    q_to_d(100, 64)
    print()
    q_to_d(core.D_RANDOM, 32)


if __name__ == "__main__":
    main()