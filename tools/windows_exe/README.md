# SVL -> Windows .exe (translation build)

This directory builds a standalone Windows console `.exe` from SVL by translating
the SVL-compiled WASM to C with `wasm2c` and linking that C with MinGW-w64. It is
**not** a native SVL codegen backend: SVL still compiles to WASM, and the `.exe`
contains a C translation of that WASM plus the `wasm-rt` runtime.

Pipeline:

```
SVL source --SVL verification gate--> WAT --wasmtime--> .wasm
.wasm --wasm2c--> C + header --MinGW-w64 (win32 threads)--> PE32+ .exe
```

A small generated shim supplies `env.print_int` and calls the exported `main`.

## Verified here (2027-01-01)

| Case | WASM output | Linux C output | Windows .exe run |
|---|---|---|---|
| `print_int(42)` | `42` | `42` | `42` |
| `print_int(-42)` | `-42` | `-42` | `-42` |
| Collatz 2..100000 | `10753840` | `10753840` | `10753840` |
| `fib(30)` (recursion) | `832040` | `832040` | `832040` |

All four produce a PE32+ x86-64 console executable importing only
`KERNEL32.dll` and `msvcrt.dll`, with no `libwinpthread-1.dll` dependency.
The Windows runs executed on the Windows host through WSL interop (`cmd.exe`),
not under an emulator. `python3 test_pipeline.py` reports **PASS (4/4)**.

Build sizes observed: WASM 124–360 bytes; Linux C 23.7–23.9 KB; Windows exe
~302.6–303.4 KB (mostly the C runtime/CRT).

## Build

```sh
cd tools/windows_exe   # from the SVL repo root
./setup_toolchain.sh          # downloads/extracts MinGW-w64 + WABT under ~/.local
python3 build_windows_exe.py program.svl -o program.exe
python3 test_pipeline.py
```

`setup_toolchain.sh` uses `apt-get download` + `dpkg-deb -x`, so it needs no root.
It downloads WABT 1.0.36 and MinGW-w64 GCC 13 (posix/win32), plus `libisl23` and
`libmpc3` for `cc1`. The build tool sets `LD_LIBRARY_PATH` for those cc1 deps.

Requirements: Linux/WSL with `apt`, `dpkg-deb`, `clang`/`cc`, Python 3, `wasmtime`,
and the SVL checkout (default `~/svl`; set `SVL_REPO` if elsewhere). For a custom prefix, pass
`MINGW_BIN`, `WABT_ROOT`, and `EXTRA_LD` to the build tool.

## How it works

1. `build_windows_exe.py` compiles the SVL with the strict verification gate and
   writes `.wasm`.
2. `wasm2c` generates C and a header. The tool parses the module struct,
   instantiate/free symbols, exports, and `env` imports.
3. The shim defines `w2c_env_print_int` (signed) and calls the chosen export.
4. The Linux C build (clang + `libwasm-rt-impl.a`) is the differential oracle.
5. The Windows build compiles `wasm-rt-impl.c`, `wasm-rt-mem-impl.c`, the generated
   C, and the shim with `x86_64-w64-mingw32-gcc-win32`. The win32 thread model
   avoids the `libwinpthread-1.dll` dependency of the posix model.
6. It checks the PE32+ header, machine type, and DLL imports, then runs the .exe
   through WSL/Windows interop when available.

`--export` selects a non-default export. `--json` writes a report with sizes,
SHA-256 hashes, outputs, PE info, imports, and any problems. `--keep` retains
intermediate C/objects. `--no-windows-run` builds without the Windows execution
step (useful on a host without Windows interop).

## Scope and limits

- Supports SVL programs whose WASM imports are limited to `env.print_int` and that
  export one `main`-like `u32`-returning function. Other host imports or `void`
  exports fail with a clear message rather than producing a silent bad exe.
- Uses WABT 1.0.36's wasm2c defaults. The tests use MVP features. SIMD, GC,
  threads, exceptions, memory64, etc. need explicit wasm2c flags and are not wired
  here; a module using them may fail conversion or need a different runtime.
- SVL `int` is 32-bit in the tested version. A 1..1,000,000 sum wraps to
  `1784293664` in WASM and in the Windows exe identically; the build preserves
  that behavior and does not widen `int`.
- This is a translation build, not a native SVL backend. Performance is not
  claimed; the C runtime may differ from WASM or native speed.
- Console stdout only. No Win32 GUI, windowing, or CRT-heavy APIs. x86-64 Windows
  only; ARM64 is not tested.
- The exe is unsigned and not notarized; SmartScreen/AV/WHQL behavior is out of
  scope. It ran on the Windows host via WSL interop, not on a clean Windows VM.
- SVL's native output remains WASM; this adds a Windows deployment path, not a
  replacement for the compiler.

Files: `build_windows_exe.py`, `test_pipeline.py`, `setup_toolchain.sh`.