#!/usr/bin/env python3
"""Build the two SVL kernels the QMinSky OS page loads.

The page fetches these as static WebAssembly:

  site/qminsky_qsim_batch.wasm   from examples/qminsky_qsim_batch.svl
  site/qminsky_grover256.wasm    from product/qmesh_studio/qminsky_grover256.svl

Both are compiled through the SVL verification gate with every function
exported, then converted with Wasmtime.  Rebuilding is deterministic: the
checked-in .wasm files are byte-identical to a fresh compile (verified by
make verify-kernels).

Usage:
    python3 build_kernels.py [--check]
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

import wasmtime

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]  # svl/
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

KERNELS = [
    # (source, destination, required exports)
    (REPO / "examples/qminsky_qsim_batch.svl", HERE / "site/qminsky_qsim_batch.wasm",
     {"qminsky_qsim_batch_qsim_batch"}),
    (HERE / "qminsky_grover256.svl", HERE / "site/qminsky_grover256.wasm",
     {"grover_os_grover"}),
    # many-body control-plane register (Ry layer + CNOT ring, state carry)
    (REPO / "examples/qminsky_qsim_many.svl", HERE / "site/qminsky_qmany.wasm",
     {"qminsky_qmany_evolve"}),
    # gate layer for protocols (H, X, Z, CNOT(i,j))
    (REPO / "examples/qminsky_gates.svl", HERE / "site/qminsky_gates.wasm",
     {"qminsky_gates_h", "qminsky_gates_cnot", "qminsky_gates_x",
      "qminsky_gates_z", "qminsky_gates_init0"}),
    # workgroup identity/connection database (records, authorization, snapshots)
    (HERE / "wg_core.svl", HERE / "site/wg_core.wasm",
     {"wg_core_wg_new", "wg_core_wg_create_user", "wg_core_wg_create_workgroup",
      "wg_core_wg_request", "wg_core_wg_rejoin", "wg_core_wg_approve", "wg_core_wg_reject",
      "wg_core_wg_revoke", "wg_core_wg_set_role", "wg_core_wg_add_member",
      "wg_core_wg_role_in", "wg_core_wg_members", "wg_core_wg_pending_for",
      "wg_core_wg_workgroups_for", "wg_core_wg_connection_get",
      "wg_core_wg_user_get", "wg_core_wg_workgroup_get",
      "wg_core_wg_user_by_auth", "wg_core_wg_workgroups_all",
      "wg_core_wg_connections_for", "wg_core_wg_save", "wg_core_wg_load",
      "wg_core_wg_new"}),
]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true",
                    help="rebuild and compare with the checked-in .wasm without writing")
    args = ap.parse_args()

    failures = 0
    for source, out, required in KERNELS:
        if not source.exists():
            print(f"MISSING SOURCE {source}")
            failures += 1
            continue
        wat = compile_file_to_wasm(source.read_text(), base_dir=str(source.parent), export_all=True)
        wasm = bytes(wasmtime.wat2wasm(wat))
        missing = required - set(_exports(wasm))
        if missing:
            print(f"EXPORT MISSING {out.name}: {sorted(missing)}")
            failures += 1
            continue
        if args.check:
            shipped = out.read_bytes() if out.exists() else b""
            same = shipped == wasm
            print(f"{'OK ' if same else 'DRIFT'} {out.name}  sha256={sha256(wasm)[:16]}  "
                  f"{len(wasm)}B  shipped={'yes' if shipped else 'no'}")
            if not same:
                failures += 1
        else:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(wasm)
            print(f"BUILD OK {source.relative_to(REPO)} -> {out} ({len(wasm)}B) sha256={sha256(wasm)[:16]}")
    return 1 if failures else 0


def _exports(wasm: bytes) -> set[str]:
    import wasmtime

    mod = wasmtime.Module(wasmtime.Engine(), wasm)
    return {e.name for e in mod.exports}


if __name__ == "__main__":
    raise SystemExit(main())