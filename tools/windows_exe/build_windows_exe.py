#!/usr/bin/env python3
"""
Build a Windows .exe from an SVL source file.

Pipeline (translation build, not native SVL codegen):
  SVL source --SVL gate--> WAT --wasmtime--> .wasm --wasm2c--> C --MinGW--> PE32+ .exe

The SVL logic is compiled to WASM as usual. wasm2c translates that WASM to C;
a small shim supplies the env.print_int host import and calls the exported main.
The C runtime (wasm-rt) is compiled with MinGW-w64, producing a standalone
Windows console .exe with no WASM runtime required.

Supported today: SVL programs whose WASM imports are limited to env.print_int
and that export one function named *main (or the only u32-returning export).
Other host imports or void exports fail with a clear message. See README.md.

Usage:
  python3 build_windows_exe.py program.svl [-o program.exe] [--export NAME]
      [--json report.json] [--keep] [--no-windows-run]

Exit 0 only if the build succeeds, the Linux C build matches the WASM output,
the PE32+ header/imports check passes, and (when Windows interop is available)
the .exe runs and prints the same output.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HOME = Path.home()
SVL_REPO = HOME / "svl"
MINGW_BIN = Path(os.environ.get("MINGW_BIN", HOME / ".local" / "mingw" / "usr" / "bin"))
WABT = Path(os.environ.get("WABT_ROOT", HOME / ".local" / "wabt" / "usr"))
WASM2C = Path(os.environ.get("WASM2C", WABT / "bin" / "wasm2c"))
MINGW_GCC = Path(os.environ.get("MINGW_GCC", MINGW_BIN / "x86_64-w64-mingw32-gcc-win32"))
OBJDUMP = Path(os.environ.get("OBJDUMP", MINGW_BIN / "x86_64-w64-mingw32-objdump"))
WABT_INCLUDE = WABT / "include"
WABT_SRC = WABT / "src" / "wasm2c"
WASM_RT_LIB = WABT / "lib" / "x86_64-linux-gnu" / "libwasm-rt-impl.a"
EXTRA_LD = Path(
    os.environ.get(
        "EXTRA_LD",
        HOME / ".local" / "libs" / "usr" / "lib" / "x86_64-linux-gnu",
    )
)


class BuildError(RuntimeError):
    pass


def _env():
    e = os.environ.copy()
    e["PATH"] = str(MINGW_BIN) + os.pathsep + e.get("PATH", "")
    if EXTRA_LD.is_dir():
        e["LD_LIBRARY_PATH"] = str(EXTRA_LD) + os.pathsep + e.get("LD_LIBRARY_PATH", "")
    return e


def run(cmd, *, cwd=None, check=True, timeout=300):
    p = subprocess.run(
        [str(c) for c in cmd],
        cwd=cwd,
        env=_env(),
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if check and p.returncode != 0:
        raise BuildError(
            f"command failed ({p.returncode}): {' '.join(map(str, cmd))}\n"
            f"STDOUT:\n{p.stdout[-2000:]}\nSTDERR:\n{p.stderr[-2000:]}"
        )
    return p


def require_tools():
    missing = [str(p) for p in (WASM2C, MINGW_GCC, OBJDUMP, WASM_RT_LIB) if not Path(p).exists()]
    if not shutil.which("clang") and not shutil.which("cc"):
        missing.append("clang/cc (for the Linux differential build)")
    if missing:
        raise BuildError(
            "missing toolchain: " + ", ".join(missing)
            + "\nRun setup_toolchain.sh first (it installs MinGW-w64 and WABT under ~/.local)."
        )


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def compile_wasm(svl_path: Path, work: Path):
    sys.path.insert(0, str(SVL_REPO))
    from svl.compiler_wasm import compile_file_to_wasm  # noqa: PLC0415

    import wasmtime  # noqa: PLC0415

    src = svl_path.read_text()
    wat = compile_file_to_wasm(src, base_dir=str(svl_path.parent))
    wasm = wasmtime.wat2wasm(wat)
    wasm_path = work / (svl_path.stem + ".wasm")
    wasm_path.write_bytes(wasm)
    return wasm_path, wat, wasm


def parse_generated(c_path: Path, h_path: Path):
    h = h_path.read_text(errors="replace")
    m = re.search(r"typedef struct\s+(w2c_\w+)\s*\{", h)
    if not m:
        raise BuildError("could not find the generated wasm2c module struct")
    module_tag = m.group(1)

    inst = re.search(
        r"void\s+(wasm2c_\w+_instantiate)\s*\(\s*(w2c_\w+\s*\*)\s*,\s*struct w2c_env\s*\*\s*\)",
        h,
    )
    free = re.search(r"void\s+(wasm2c_\w+_free)\s*\(\s*(w2c_\w+\s*\*)\s*\)", h)
    if not inst or not free:
        raise BuildError("could not find wasm2c instantiate/free symbols")

    exports = [
        (mm.group(1), mm.group(2))
        for mm in re.finditer(
            r"/\*\s*export:\s*'([^']+)'\s*\*/\s*u32\s+(w2c_\w+)\s*\(", h
        )
    ]
    if not exports:
        raise BuildError("no u32-returning exports found (this tool expects a main() returning int)")

    imports = re.findall(r"/\*\s*import:\s*'env'\s*'([^']+)'\s*\*/", h)
    unsupported = [x for x in imports if x != "print_int"]
    if unsupported:
        raise BuildError(
            "unsupported host imports: " + ", ".join(sorted(set(unsupported)))
            + "\nThis build shims env.print_int only."
        )
    return module_tag, inst.group(1), inst.group(2), free.group(1), free.group(2), exports, imports


def choose_export(exports, requested):
    if requested:
        matches = [x for x in exports if x[0] == requested]
        if not matches:
            raise BuildError(f"export {requested!r} not found; exports: {[x[0] for x in exports]}")
        return matches[0]
    matches = [x for x in exports if x[0] == "main" or x[0].endswith("_main")]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        raise BuildError(
            "multiple main-like exports; pass --export. Candidates: "
            + ", ".join(x[0] for x in matches)
        )
    if len(exports) == 1:
        return exports[0]
    raise BuildError(
        "cannot choose the main export; pass --export. Candidates: "
        + ", ".join(x[0] for x in exports)
    )


def make_shim(module_tag, instantiate, instance_type, free, export_name, export_sym, header_name):
    return f'''\
/* Generated by build_windows_exe.py: host shim for env.print_int and main call. */
#include <stdio.h>
#include <stdint.h>
#include "{header_name}"

void w2c_env_print_int(struct w2c_env* env, u32 v) {{
  (void)env;
  printf("%d", (int32_t)v);
}}

int main(void) {{
  wasm_rt_init();
  {module_tag} instance;
  {instantiate}(&instance, NULL);
  u32 r = {export_sym}(&instance);
  {free}(&instance);
  return (int)r;
}}
'''


def run_wasm(wasm_path: Path, export_name: str) -> str:
    import wasmtime  # noqa: PLC0415

    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, wasm_path.read_bytes())
    store = wasmtime.Store(engine)
    linker = wasmtime.Linker(engine)
    out = []

    def print_int(v):
        out.append(str(v))

    linker.define_func(
        "env",
        "print_int",
        wasmtime.FuncType([wasmtime.ValType.i32()], []),
        print_int,
    )
    inst = linker.instantiate(store, module)
    inst.exports(store)[export_name](store)
    return "".join(out)


def pe_info(path: Path):
    data = path.read_bytes()
    if len(data) < 0x40 or data[:2] != b"MZ":
        return None
    pe = int.from_bytes(data[0x3C:0x40], "little")
    if data[pe:pe + 4] != b"PE\0\0":
        return None
    machine = int.from_bytes(data[pe + 4:pe + 6], "little")
    optional = int.from_bytes(data[pe + 24:pe + 26], "little")
    return {
        "machine": hex(machine),
        "optional_magic": hex(optional),
        "pe32_plus": optional == 0x20B,
        "x86_64": machine == 0x8664,
    }


def imports_of(exe: Path):
    p = run([OBJDUMP, "-p", exe], check=False)
    return re.findall(r"DLL Name:\s*(\S+)", p.stdout)


def build_linux(c_path: Path, shim: Path, work: Path, out: Path):
    cc = shutil.which("clang") or shutil.which("cc")
    if not cc:
        raise BuildError("clang/cc not found for the Linux differential build")
    run(
        [
            cc,
            "-I",
            WABT_INCLUDE,
            "-I",
            work,
            c_path,
            shim,
            WASM_RT_LIB,
            "-lm",
            "-o",
            out,
        ]
    )
    return out


def build_windows(c_path: Path, shim: Path, work: Path, out: Path):
    objs = []

    def cc(src: Path, obj: Path):
        run(
            [
                MINGW_GCC,
                "-I",
                WABT_INCLUDE,
                "-I",
                WABT_SRC,
                "-I",
                work,
                "-c",
                src,
                "-o",
                obj,
            ]
        )
        objs.append(obj)

    cc(WABT_SRC / "wasm-rt-impl.c", work / "wasm-rt-impl.o")
    cc(WABT_SRC / "wasm-rt-mem-impl.c", work / "wasm-rt-mem.o")
    cc(c_path, work / "generated.o")
    cc(shim, work / "shim.o")
    run([MINGW_GCC, *objs, "-o", out, "-lm"])
    return out


def run_windows(exe: Path):
    cmd = Path("/mnt/c/Windows/System32/cmd.exe")
    root = Path(os.environ.get("SVl_WIN_DIR", "/mnt/c/Users/Public/svl_exe_tests"))
    if not cmd.exists():
        return {"status": "not_run", "reason": "no Windows interop / cmd.exe"}
    root.mkdir(parents=True, exist_ok=True)
    target = root / exe.name
    shutil.copy2(exe, target)
    p = subprocess.run(
        [str(cmd), "/c", exe.name],
        cwd=str(root),
        capture_output=True,
        text=True,
        timeout=120,
    )
    return {
        "status": "ran" if p.returncode == 0 else "failed",
        "returncode": p.returncode,
        "stdout": p.stdout,
        "stderr": p.stderr,
        "path": str(target),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input", type=Path)
    ap.add_argument("-o", "--output", type=Path, default=None)
    ap.add_argument("--export", default=None, help="export name to call (default: main-like)")
    ap.add_argument("--json", dest="json_out", type=Path, default=None)
    ap.add_argument("--keep", action="store_true", help="keep the intermediate work directory")
    ap.add_argument("--no-windows-run", action="store_true")
    args = ap.parse_args()

    svl_path = args.input.resolve()
    if not svl_path.exists():
        print(f"missing input: {svl_path}", file=sys.stderr)
        return 2
    out_exe = (args.output or svl_path.with_suffix(".exe")).resolve()
    work = Path(tempfile.mkdtemp(prefix="svl_exe_"))

    try:
        require_tools()

        wasm_path, _, _ = compile_wasm(svl_path, work)
        c_path = work / (svl_path.stem + "_wasm2c.c")
        run([WASM2C, wasm_path, "-o", c_path])
        h_path = c_path.with_suffix(".h")
        if not h_path.exists():
            raise BuildError(f"wasm2c did not produce {h_path}")

        (
            module_tag,
            instantiate,
            instance_type,
            free,
            _free_type,
            exports,
            imports,
        ) = parse_generated(c_path, h_path)
        export_name, export_sym = choose_export(exports, args.export)
        if export_sym != f"{module_tag}_{export_name}":
            raise BuildError(
                f"export symbol mismatch: {export_sym} != {module_tag}_{export_name}"
            )

        shim = work / "shim.c"
        shim.write_text(
            make_shim(
                module_tag,
                instantiate,
                instance_type,
                free,
                export_name,
                export_sym,
                h_path.name,
            )
        )

        linux_bin = work / (svl_path.stem + "_linux")
        build_linux(c_path, shim, work, linux_bin)
        linux_run = subprocess.run([str(linux_bin)], capture_output=True, text=True, timeout=120)
        if linux_run.returncode != 0:
            raise BuildError(f"Linux C build failed at runtime: {linux_run.stderr[-1000:]}")

        wasm_out = run_wasm(wasm_path, export_name)
        linux_out = linux_run.stdout

        build_windows(c_path, shim, work, out_exe)
        pe = pe_info(out_exe)
        dlls = imports_of(out_exe)
        win = None if args.no_windows_run else run_windows(out_exe)

        problems = []
        if pe is None or not pe["pe32_plus"] or not pe["x86_64"]:
            problems.append(f"not a PE32+ x86-64 executable: {pe}")
        if any("libwinpthread" in d.lower() for d in dlls):
            problems.append("exe dynamically requires libwinpthread-1.dll")
        if linux_out != wasm_out:
            problems.append(f"Linux C output differs from WASM: {linux_out!r} != {wasm_out!r}")
        if win and win.get("status") == "failed":
            problems.append(f"Windows run failed: {win.get('stderr', '')[:500]}")
        elif win and win.get("status") == "ran" and win.get("stdout") != wasm_out:
            problems.append(
                f"Windows output differs from WASM: {win.get('stdout')!r} != {wasm_out!r}"
            )

        report = {
            "input": str(svl_path),
            "output": str(out_exe),
            "module": module_tag,
            "export": export_name,
            "imports": imports,
            "wasm_bytes": wasm_path.stat().st_size,
            "wasm_sha256": sha256(wasm_path),
            "linux_bytes": linux_bin.stat().st_size,
            "linux_sha256": sha256(linux_bin),
            "exe_bytes": out_exe.stat().st_size,
            "exe_sha256": sha256(out_exe),
            "pe": pe,
            "dlls": dlls,
            "wasm_output": wasm_out,
            "linux_output": linux_out,
            "windows_run": win,
            "workdir": str(work) if args.keep else None,
            "passed": not problems,
            "problems": problems,
        }
        if args.json_out:
            args.json_out.write_text(json.dumps(report, indent=2))

        print(f"SVL:            {svl_path}")
        print(f"WASM:            {wasm_path.stat().st_size} bytes")
        print(f"Linux C:         {linux_bin.stat().st_size} bytes -> {linux_out!r}")
        print(f"Windows exe:     {out_exe.stat().st_size} bytes -> {out_exe}")
        print(f"PE:              {pe}")
        print(f"Imports:         {', '.join(dlls) if dlls else '(none)'}")
        if win:
            print(f"Windows run:     {win.get('status')} -> {win.get('stdout')!r}")
        print("RESULT:", "PASS" if not problems else "FAIL")
        for p in problems:
            print(f"  - {p}")
        if args.keep:
            print(f"Workdir:         {work}")
        return 0 if not problems else 1
    except BuildError as e:
        print(f"BUILD FAILED: {e}", file=sys.stderr)
        return 1
    finally:
        if not args.keep:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())