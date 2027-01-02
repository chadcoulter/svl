#!/usr/bin/env python3
"""Differential test suite for the npl SVL array library.

The SVL program is the deliverable; NumPy is only the oracle.  Every case is a
generated SVL function that builds its inputs with zeros_f64 + indexed stores,
calls one npl function, and returns either an array, an f64, or an i32.  The
harness compiles the library once, instantiates a fresh wasm module per case
(fresh linear memory, so an allocation leak cannot mask itself), reads the
returned buffer, and compares it with NumPy.

Run:
    python3 examples/np_svl/npl_test.py

Exit status is 0 only if every case passes, two full runs agree, the checker
catches a deliberately wrong expectation, and a deliberately broken library
source is rejected by the suite.
"""
from __future__ import annotations

import argparse
import ctypes
import math
import os
import struct
import sys
import time
import traceback
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional

import numpy as np
import wasmtime

np.seterr(divide="ignore", invalid="ignore")

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, REPO)
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_LIB = os.path.join(HERE, "npl.svl")


# --------------------------------------------------------------------- cases


@dataclass
class Case:
    name: str
    call: str
    expected: Any
    inputs: Dict[str, np.ndarray] = field(default_factory=dict)
    kind: str = "arr"           # arr | f64 | i32
    rtol: float = 1e-12
    atol: float = 1e-12
    note: str = ""
    result: Optional[str] = None  # for void calls: expression to return


def arr_case(name, inputs, call, expected, rtol=1e-12, atol=1e-12, note="", result=None):
    return Case(name, call, np.asarray(expected, dtype=np.float64).reshape(-1),
                inputs, "arr", rtol, atol, note, result)


def f64_case(name, inputs, call, expected, rtol=1e-12, atol=1e-12, note="", result=None):
    return Case(name, call, float(expected), inputs, "f64", rtol, atol, note, result)


def i32_case(name, inputs, call, expected, note=""):
    return Case(name, call, int(expected), inputs, "i32", 0.0, 0.0, note)


def _fmt(v: float) -> str:
    # Shortest round-trippable decimal; SVL's f64 literal parser accepts it.
    return repr(float(v))


def _init(name: str, a: np.ndarray) -> List[str]:
    a = np.asarray(a, dtype=np.float64).reshape(-1)
    lines = [f"let {name} = zeros_f64({a.size})"]
    for i, v in enumerate(a):
        lines.append(f"{name}[{i}] = {_fmt(v)}")
    return lines


def _slug(s: str) -> str:
    out = []
    for ch in s:
        out.append(ch if ch.isalnum() else "_")
    return "".join(out)


# ------------------------------------------------------------------ the suite


def build_cases() -> List[Case]:
    rng = np.random.default_rng(20261208)
    cases: List[Case] = []

    # ---- creation --------------------------------------------------------
    for n in (0, 1, 5, 100):
        cases.append(arr_case(f"zeros_{n}", {}, f"np_zeros({n})", np.zeros(n)))
        cases.append(arr_case(f"ones_{n}", {}, f"np_ones({n})", np.ones(n)))
    cases.append(arr_case("full_5", {}, "np_full(5, 2.5)", np.full(5, 2.5)))
    cases.append(arr_case("full_neg", {}, "np_full(3, -1.25)", np.full(3, -1.25)))
    cases.append(arr_case("full_0", {}, "np_full(0, -1.25)", np.zeros(0)))
    for start, stop, step in [
        (0.0, 1.0, 0.25), (5.0, 0.0, -1.0), (-2.0, 2.0, 0.5),
        (3.0, 3.0, 1.0), (1.5, 4.5, 0.75), (-2.0, 2.0, 0.5),
    ]:
        cases.append(arr_case(
            f"arange_{start}_{stop}_{step}", {},
            f"np_arange({start!r}, {stop!r}, {step!r})",
            np.arange(start, stop, step, dtype=np.float64),
        ))
    cases.append(arr_case("arange_1000", {}, "np_arange(0.0, 1000.0, 1.0)",
                         np.arange(1000, dtype=np.float64)))
    cases.append(arr_case("linspace_1001", {}, "np_linspace(0.0, 1.0, 1001)",
                         np.linspace(0.0, 1.0, 1001)))
    for start, stop, num in [
        (0.0, 10.0, 5), (5.0, 5.0, 1), (0.0, 1.0, 0), (0.0, 1.0, 1),
        (-1.0, 1.0, 7), (0.0, 1.0, 3), (2.0, -2.0, 9),
    ]:
        cases.append(arr_case(
            f"linspace_{start}_{stop}_{num}", {},
            f"np_linspace({start!r}, {stop!r}, {num})",
            np.linspace(start, stop, num, dtype=np.float64),
        ))

    # ---- elementwise binary ----------------------------------------------
    a = rng.normal(size=17)
    b = rng.normal(size=17)
    cases.append(arr_case("add_17", {"a": a, "b": b}, "np_add(a, b, 17)", a + b))
    cases.append(arr_case("sub_17", {"a": a, "b": b}, "np_sub(a, b, 17)", a - b))
    cases.append(arr_case("mul_17", {"a": a, "b": b}, "np_mul(a, b, 17)", a * b))
    cases.append(arr_case("div_17", {"a": a, "b": b}, "np_div(a, b, 17)", a / b))
    z = np.array([0.0, 0.0, 1.0, -1.0])
    w = np.array([0.0, 2.0, 0.0, -2.0])
    cases.append(arr_case("div_zero", {"a": z, "b": w}, "np_div(a, b, 4)", z / w))
    cases.append(arr_case("add_alias", {"a": a}, "np_add(a, a, 17)", a + a))
    cases.append(arr_case("add_empty", {"a": np.zeros(0), "b": np.zeros(0)},
                          "np_add(a, b, 0)", []))
    cases.append(arr_case("neg_empty", {"a": np.zeros(0)}, "np_neg(a, 0)", []))
    cases.append(Case(
        "add_out", "np_add_out(c, a, b, 17)", a + b,
        {"a": a, "b": b, "c": np.zeros(17)}, "arr",
        note="out= writes a caller-provided buffer", result="c",
    ))

    # ---- unary -----------------------------------------------------------
    u = np.array([0.0, 1.0, 4.0, 9.0, 0.25, 16.0])
    cases.append(arr_case("sqrt", {"a": u}, "np_sqrt(a, 6)", np.sqrt(u)))
    cases.append(arr_case("sqrt_neg", {"a": np.array([-1.0, 0.0, 1.0])},
                          "np_sqrt(a, 3)", np.sqrt(np.array([-1.0, 0.0, 1.0]))))
    cases.append(arr_case("exp", {"a": u}, "np_exp(a, 6)", np.exp(u)))
    cases.append(arr_case("log", {"a": u}, "np_log(a, 6)", np.log(u)))
    cases.append(arr_case("log_neg", {"a": np.array([-1.0, 0.0, 1.0])},
                          "np_log(a, 3)", np.log(np.array([-1.0, 0.0, 1.0]))))
    ang = np.array([0.0, math.pi / 6, math.pi / 4, math.pi / 2, math.pi])
    cases.append(arr_case("sin", {"a": ang}, "np_sin(a, 5)", np.sin(ang)))
    cases.append(arr_case("cos", {"a": ang}, "np_cos(a, 5)", np.cos(ang)))
    cases.append(arr_case("neg", {"a": u}, "np_neg(a, 6)", -u))
    cases.append(arr_case("abs", {"a": u}, "np_abs(a, 6)", np.abs(u)))
    cases.append(arr_case("abs_neg", {"a": -u}, "np_abs(a, 6)", np.abs(-u)))
    cases.append(arr_case("scale", {"a": u}, "np_scale(a, -2.5, 6)", -2.5 * u))
    cases.append(arr_case("pow", {"a": np.array([2.0, 3.0, 4.0, 0.25]),
                                 "b": np.array([0.5, 3.0, -1.0, 2.0])},
                          "np_pow(a, b, 4)", np.power(np.array([2.0, 3.0, 4.0, 0.25]),
                                                     np.array([0.5, 3.0, -1.0, 2.0]))))
    cases.append(arr_case("pow_nan", {"a": np.array([-1.0, 4.0]),
                                     "b": np.array([0.5, 0.5])},
                          "np_pow(a, b, 2)", np.power(np.array([-1.0, 4.0]),
                                                      np.array([0.5, 0.5]))))
    cases.append(arr_case("pow_zero", {"a": np.array([0.0, 1.0]),
                                      "b": np.array([0.0, 0.5])},
                          "np_pow(a, b, 2)",
                          np.power(np.array([0.0, 1.0]), np.array([0.0, 0.5]))))

    # ---- copy / slice ----------------------------------------------------
    cases.append(arr_case("copy", {"a": a}, "np_copy(a, 17)", a))
    cases.append(arr_case("slice", {"a": a}, "np_slice(a, 3, 5)", a[3:8]))
    cases.append(arr_case("slice_empty", {"a": a}, "np_slice(a, 5, 0)", a[5:5]))
    cases.append(arr_case("slice_full", {"a": a}, "np_slice(a, 0, 17)", a[:]))

    # ---- reductions ------------------------------------------------------
    for n in (1, 3, 17, 64, 257):
        x = rng.normal(size=n) * 10.0 ** np.random.default_rng(n).integers(-1, 2)
        cases.append(f64_case(f"sum_{n}", {"a": x}, f"np_sum(a, {n})", float(np.sum(x)),
                             rtol=1e-11, atol=1e-9))
        cases.append(f64_case(f"prod_{n}", {"a": x}, f"np_prod(a, {n})", float(np.prod(x)),
                             rtol=1e-11, atol=1e-9))
        cases.append(f64_case(f"min_{n}", {"a": x}, f"np_min(a, {n})", float(np.min(x))))
        cases.append(f64_case(f"max_{n}", {"a": x}, f"np_max(a, {n})", float(np.max(x))))
        cases.append(f64_case(f"mean_{n}", {"a": x}, f"np_mean(a, {n})", float(np.mean(x)),
                             rtol=1e-11, atol=1e-9))
        cases.append(f64_case(f"norm2_{n}", {"a": x}, f"np_norm2(a, {n})",
                             float(np.linalg.norm(x)), rtol=1e-11, atol=1e-9))
        cases.append(i32_case(f"argmin_{n}", {"a": x}, f"np_argmin(a, {n})", int(np.argmin(x))))
        cases.append(i32_case(f"argmax_{n}", {"a": x}, f"np_argmax(a, {n})", int(np.argmax(x))))
        cases.append(i32_case(f"all_nonzero_{n}", {"a": x}, f"np_all_nonzero(a, {n})",
                              int(np.all(x != 0))))
        cases.append(i32_case(f"any_nonzero_{n}", {"a": x}, f"np_any_nonzero(a, {n})",
                              int(np.any(x != 0))))

    cases.append(f64_case("sum_empty", {"a": np.zeros(0)}, "np_sum(a, 0)", 0.0))
    cases.append(f64_case("prod_empty", {"a": np.zeros(0)}, "np_prod(a, 0)", 1.0))
    cases.append(f64_case("mean_empty", {"a": np.zeros(0)}, "np_mean(a, 0)", float("nan")))
    cases.append(f64_case("min_empty", {"a": np.zeros(0)}, "np_min(a, 0)", float("nan")))
    cases.append(f64_case("max_empty", {"a": np.zeros(0)}, "np_max(a, 0)", float("nan")))
    cases.append(f64_case("norm2_empty", {"a": np.zeros(0)}, "np_norm2(a, 0)", 0.0))
    cases.append(i32_case("argmin_empty", {"a": np.zeros(0)}, "np_argmin(a, 0)", -1))
    cases.append(i32_case("argmax_empty", {"a": np.zeros(0)}, "np_argmax(a, 0)", -1))
    cases.append(i32_case("all_nonzero_empty", {"a": np.zeros(0)}, "np_all_nonzero(a, 0)", 1))
    cases.append(i32_case("any_nonzero_empty", {"a": np.zeros(0)}, "np_any_nonzero(a, 0)", 0))
    cases.append(f64_case("sum_1024", {"a": np.ones(1024)},
                         "np_sum(a, 1024)", 1024.0, rtol=1e-12, atol=1e-9))
    # A larger sequential sum; numpy uses pairwise summation, so the tolerance
    # is explicit about the allowed reassignment error.
    big = rng.normal(size=4096)
    cases.append(f64_case("sum_4096", {"a": big}, "np_sum(a, 4096)", float(np.sum(big)),
                         rtol=2e-13, atol=1e-9))

    a17, b17 = a, b

    # ---- linalg ----------------------------------------------------------
    d = rng.normal(size=64)
    e = rng.normal(size=64)
    cases.append(f64_case("dot_64", {"a": d, "b": e}, "np_dot(a, b, 64)", float(np.dot(d, e)),
                         rtol=1e-12, atol=1e-9))
    cases.append(f64_case("dot_0", {"a": np.zeros(0), "b": np.zeros(0)}, "np_dot(a, b, 0)", 0.0))
    cases.append(f64_case("dot_1", {"a": np.array([3.5]), "b": np.array([-2.0])},
                          "np_dot(a, b, 1)", -7.0))

    shapes = [
        ((1, 1), (1, 1)),
        ((1, 3), (3, 1)),
        ((2, 3), (3, 4)),
        ((3, 2), (2, 3)),
        ((2, 0), (0, 3)),
        ((0, 2), (2, 0)),
    ]
    for idx, ((m, k), (k2, n)) in enumerate(shapes):
        a = rng.normal(size=m * k)
        b = rng.normal(size=k2 * n)
        expected = (a.reshape(m, k) @ b.reshape(k2, n)).reshape(-1)
        cases.append(arr_case(
            f"matmul_{idx}_{m}x{k}_x{k2}x{n}",
            {"a": a, "b": b},
            f"np_matmul(a, b, {m}, {k}, {n})",
            expected, rtol=1e-12, atol=1e-9,
        ))

    big_a = rng.normal(size=32 * 32)
    big_b = rng.normal(size=32 * 32)
    cases.append(arr_case(
        "matmul_32", {"a": big_a, "b": big_b},
        "np_matmul(a, b, 32, 32, 32)",
        (big_a.reshape(32, 32) @ big_b.reshape(32, 32)).reshape(-1),
        rtol=1e-12, atol=1e-9,
    ))
    d1024 = rng.normal(size=1024)
    e1024 = rng.normal(size=1024)
    cases.append(f64_case("dot_1024", {"a": d1024, "b": e1024},
                         "np_dot(a, b, 1024)", float(np.dot(d1024, e1024)),
                         rtol=1e-12, atol=1e-6))

    for idx, (rows, cols) in enumerate([(2, 3), (3, 2), (1, 1), (4, 1), (1, 4)]):
        a = rng.normal(size=rows * cols)
        expected = a.reshape(rows, cols).T.reshape(-1)
        cases.append(arr_case(
            f"transpose_{idx}_{rows}x{cols}", {"a": a},
            f"np_transpose(a, {rows}, {cols})", expected,
        ))

    ma = rng.normal(size=2 * 3)
    mb = rng.normal(size=3 * 4)
    mexp = (ma.reshape(2, 3) @ mb.reshape(3, 4)).reshape(-1)
    t8 = rng.normal(size=8 * 8)
    cases.append(arr_case(
        "transpose_8x8", {"a": t8}, "np_transpose(a, 8, 8)",
        t8.reshape(8, 8).T.reshape(-1),
    ))

    cases.append(Case(
        "matmul_out", "np_matmul_out(c, a, b, 2, 3, 4)", mexp,
        {"a": ma, "b": mb, "c": np.zeros(8)}, "arr",
        note="matmul out= writes a caller-provided buffer", result="c",
    ))

    # ---- in-place / out= -------------------------------------------------
    cases.append(arr_case("add_inplace", {"a17": a17, "b17": b17},
                          "np_add_inplace(a17, b17, 17)", a17 + b17, result="a17"))
    cases.append(arr_case("sub_inplace", {"a17": a17, "b17": b17},
                          "np_sub_inplace(a17, b17, 17)", a17 - b17, result="a17"))
    cases.append(arr_case("mul_inplace", {"a17": a17, "b17": b17},
                          "np_mul_inplace(a17, b17, 17)", a17 * b17, result="a17"))
    cases.append(arr_case("div_inplace", {"a17": a17, "b17": b17},
                          "np_div_inplace(a17, b17, 17)", a17 / b17, result="a17"))
    cases.append(arr_case("scale_inplace", {"a17": a17},
                          "np_scale_out(a17, a17, 3.5, 17)", 3.5 * a17, result="a17"))
    cases.append(arr_case("add_out_alias_b", {"a17": a17, "b17": b17},
                          "np_add_out(b17, a17, b17, 17)", a17 + b17, result="b17"))

    return cases


# ------------------------------------------------------------------ execution


_libm = ctypes.CDLL("libm.so.6")
_libm.sqrt.argtypes = [ctypes.c_double]
_libm.sqrt.restype = ctypes.c_double
_libm.exp.argtypes = [ctypes.c_double]
_libm.exp.restype = ctypes.c_double
_libm.log.argtypes = [ctypes.c_double]
_libm.log.restype = ctypes.c_double
_libm.pow.argtypes = [ctypes.c_double, ctypes.c_double]
_libm.pow.restype = ctypes.c_double

_ENGINE = wasmtime.Engine()
_F64 = wasmtime.ValType.f64


def _bind_exports(linker: wasmtime.Linker) -> None:
    linker.define_func("env", "vnp_sqrt", wasmtime.FuncType([_F64()], [_F64()]), _libm.sqrt)
    linker.define_func("env", "vnp_exp", wasmtime.FuncType([_F64()], [_F64()]), _libm.exp)
    linker.define_func("env", "vnp_log", wasmtime.FuncType([_F64()], [_F64()]), _libm.log)
    linker.define_func("env", "vnp_pow", wasmtime.FuncType([_F64(), _F64()], [_F64()]), _libm.pow)


def compile_module(lib_src: str, cases: List[Case]):
    inner = lib_src[lib_src.index("{") + 1:lib_src.rindex("}")]
    funcs = []
    for i, case in enumerate(cases):
        setup: List[str] = []
        for name, a in case.inputs.items():
            setup.extend(_init(name, a))
        ret = {"arr": "type [float]", "f64": "type float", "i32": "type int"}[case.kind]
        if case.result is not None:
            body = f"{case.call}\n  return {case.result}"
        else:
            body = f"return {case.call}"
        funcs.append(
            f"func case_{i:03d}_{_slug(case.name)}() {ret} {{\n"
            + "\n".join("  " + line for line in setup)
            + f"\n  {body}\n}}\n"
        )
    src = "module npl_tests {\n" + inner + "\n" + "\n".join(funcs) + "\n}\n"
    wat = compile_file_to_wasm(src, export_all=True)
    return wasmtime.Module(_ENGINE, wasmtime.wat2wasm(wat))


def _instance(mod: wasmtime.Module):
    store = wasmtime.Store(_ENGINE)
    linker = wasmtime.Linker(_ENGINE)
    _bind_exports(linker)
    inst = linker.instantiate(store, mod)
    return inst.exports(store), store


def _read_array(exports, store, ptr: int, n: int) -> List[float]:
    if n == 0:
        return []
    mem = exports["memory"]
    raw = bytes(mem.read(store, ptr + 4, ptr + 4 + 8 * n))
    return list(struct.unpack(f"<{n}d", raw))


def _values_equal(got: Any, exp: Any, rtol: float, atol: float) -> bool:
    if isinstance(exp, np.ndarray):
        g = np.asarray(got, dtype=np.float64).reshape(-1)
        if g.shape != exp.shape:
            return False
        return bool(np.allclose(g, exp, rtol=rtol, atol=atol, equal_nan=True))
    if isinstance(exp, (float, np.floating)):
        g = float(got)
        if math.isnan(exp) or math.isnan(g):
            return math.isnan(exp) and math.isnan(g)
        return math.isclose(g, float(exp), rel_tol=rtol, abs_tol=atol)
    return int(got) == int(exp)


def _run_one(mod: wasmtime.Module, case: Case, idx: int):
    exports, store = _instance(mod)
    name = f"npl_tests_case_{idx:03d}_{_slug(case.name)}"
    if case.kind == "arr":
        ptr = exports[name](store)
        mem = exports["memory"]
        actual_len = struct.unpack("<i", bytes(mem.read(store, ptr, ptr + 4)))[0]
        if actual_len != len(case.expected):
            return False, [f"length {actual_len} != {len(case.expected)}"]
        got = _read_array(exports, store, ptr, len(case.expected))
    elif case.kind == "f64":
        got = exports[name](store)
    else:
        got = exports[name](store)
    ok = _values_equal(got, case.expected, case.rtol, case.atol)
    return ok, got


def run_suite(mod: wasmtime.Module, cases: List[Case], verbose: bool = False,
              quiet: bool = False):
    results = []
    t0 = time.perf_counter()
    for i, case in enumerate(cases):
        try:
            ok, got = _run_one(mod, case, i)
            err = ""
            if not ok and isinstance(case.expected, np.ndarray):
                g = np.asarray(got, dtype=np.float64).reshape(-1)
                if g.shape == case.expected.shape:
                    err = f"max_abs_err={np.max(np.abs(g - case.expected)):.3e}"
            results.append((case, ok, got, err))
            if (verbose or not ok) and not quiet:
                print(f"{'PASS' if ok else 'FAIL'} {i:03d} {case.name:34s} "
                      f"[{case.kind}] n={len(case.expected)}{' ' + err if err else ''}")
        except Exception as exc:  # a trap is a failure, not a crash of the runner
            results.append((case, False, None, f"exception: {exc}"))
            if verbose:
                traceback.print_exc()
            print(f"FAIL {i:03d} {case.name:34s} [exception] {exc}")
    elapsed = time.perf_counter() - t0
    return results, elapsed


def _same_got(a: Any, b: Any) -> bool:
    if isinstance(a, np.ndarray) or isinstance(b, np.ndarray):
        return np.array_equal(np.asarray(a, dtype=float), np.asarray(b, dtype=float),
                             equal_nan=True)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same_got(x, y) for x, y in zip(a, b))
    if isinstance(a, float) and isinstance(b, float):
        return (math.isnan(a) and math.isnan(b)) or a == b
    return a == b


def _mutate_library(lib_src: str) -> str:
    """Return a library that must fail the suite.

    Try the most diagnostic mutation first; fall back to other kernels so the
    control still works when the caller already mutated the add path.
    """
    for old, new in [
        ("out[i] = a[i] + b[i]", "out[i] = a[i] * b[i]"),
        ("s = s + a[i]", "s = s - a[i]"),
        ("p = p * a[i]", "p = p + a[i]"),
    ]:
        if old in lib_src:
            return lib_src.replace(old, new, 1)
    raise RuntimeError("negative-control mutation target not found")


def test_int_to_f64_builtin():
    """The library's index math depends on int_to_f64; the checker had no codegen.

    Also exercises int_to_f32, whose type rule existed but whose codegen was
    missing.  Expected: -5 + 16777217 - 5 = 16777207, exactly representable.
    """
    src = """
module smoke {
  func check() type float {
    return int_to_f64(-5) + int_to_f64(16777217) + (int_to_f32(-5) * 1.0)
  }
  func main() type int { return 0 }
}
"""
    wat = compile_file_to_wasm(src, export_all=True)
    engine = wasmtime.Engine()
    mod = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    store = wasmtime.Store(engine)
    # Minimal inline instantiation (no externs needed here).
    linker = wasmtime.Linker(engine)
    inst = linker.instantiate(store, mod)
    got = inst.exports(store)["smoke_check"](store)
    want = 16777212.0 - 5.0
    return math.isclose(got, want, rel_tol=0.0, abs_tol=0.0), got


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--lib", default=DEFAULT_LIB)
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--skip-negative-control", action="store_true")
    args = ap.parse_args(argv)

    lib_src = open(args.lib, encoding="utf-8").read()
    cases = build_cases()
    print(f"library: {args.lib}")
    print(f"cases:   {len(cases)}")

    builtin_ok, builtin_got = test_int_to_f64_builtin()
    mod = compile_module(lib_src, cases)
    t0 = time.perf_counter()
    first, elapsed = run_suite(mod, cases, verbose=args.verbose)
    second, _ = run_suite(mod, cases, verbose=False, quiet=True)
    wall = time.perf_counter() - t0

    failed = [(c, ok, got, err) for c, ok, got, err in first if not ok]
    deterministic = all(
        _same_got(f[2], s[2]) for f, s in zip(first, second)
    ) and len(first) == len(second)

    # Checker canary: a deliberately wrong expectation must be rejected.
    arr_cases = [c for c in cases if c.kind == "arr"]
    canary_ok = False
    if arr_cases:
        non_empty = [c for c in arr_cases if len(c.expected) > 0]
        if non_empty:
            bad = non_empty[0]
            bad_exp = bad.expected.copy()
            bad_exp[0] = bad_exp[0] + 1.0
            mutated = Case(bad.name, bad.call, bad_exp, dict(bad.inputs),
                           "arr", bad.rtol, bad.atol, bad.note, bad.result)
            idx = next(i for i, c in enumerate(cases) if c is bad)
            ok, _ = _run_one(mod, mutated, idx)
            canary_ok = not ok

    # Negative control: a mutated library must fail at least one case.
    negative_ok = False
    negative_detail = ""
    if not args.skip_negative_control:
        try:
            mod_bad = compile_module(_mutate_library(lib_src), cases)
            bad_results, _ = run_suite(mod_bad, cases, verbose=False, quiet=True)
            bad_fail = [r for r in bad_results if not r[1]]
            negative_ok = len(bad_fail) > 0
            negative_detail = f"{len(bad_fail)} cases fail"
        except Exception as exc:
            negative_ok = False
            negative_detail = f"mutant compile/run error: {exc}"

    print("-" * 72)
    print(f"passed: {len(first) - len(failed)}/{len(first)}")
    print(f"elapsed: {wall:.2f}s for two full runs ({elapsed:.2f}s first)")
    print(f"deterministic: {'yes' if deterministic else 'NO'}")
    print(f"int_to_f64/int_to_f32 builtin: {'yes' if builtin_ok else 'NO'} "
          f"(got {builtin_got!r})")
    print(f"checker canary (wrong expectation rejected): {'yes' if canary_ok else 'NO'}")
    print(f"negative control (mutated library rejected): "
          f"{'yes' if negative_ok else 'NO'} {negative_detail}")
    if failed:
        print("\nfailures:")
        for case, ok, got, err in failed:
            print(f"  {case.name}: {err or 'mismatch'}")
            if args.verbose:
                print(f"    got={got!r}\n    exp={case.expected!r}")
    if not deterministic:
        print("FAIL: two runs produced different results")
    if not canary_ok:
        print("FAIL: checker did not reject a wrong expectation")
    if not negative_ok:
        print("FAIL: mutated library was not rejected")
    return 0 if (not failed and deterministic and canary_ok and negative_ok
                 and builtin_ok) else 1


if __name__ == "__main__":
    sys.exit(main())