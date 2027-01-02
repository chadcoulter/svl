"""Regression tests for chunk/pair parallel SVL quantum kernels.

The pair path is the default: it packs only the two amplitudes of each gate
pair into a worker, so it works for every qubit without a host-side boundary
pass. The chunk path is retained as a fallback and its boundary pass is
covered explicitly.
"""
import sys
from pathlib import Path

import numpy as np
import pytest
import wasmtime

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "examples"))

import qsim_parallel as qp  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SVL = ROOT / "examples" / "qsim_parallel.svl"


def _module_and_engine():
    wat = compile_file_to_wasm(SVL.read_text(), base_dir=str(SVL.parent), export_all=True)
    engine = wasmtime.Engine()
    return wasmtime.Module(engine, wasmtime.wat2wasm(wat)), engine


def _gates(n):
    # Includes low, middle, and high qubits, and a CNOT whose control is set.
    return [
        ("h", 0),
        ("cx", 0, 1),
        ("h", n - 1),
        ("cx", max(0, n - 2), n - 1),
        ("h", n // 2),
    ]


def _apply_ref_float(state, gates):
    state = state.astype(np.float32, copy=True)
    h = np.float32(2.0 ** -0.5)
    for gate in gates:
        if gate[0] == "h":
            q = gate[1]
            step = 1 << q
            for i in range(state.size):
                j = i ^ step
                if i < j:
                    a, b = state[i], state[j]
                    state[i] = (a + b) * h
                    state[j] = (a - b) * h
        else:
            ctrl, targ = gate[1], gate[2]
            cstep, tstep = 1 << ctrl, 1 << targ
            for i in range(state.size):
                j = i ^ tstep
                if i < j and (i & cstep):
                    state[i], state[j] = state[j], state[i]
    return state


def _apply_ref_complex(state, gates):
    state = state.astype(np.complex64, copy=True)
    h = np.complex64(2.0 ** -0.5)
    for gate in gates:
        if gate[0] == "h":
            q = gate[1]
            step = 1 << q
            for i in range(state.size):
                j = i ^ step
                if i < j:
                    a, b = state[i], state[j]
                    state[i] = (a + b) * h
                    state[j] = (a - b) * h
        else:
            ctrl, targ = gate[1], gate[2]
            cstep, tstep = 1 << ctrl, 1 << targ
            for i in range(state.size):
                j = i ^ tstep
                if i < j and (i & cstep):
                    state[i], state[j] = state[j], state[i]
    return state


def _to_flat_complex(z):
    flat = np.empty(2 * z.size, dtype=np.float32)
    flat[0::2] = z.real
    flat[1::2] = z.imag
    return flat


def _from_flat_complex(flat):
    return (flat[0::2].astype(np.complex64) + 1j * flat[1::2]).astype(np.complex64)


def _run(data, gates, workers, pool, complex64):
    out = data.copy()
    for gate in gates:
        if gate[0] == "h":
            out = qp.run_parallel_pairs(out, "h", gate[1], workers, pool,
                                       complex64=complex64)
        else:
            out = qp.run_parallel_pairs(out, "cx", (gate[1], gate[2]), workers,
                                        pool, complex64=complex64)
    return out


@pytest.mark.parametrize("n", [8, 10, 12])
def test_float_pair_path_matches_reference(n, monkeypatch):
    module, engine = _module_and_engine()
    rng = np.random.default_rng(100 + n)
    z = rng.normal(size=1 << n).astype(np.float32)
    z /= np.linalg.norm(z)
    gates = _gates(n)
    expected = _apply_ref_float(z, gates)
    for workers in (2, 4):
        pool = qp.WorkerPool(module, engine, workers)
        got = _run(z, gates, workers, pool, complex64=False)
        np.testing.assert_allclose(got, expected, rtol=2e-5, atol=1e-6)


@pytest.mark.parametrize("n", [8, 10, 12])
def test_complex64_pair_path_matches_reference(n):
    module, engine = _module_and_engine()
    rng = np.random.default_rng(200 + n)
    z = (rng.normal(size=1 << n) + 1j * rng.normal(size=1 << n)).astype(np.complex64)
    z /= np.linalg.norm(z)
    gates = _gates(n)
    expected = _apply_ref_complex(z, gates)
    flat = _to_flat_complex(z)
    for workers in (2, 4):
        pool = qp.WorkerPool(module, engine, workers)
        got_flat = _run(flat, gates, workers, pool, complex64=True)
        got = _from_flat_complex(got_flat)
        np.testing.assert_allclose(got, expected, rtol=2e-5, atol=1e-6)


@pytest.mark.parametrize("complex64", [False, True])
def test_chunk_boundary_pass_matches_reference(complex64):
    module, engine = _module_and_engine()
    n = 12
    rng = np.random.default_rng(300)
    if complex64:
        z = (rng.normal(size=1 << n) + 1j * rng.normal(size=1 << n)).astype(np.complex64)
        z /= np.linalg.norm(z)
        data = _to_flat_complex(z)
        expected = _apply_ref_complex(z, _gates(n))
    else:
        z = rng.normal(size=1 << n).astype(np.float32)
        z /= np.linalg.norm(z)
        data = z
        expected = _apply_ref_float(z, _gates(n))

    # High-qubit gates force many pairs across chunk boundaries.
    gates = _gates(n)
    for workers in (2, 4):
        pool = qp.WorkerPool(module, engine, workers)
        out = data.copy()
        for gate in gates:
            if gate[0] == "h":
                out = qp.run_parallel(out, "h", gate[1], workers, pool,
                                      complex64=complex64)
            else:
                out = qp.run_parallel(out, "cx", (gate[1], gate[2]), workers, pool,
                                      complex64=complex64)
        if complex64:
            out = _from_flat_complex(out)
        np.testing.assert_allclose(out, expected, rtol=2e-5, atol=1e-6)


def test_pair_and_chunk_paths_agree():
    module, engine = _module_and_engine()
    n = 12
    rng = np.random.default_rng(400)
    z = rng.normal(size=1 << n).astype(np.float32)
    z /= np.linalg.norm(z)
    gates = _gates(n)
    pool_pair = qp.WorkerPool(module, engine, 4)
    pool_chunk = qp.WorkerPool(module, engine, 4)
    pair = _run(z, gates, 4, pool_pair, complex64=False)
    chunk = z.copy()
    for gate in gates:
        if gate[0] == "h":
            chunk = qp.run_parallel(chunk, "h", gate[1], 4, pool_chunk)
        else:
            chunk = qp.run_parallel(chunk, "cx", (gate[1], gate[2]), 4, pool_chunk)
    np.testing.assert_allclose(pair, chunk, rtol=2e-6, atol=1e-6)


@pytest.mark.parametrize("n", [10, 12])
def test_auto_gate_selection_matches_reference(n):
    module, engine = _module_and_engine()
    rng = np.random.default_rng(500 + n)
    z = rng.normal(size=1 << n).astype(np.float32)
    z /= np.linalg.norm(z)
    gates = _gates(n)
    expected = _apply_ref_float(z, gates)
    pool = qp.WorkerPool(module, engine, 4)
    out = z.copy()
    for gate in gates:
        param = gate[1] if gate[0] == "h" else (gate[1], gate[2])
        out = qp.run_gate(out, gate[0], param, 4, pool)
    np.testing.assert_allclose(out, expected, rtol=2e-5, atol=1e-6)


@pytest.mark.parametrize("n", [10, 12])
def test_auto_complex_gate_selection_matches_reference(n):
    module, engine = _module_and_engine()
    rng = np.random.default_rng(600 + n)
    z = (rng.normal(size=1 << n) + 1j * rng.normal(size=1 << n)).astype(np.complex64)
    z /= np.linalg.norm(z)
    gates = _gates(n)
    expected = _apply_ref_complex(z, gates)
    flat = _to_flat_complex(z)
    pool = qp.WorkerPool(module, engine, 4)
    out = flat.copy()
    for gate in gates:
        param = gate[1] if gate[0] == "h" else (gate[1], gate[2])
        out = qp.run_gate(out, gate[0], param, 4, pool, complex64=True)
    got = _from_flat_complex(out)
    np.testing.assert_allclose(got, expected, rtol=2e-5, atol=1e-6)