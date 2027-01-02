#!/usr/bin/env python3
"""Verify the compiled MZI studio wasm against the independent mesh models.

This is the build/browser gate.  It loads the real wasm module, calls the
exported ``qmesh_studio_table4`` and ``qmesh_studio_qsim4`` kernels for
every preset and every one-photon input basis, and compares the full 4x4
matrices to:

* ``mesh_int``  -- the integer Q10000 table model (must match the table
  kernel exactly, including SVL's truncating division);
* ``mesh_real`` -- the exact real mesh at the table indices (the qsim
  kernel must match to f32 precision);
* the preset's exact real target at the six synthesis angles.

It also checks the identity kernel, every index/angle range, and a negative
control: a perturbed index must change the table output, so a passing
harness cannot be vacuous.

Run:
    python3 product/qmesh_studio/verify.py [--wasm path] [--json]
"""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
PRODUCT = HERE.parent
REPO = HERE.parents[1]  # svl/
TOOLS = REPO / "tools"
for p in (str(REPO), str(TOOLS)):
    if p not in sys.path:
        sys.path.insert(0, p)

import mesh_synth as ms  # pyright: ignore[reportMissingImports]
import wasmtime  # noqa: E402

Q = 10000
TABLES_129 = ms.load_tables()
TABLES_2PI = ms.load_tables_2pi()
PI = math.pi
# The module's internal allocator owns the low memory.  Keep host buffers
# in the last page, well above any realistic heap high-water mark.
TABLE_BUF = 0x0F0000
QSIM_BUF = 0x0F0400
MEMORY_PAGES = 16


def read_i32(mem, store, base: int, n: int) -> list[int]:
    raw = mem.read(store, base + 4, base + 4 + 4 * n)
    return list(struct.unpack(f"<{n}i", raw))


def read_f32(mem, store, base: int, n: int) -> np.ndarray:
    raw = mem.read(store, base + 4, base + 4 + 4 * n)
    return np.frombuffer(raw, dtype="<f4").copy()


def write_i32(mem, store, base: int, values: list[int]) -> None:
    mem.write(store, struct.pack("<i", len(values)), base)
    mem.write(store, b"".join(struct.pack("<i", int(v)) for v in values), base + 4)


def write_f32(mem, store, base: int, values: list[float]) -> None:
    mem.write(store, struct.pack("<i", len(values)), base)
    mem.write(store, np.asarray(values, dtype="<f4").tobytes(), base + 4)


def load_wasm(wasm_path: Path):
    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, wasm_path.read_bytes())
    store = wasmtime.Store(engine)

    def cos_t(t: int) -> float:
        return math.cos(PI * int(t) / 128.0)

    def sin_t(t: int) -> float:
        return math.sin(PI * int(t) / 128.0)

    linker = wasmtime.Linker(engine)
    f32 = wasmtime.ValType.f32()
    i32 = wasmtime.ValType.i32()
    linker.define_func("env", "cos_t", wasmtime.FuncType([i32], [f32]), cos_t)
    linker.define_func("env", "sin_t", wasmtime.FuncType([i32], [f32]), sin_t)
    instance = linker.instantiate(store, module)
    exports = instance.exports(store)
    mem = exports["memory"]
    if mem.size(store) < MEMORY_PAGES:
        raise AssertionError(f"wasm memory is only {mem.size(store)} pages")
    return store, exports, mem


def call_table(exports, mem, store, indices: list[int]) -> np.ndarray:
    write_i32(mem, store, TABLE_BUF, [10000, 0, 0, 0])
    exports["qmesh_studio_table4"](store, TABLE_BUF, *indices)
    cols = []
    for b in range(4):
        # Re-run per basis: table4 mutates the buffer in place.
        write_i32(mem, store, TABLE_BUF, [10000 if k == b else 0 for k in range(4)])
        exports["qmesh_studio_table4"](store, TABLE_BUF, *indices)
        cols.append(read_i32(mem, store, TABLE_BUF, 4))
    # columns are output vectors for input basis b; matrix rows = output
    return np.array(cols, dtype=np.float64).T / Q


def call_qsim(exports, mem, store, indices: list[int]) -> np.ndarray:
    cols = []
    for b in range(4):
        state = [0.0] * 16
        state[1 << b] = 1.0
        write_f32(mem, store, QSIM_BUF, state)
        exports["qmesh_studio_qsim4"](store, QSIM_BUF, *indices)
        amps = read_f32(mem, store, QSIM_BUF, 16)
        cols.append(amps[[1, 2, 4, 8]])
    return np.array(cols, dtype=np.float64).T


def mesh_from_table(indices: list[int]) -> np.ndarray:
    return ms.mesh_int(indices, *TABLES_129) / Q


def mesh_from_indices(indices: list[int]) -> np.ndarray:
    return ms.mesh_real([t * PI / 128.0 for t in indices])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--wasm", default=str(HERE / "site" / "qmesh_studio.wasm"))
    ap.add_argument("--presets", default=str(HERE / "site" / "presets.json"))
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    wasm_path = Path(args.wasm)
    if not wasm_path.exists():
        print(f"missing wasm: {wasm_path}\nrun build.py first", file=sys.stderr)
        return 2
    doc = json.loads(Path(args.presets).read_text())
    presets = doc["presets"]
    store, exports, mem = load_wasm(wasm_path)

    # Identity is a separate, explicit check: all-zero indices must be I.
    ident_table = call_table(exports, mem, store, [0, 0, 0, 0, 0, 0])
    ident_qsim = call_qsim(exports, mem, store, [0, 0, 0, 0, 0, 0])
    ident_target = np.eye(4)
    if np.max(np.abs(ident_table - ident_target)) > 1e-12:
        raise AssertionError(f"identity table kernel failed: {ident_table}")
    if np.max(np.abs(ident_qsim - ident_target)) > 1e-12:
        raise AssertionError(f"identity qsim kernel failed: {ident_qsim}")

    rows = []
    failures: list[str] = []
    for p in presets:
        indices = [int(x) for x in p["indices"]]
        target = np.array(p["target"], dtype=np.float64)
        angles = [float(x) for x in p["angles"]]
        if len(indices) != 6 or any(t < 0 or t > 128 for t in indices):
            failures.append(f"{p['id']}: indices out of 0..128: {indices}")
        if any(a < -1e-12 or a > PI + 1e-12 for a in angles):
            failures.append(f"{p['id']}: angle outside 0..pi: {angles}")

        # The target must be the exact real mesh at the six synthesis angles.
        target_check = ms.mesh_real(angles)
        target_repro = float(np.max(np.abs(target_check - target)))

        table = call_table(exports, mem, store, indices)
        qsim = call_qsim(exports, mem, store, indices)

        table_model = mesh_from_table(indices)
        qsim_model = mesh_from_indices(indices)
        table_model_diff = float(np.max(np.abs(table - table_model)))
        qsim_model_diff = float(np.max(np.abs(qsim - qsim_model)))
        table_target_err = float(np.max(np.abs(table - target)))
        qsim_target_err = float(np.max(np.abs(qsim - target)))
        fp_err = float(np.max(np.abs(table - qsim)))
        table_unit = float(np.max(np.abs(table.T @ table - np.eye(4))))
        qsim_unit = float(np.max(np.abs(qsim.T @ qsim - np.eye(4))))

        # The table kernel is the integer model, bit-for-bit in Q10000 units.
        if table_model_diff > 1e-12:
            failures.append(
                f"{p['id']}: table kernel differs from mesh_int by {table_model_diff:.3e}"
            )
        # The qsim kernel is ideal f32 at the table indices.
        if qsim_model_diff > 2e-6:
            failures.append(
                f"{p['id']}: qsim kernel differs from mesh_real(indices) by {qsim_model_diff:.3e}"
            )
        if target_repro > 1e-10:
            failures.append(f"{p['id']}: target != mesh_real(angles) by {target_repro:.3e}")
        if table_target_err > 0.02:
            failures.append(f"{p['id']}: table error {table_target_err:.4f} exceeds 0.02")
        if fp_err > 5e-4:
            failures.append(f"{p['id']}: table-qsim fixed-point error {fp_err:.4f} too large")
        if table_unit > 2e-3 or qsim_unit > 1e-6:
            failures.append(f"{p['id']}: unitarity violation {table_unit:.3e}/{qsim_unit:.3e}")

        rows.append(
            {
                "id": p["id"],
                "label": p["label"],
                "indices": indices,
                "table_err": table_target_err,
                "qsim_err": qsim_target_err,
                "fp_err": fp_err,
                "table_model_diff": table_model_diff,
                "qsim_model_diff": qsim_model_diff,
                "target_repro": target_repro,
                "table_unitarity": table_unit,
                "qsim_unitarity": qsim_unit,
            }
        )

    # Negative control: perturb one table index and confirm the kernel output
    # actually changes.  A harness that ignores its inputs would pass otherwise.
    base = call_table(exports, mem, store, [32, 0, 0, 0, 0, 0])
    perturbed = call_table(exports, mem, store, [33, 0, 0, 0, 0, 0])
    if np.array_equal(base, perturbed):
        failures.append("negative control: perturbing t0 did not change the table output")

    if args.json:
        print(json.dumps({"ok": not failures, "presets": rows, "failures": failures}, indent=2))
    else:
        print(f"{'preset':10s} {'idx':24s} {'table-tgt':>10s} {'qsim-tgt':>10s} {'fixed':>9s} {'model d':>9s}")
        for r in rows:
            print(
                f"{r['id']:10s} {str(r['indices']):24s} "
                f"{r['table_err']:10.2e} {r['qsim_err']:10.2e} "
                f"{r['fp_err']:9.2e} {r['table_model_diff']:9.2e}"
            )
        print(f"identity: table maxdiff {np.max(np.abs(ident_table - np.eye(4))):.2e}, "
              f"qsim maxdiff {np.max(np.abs(ident_qsim - np.eye(4))):.2e}")
        print(f"negative control: perturbed index changes output: {not np.array_equal(base, perturbed)}")
        if failures:
            print("RESULT FAIL")
            for f in failures:
                print("  -", f)
            return 1
        print(f"RESULT OK ({len(rows)} presets, identity, negative control)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())