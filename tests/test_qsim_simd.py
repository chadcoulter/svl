"""WASM-SIMD exposure is narrow: a 4-lane f32 add builtin.

There is no vector Hadamard/CNOT builtin. These tests pin both the working
smoke path and the fact that `simd_add4` only touches the first four lanes,
so the production amplitude kernels remain scalar.
"""
import subprocess
import sys
from pathlib import Path

from svl.compiler_wasm import compile_file_to_wasm
from tests.conftest import run_main

ROOT = Path(__file__).resolve().parents[1]


def test_simd_add4_emits_v128_and_touches_only_four_lanes(wasmtime_module):
    wat = compile_file_to_wasm(
        "module m {"
        " func main() type int {"
        "  let a: [f32] = zeros_f32(8)"
        "  let b: [f32] = zeros_f32(8)"
        "  for i in 0..8 { a[i] = 1.0 b[i] = 10.0 }"
        "  simd_add4(a, b)"
        "  let bad: int = 0"
        "  if f32_bits(a[0]) != 1093664768 then { bad += 1 }"
        "  if f32_bits(a[1]) != 1093664768 then { bad += 1 }"
        "  if f32_bits(a[2]) != 1093664768 then { bad += 1 }"
        "  if f32_bits(a[3]) != 1093664768 then { bad += 1 }"
        "  if f32_bits(a[4]) != 1065353216 then { bad += 10 }"
        "  if f32_bits(a[7]) != 1065353216 then { bad += 100 }"
        "  return bad"
        " }"
        "}")
    assert run_main(wasmtime_module, wat) == 0

    smoke = compile_file_to_wasm(
        (ROOT / "examples" / "qsim_simd.svl").read_text(),
        base_dir=str(ROOT / "examples"),
    )
    assert "v128" in smoke
    assert "f32x4.add" in smoke

    ran = subprocess.run(
        [sys.executable, str(ROOT / "examples" / "run_example.py"),
         str(ROOT / "examples" / "qsim_simd.svl")],
        cwd=ROOT, capture_output=True, text=True, check=True,
    )
    assert "RESULT OK" in ran.stdout
    for bits in ("1093664768", "1102053376", "1107558400", "1110441984"):
        assert bits in ran.stdout