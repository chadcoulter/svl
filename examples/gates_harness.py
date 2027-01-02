#!/usr/bin/env python3
"""Independent oracle for examples/qminsky_gates.svl.

Compiles the SVL gate kernel into a fresh instance per circuit, then:

  1. checks H|0> and a Bell pair against known amplitudes,
  2. runs random H/X/Z/CNOT circuits against a NumPy statevector,
  3. runs teleportation on the kernel itself (Bell pairs, Bell-basis
     rotation, host-side measurement + collapse, Pauli corrections) and
     compares the receiver with the payload,
  4. runs negative controls: a skipped correction and an extra X must both
     destroy the transferred state,
  5. checks the source qubits are definite after the Bell measurement.

Measurement is host-side on purpose: the kernel is unitary only, so the
harness samples from the marginal, collapses and renormalises the buffer,
exactly like site/qm_gates.js does in the browser.
"""

from __future__ import annotations

import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

import wasmtime  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SOURCE = os.path.join(HERE, "qminsky_gates.svl")
AMPS = 0x1000
PAGES = 4

_ENGINE = wasmtime.Engine()
_WAT = compile_file_to_wasm(open(SOURCE).read(), base_dir=HERE, export_all=True)
_MODULE = wasmtime.Module(_ENGINE, wasmtime.wat2wasm(_WAT))


class Circuit:
    """One kernel instance holding 2^bp f32 amplitudes at AMPS."""

    def __init__(self, bp: int) -> None:
        self.bp = bp
        self.n = 1 << bp
        self.store = wasmtime.Store(_ENGINE)
        inst = wasmtime.Linker(_ENGINE).instantiate(self.store, _MODULE)
        self.ex = inst.exports(self.store)
        self.mem = self.ex["memory"]
        pages = self.mem.data_len(self.store) // 65536
        if pages < PAGES:
            self.mem.grow(self.store, PAGES - pages)
        # [f32] slices carry their element count in the word before the data
        self.mem.write(self.store, self.n.to_bytes(4, "little", signed=True), AMPS)
        self.ex["qminsky_gates_init0"](self.store, AMPS, self.n)

    def apply(self, gates: list[tuple]) -> None:
        for g in gates:
            name, *args = g
            self.ex[f"qminsky_gates_{name}"](self.store, AMPS, self.n, *args)

    def state(self) -> np.ndarray:
        end = AMPS + 4 + 4 * self.n
        return np.frombuffer(self.mem.read(self.store, AMPS + 4, end), dtype=np.float32).copy()

    def set(self, arr: np.ndarray) -> None:
        self.mem.write(self.store, np.asarray(arr, dtype=np.float32).tobytes(), AMPS + 4)

    def measure(self, q: int, rng: np.random.Generator) -> int:
        st = self.state().astype(np.float64)
        idx = np.arange(self.n)
        p1 = float((st[((idx >> q) & 1) == 1] ** 2).sum())
        bit = 1 if rng.random() < p1 else 0
        st = np.where(((idx >> q) & 1) == bit, st, 0.0)
        st = st / (np.linalg.norm(st) or 1.0)
        self.set(st)
        return bit


def ref(state: np.ndarray, gates: list[tuple], bp: int) -> np.ndarray:
    st = np.array(state, dtype=np.float64)
    n = 1 << bp
    for g in gates:
        name, *args = g
        if name == "h":
            q = args[0]
            for i in range(n):
                j = i ^ (1 << q)
                if i < j:
                    a, b = st[i], st[j]
                    st[i] = (a + b) / math.sqrt(2)
                    st[j] = (a - b) / math.sqrt(2)
        elif name == "x":
            q = args[0]
            for i in range(n):
                j = i ^ (1 << q)
                if i < j:
                    st[i], st[j] = st[j], st[i]
        elif name == "z":
            q = args[0]
            for i in range(n):
                if (i >> q) & 1:
                    st[i] = -st[i]
        elif name == "cnot":
            c, t = args
            for i in range(n):
                if (i >> c) & 1 and not ((i >> t) & 1):
                    j = i ^ (1 << t)
                    st[i], st[j] = st[j], st[i]
        else:
            raise ValueError(name)
    return st


def teleport(k: int, payload: np.ndarray, rng: np.random.Generator,
             skip: bool = False, extra_x: bool = False):
    """Teleport a k-qubit payload through the kernel.

    Layout: payload 0..k-1, ancilla k..2k-1, receiver 2k..3k-1.
    Returns (receiver amplitudes, [(m, a)] bits, final state).
    """
    total = 3 * k
    c = Circuit(total)
    amps = np.zeros(1 << total, dtype=np.float32)
    amps[: payload.size] = payload
    c.set(amps)
    prep = []
    for i in range(k):
        prep += [("h", k + i), ("cnot", k + i, 2 * k + i)]
    for i in range(k):
        prep += [("cnot", i, k + i), ("h", i)]
    c.apply(prep)
    bits = []
    for i in range(k):
        m = c.measure(i, rng)
        a = c.measure(k + i, rng)
        bits.append((m, a))
    corr = []
    for i, (m, a) in enumerate(bits):
        if skip and i == 0:
            continue
        if m:
            corr.append(("z", 2 * k + i))
        if a:
            corr.append(("x", 2 * k + i))
    if extra_x:
        corr.append(("x", 2 * k))
    c.apply(corr)
    st = c.state()
    m_bits = sum(m << i for i, (m, a) in enumerate(bits))
    a_bits = sum(a << i for i, (m, a) in enumerate(bits))
    base = m_bits | (a_bits << k)
    recv = np.array([st[base | (r << (2 * k))] for r in range(1 << k)], dtype=np.float64)
    return recv, bits, st


def main() -> int:
    rng = np.random.default_rng(20261213)
    checks = 0
    failures = 0

    def check(name: str, ok: bool, detail: str = "") -> None:
        nonlocal checks, failures
        checks += 1
        if not ok:
            failures += 1
            print(f"FAIL {name}" + (f"  {detail}" if detail else ""))

    st = Circuit(1)
    st.apply([("h", 0)])
    check("H|0> = (|0>+|1>)/sqrt2",
          np.allclose(st.state(), [0.70710678, 0.70710678], atol=1e-6), str(st.state()))

    st = Circuit(2)
    st.apply([("h", 0), ("cnot", 0, 1)])
    check("Bell pair amplitudes",
          np.allclose(st.state(), [0.70710678, 0, 0, 0.70710678], atol=1e-6), str(st.state()))

    for trial in range(12):
        bp = 2 + trial % 5
        gates = []
        for _ in range(18):
            op = rng.integers(0, 4)
            if op == 0:
                gates.append(("h", int(rng.integers(0, bp))))
            elif op == 1:
                gates.append(("x", int(rng.integers(0, bp))))
            elif op == 2:
                gates.append(("z", int(rng.integers(0, bp))))
            else:
                c0, t = rng.integers(0, bp, 2)
                if c0 != t:
                    gates.append(("cnot", int(c0), int(t)))
        circ = Circuit(bp)
        circ.apply(gates)
        got = circ.state()
        oracle = ref(np.eye(1 << bp, dtype=np.float32)[0], gates, bp)
        diff = float(np.abs(got - oracle).max())
        norm = float(np.linalg.norm(got))
        check(f"random circuit n={bp} matches numpy", diff < 1e-6, f"maxdiff {diff:.2e}")
        check(f"random circuit n={bp} unit norm", abs(norm - 1.0) < 1e-5, f"norm {norm}")

    for trial in range(8):
        v = rng.normal(size=2)
        v = (v / np.linalg.norm(v)).astype(np.float32)
        recv, bits, _ = teleport(1, v, rng)
        fid = float(abs(np.dot(recv / np.linalg.norm(recv), v)))
        check(f"teleport 1q payload {trial} fidelity", fid > 1 - 1e-5, f"fid {fid:.6f}")

    ghz = np.zeros(8, dtype=np.float32)
    ghz[0] = ghz[7] = 1 / math.sqrt(2)
    recv, bits, _ = teleport(3, ghz, rng)
    fid = float(abs(np.dot(recv / np.linalg.norm(recv), ghz)))
    check("teleport 3q GHZ fidelity", fid > 1 - 1e-5, f"fid {fid:.6f}")

    v0 = np.array([1.0, 0.0], dtype=np.float32)
    recv, bits, _ = teleport(1, v0, rng, skip=True)
    fid = float(abs(np.dot(recv / np.linalg.norm(recv), v0)))
    check("skipped correction breaks teleport", fid < 0.9, f"fid {fid:.4f}")

    recv, bits, _ = teleport(1, v0, rng, extra_x=True)
    fid = float(abs(np.dot(recv / np.linalg.norm(recv), v0)))
    check("extra correction breaks teleport", fid < 0.1, f"fid {fid:.4f}")

    v = np.array([0.6, 0.8], dtype=np.float32)
    recv, bits, st = teleport(1, v, np.random.default_rng(7))
    m, a = bits[0]
    idx = np.arange(8)
    src_mass = float((st[((idx >> 0) & 1) == m] ** 2).sum())
    check("source collapses to one payload bit", abs(src_mass - 1.0) < 1e-5, f"mass {src_mass}")

    print(f"{checks - failures}/{checks} checks passed")
    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
