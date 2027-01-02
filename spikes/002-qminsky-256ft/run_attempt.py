#!/usr/bin/env python3
"""Spike 002: 256-bit qminsky inversion attempt with a 5-replica TMR counter.

The qminsky register is a 16-limb (256-bit) counter.  Five copies are
decremented independently; a bit-wise 3-of-5 majority writes the logical
counter.  The logical counter is the 256-bit scalar d passed to the SVL
secp256k1 scalar_mul.  Injected faults land in one or two replicas and are
corrected by the majority before the EC test.

Targets are full 256-bit scalars near the group order: d = N - 50 and
d = N - 12345.  The search distance is small; this is a width/FT control,
not a random 256-bit key recovery.  A random 256-bit target is not found
in a bounded window, and that is the expected negative result.

Run: python3 spikes/002-qminsky-256ft/run_attempt.py
"""
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
EXAMPLES = REPO / "examples"
sys.path.insert(0, str(EXAMPLES))
sys.path.insert(0, str(REPO))

import wasmtime  # noqa: E402

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402
import secp256k1_core_harness as core  # noqa: E402

P = core.P
N = core.N
G = core.G


def limbs_lit(limbs):
    return "[" + ", ".join(str(x) for x in limbs) + "]"


TEMPLATE = r'''import "secp256k1_lib.svl"

module qminsky_256_ft {
  func maj5(a: int, b: int, c: int, d: int, e: int) type int {
    let s: int = 0
    let bit: int = 0
    while bit < 16 {
      let x: int = (a >> bit) & 1
      let y: int = (b >> bit) & 1
      let z: int = (c >> bit) & 1
      let u: int = (d >> bit) & 1
      let v: int = (e >> bit) & 1
      if (x + y + z + u + v) >= 3 then { s = s | (1 << bit) } else { }
      bit += 1
    }
    return s
  }

  func vote16(c0: int, c1: int, c2: int, c3: int, c4: int, out: int) type void {
    let i: int = 0
    while i < 16 {
      out[i] = maj5(c0[i], c1[i], c2[i], c3[i], c4[i])
      i += 1
    }
  }

  func dec16(c: int) type void {
    let borrow: int = 1
    let i: int = 0
    while i < 16 && borrow == 1 {
      if c[i] == 0 then {
        c[i] = 65535
        borrow = 1
      } else {
        c[i] = c[i] - 1
        borrow = 0
      }
      i += 1
    }
  }

  func print16(a: int) type void {
    let i: int = 0
    while i < 16 {
      print_int(a[i])
      print(" ")
      i += 1
    }
    print("\n")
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

    let c0: int = zeros(16)
    let c1: int = zeros(16)
    let c2: int = zeros(16)
    let c3: int = zeros(16)
    let c4: int = zeros(16)
__INIT__
    let ctr: int = zeros(16)
    let attempts: int = 0
    let found: int = 0

    while (attempts < __BOUND__) && (found == 0) {
      attempts += 1
      dec16(c0)
      dec16(c1)
      dec16(c2)
      dec16(c3)
      dec16(c4)
__FAULTS__
      vote16(c0, c1, c2, c3, c4, ctr)
      scalar_mul(ctr, gx, gy, px, py, pz, p)
      to_affine(px, py, pz, ax, ay, p, exp)
      if (cmp16(ax, qx) == 0) && (cmp16(ay, qy) == 0) then {
        found = 1
      } else { }
    }

    if found == 1 then {
      print("FOUND\n")
      print_int(attempts)
      print("\n")
      print16(ctr)
    } else {
      print("NOT FOUND\n")
      print_int(attempts)
      print("\n")
    }
    return 0
  }
}
'''


def init_blocks(limbs):
    out = []
    for r in range(5):
        for i, v in enumerate(limbs):
            out.append(f"    c{r}[{i}] = {v}")
    return "\n".join(out)


def fault_stmts(faults):
    """Independent injection statements, each enabled at its iteration."""
    out = []
    for repl, limb, bit, iter_no in faults:
        out.append(
            f"      if (attempts == {iter_no}) && ({repl} == {repl}) then "
            f"{{ c{repl}[{limb}] = c{repl}[{limb}] ^ {bit} }} else {{ }}"
        )
    return "\n".join(out)


def make_src(target_d, bound, faults=None):
    if faults is None:
        faults = []
    qx, qy = core.public_key(target_d)
    init = init_blocks(core.int_to_limbs(N - 1))
    faults_src = fault_stmts(faults)
    src = TEMPLATE
    src = src.replace("__P__", limbs_lit(core.int_to_limbs(P)))
    src = src.replace("__GX__", limbs_lit(core.int_to_limbs(G[0])))
    src = src.replace("__GY__", limbs_lit(core.int_to_limbs(G[1])))
    src = src.replace("__QX__", limbs_lit(core.int_to_limbs(qx)))
    src = src.replace("__QY__", limbs_lit(core.int_to_limbs(qy)))
    src = src.replace("__INIT__", init)
    src = src.replace("__BOUND__", str(bound))
    src = src.replace("__FAULTS__", faults_src)
    # px/py/pz/ax/ay are declared by the secp256k1_lib? No: the caller must
    # declare them.  Insert before the loop.
    decls = (
        "    let px: int = zeros(16)\n"
        "    let py: int = zeros(16)\n"
        "    let pz: int = zeros(16)\n"
        "    let ax: int = zeros(16)\n"
        "    let ay: int = zeros(16)\n"
    )
    src = src.replace("    let ctr: int = zeros(16)", decls + "    let ctr: int = zeros(16)")
    return src


def run_svl(src, name):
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


def parse(out):
    lines = [ln for ln in out.strip().splitlines() if ln]
    if not lines:
        return None
    status = lines[0].strip()
    attempts = int(lines[1].strip()) if len(lines) > 1 else None
    limbs = None
    if len(lines) > 2:
        limbs = [int(x) for x in lines[2].split()]
    return status, attempts, limbs


def run_case(label, d, bound, faults, name):
    src = make_src(d, bound, faults)
    t = time.perf_counter()
    out, rv = run_svl(src, name)
    dt = time.perf_counter() - t
    parsed = parse(out)
    expected = core.int_to_limbs(d)
    ok = bool(parsed and parsed[0] == "FOUND" and parsed[2] == expected)
    return {
        "label": label,
        "d": d,
        "d_distance": N - d,
        "bound": bound,
        "faults": faults,
        "status": parsed[0] if parsed else None,
        "attempts": parsed[1] if parsed else None,
        "limbs_match": bool(parsed and parsed[2] == expected),
        "ok": ok,
        "seconds": dt,
        "return": rv,
        "raw": out.strip(),
    }


def main():
    d_small = N - 50
    d_big = N - 12345
    cases = [
        ("no-fault small", d_small, 100, []),
        ("1-fault small", d_small, 100, [(1, 7, 3, 25)]),
        ("2-fault small", d_small, 100, [(1, 7, 1, 25), (2, 7, 1, 25)]),
        ("3-fault small", d_small, 100, [(1, 7, 1, 25), (2, 7, 1, 25), (3, 7, 1, 25)]),
        ("no-fault big", d_big, 20000, []),
        ("2-fault big", d_big, 20000, [(1, 7, 1, 6000), (2, 7, 1, 6000)]),
    ]
    for label, d, bound, faults in cases:
        res = run_case(label, d, bound, faults, f"probe_{label.replace(' ', '_')}.svl")
        print(f"--- {label}: d=N-{res['d_distance']} bound={bound} faults={faults} "
              f"status={res['status']} attempts={res['attempts']} "
              f"limbs_match={res['limbs_match']} ok={res['ok']} time={res['seconds']:.2f}s")
        print(res["raw"])
    print()


if __name__ == "__main__":
    main()