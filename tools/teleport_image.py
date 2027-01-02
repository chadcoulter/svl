#!/usr/bin/env python3
"""Send an 8x8 image through the noisy SVL teleportation link.

Each pixel is a qubit state sqrt(I)|0> + sqrt(1-I)|1>.  The noisy link blurs
the image toward a low-contrast gray blob; PEC and quadratic ZNE recover the
original intensities.  The tool runs batched SVL stats programs (one array loop
over all pixels) for the noisy, PEC, and ZNE levels, then prints ASCII art and
mean absolute error.

Example:
    python3 tools/teleport_image.py --p 500 --n-per-pixel 20000
"""

import argparse
import math
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "photonic_qminsky_teleport.svl"
RUNNER = ROOT / "examples" / "run_example.py"
_PREFIX = EXAMPLE.read_text().split("  func main() type int {")[0]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tests"))
from teleport_pec import pec_params  # noqa: E402
from teleport_zne import zne_estimate  # noqa: E402

IMAGE = [
    [0.10, 0.90, 0.10, 0.00, 0.00, 0.10, 0.90, 0.10],
    [0.90, 1.00, 0.90, 0.90, 0.90, 0.90, 1.00, 0.90],
    [0.90, 0.90, 0.90, 0.90, 0.90, 0.90, 0.90, 0.90],
    [0.90, 0.90, 0.90, 0.90, 0.90, 0.90, 0.90, 0.90],
    [0.10, 0.90, 0.90, 0.00, 0.00, 0.90, 0.90, 0.10],
    [0.00, 0.90, 0.00, 0.00, 0.00, 0.00, 0.90, 0.00],
    [0.00, 0.00, 0.90, 0.00, 0.00, 0.90, 0.00, 0.00],
    [0.00, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00, 0.00],
]
NPIX = 64

_NOISY_BODY = """        let nr: NoisyRes = teleport_noisy(a, b, seed, seed + 1, seed, p)
        let fid: int = (nr.f0 * nr.f0) / 32768
        sum += fid
        let x: int = fid / 4096
        sumsq += x * x"""

_PEC_BODY = """        let r: int = hash31(seed ^ 7919) % S
        let corr: int = 0
        let sign: int = 1
        if r < W_I then {
          corr = 0
          sign = 1
        } else {
          if r < W_I + ap then {
            corr = 1
            sign = -1
          } else {
            if r < W_I + 2 * ap then {
              corr = 2
              sign = -1
            } else {
              corr = 3
              sign = -1
            }
          }
        }
        let nr: NoisyRes = teleport_noisy_corr(a, b, seed, seed + 1, seed, p, corr)
        let fid: int = (nr.f0 * nr.f0) / 32768
        let w: int = sign * S * fid / (D * Q)
        sum += w
        sumsq += w * w"""


def image_amplitudes(image):
    aa = [int(round(32768.0 * math.sqrt(max(0.0, min(1.0, I))))) for row in image for I in row]
    bb = [int(round(32768.0 * math.sqrt(max(0.0, min(1.0, 1.0 - I))))) for row in image for I in row]
    return aa, bb


def image_source(method: str, p: int, n_per_pixel: int, aa, bb) -> str:
    if method not in ("noisy", "pec"):
        raise ValueError("method must be noisy or pec")
    par = pec_params(p) if method == "pec" else None
    q4 = (par["Q"] * 4) if method == "pec" else 0
    a_assign = "\n".join(f"    aa[{i}] = {aa[i]}" for i in range(NPIX))
    b_assign = "\n".join(f"    bb[{i}] = {bb[i]}" for i in range(NPIX))
    header = ""
    if method == "pec":
        header = f"""    let S: int = {par['S']}
    let W_I: int = {par['W_I']}
    let W_P: int = {par['W_P']}
    let D: int = {par['D']}
    let Q: int = {q4}
    let ap: int = 0 - W_P
"""
    body = _PEC_BODY if method == "pec" else _NOISY_BODY
    return _PREFIX + f"""  func main() type int {{
    let p: int = {p}
{header}    let aa: int = zeros({NPIX})
    let bb: int = zeros({NPIX})
{a_assign}
{b_assign}
    let pix: int = 0
    while pix < {NPIX} {{
      let a: int = aa[pix]
      let b: int = bb[pix]
      let sum: int = 0
      let sumsq: int = 0
      let k: int = 0
      while k < {n_per_pixel} {{
        let seed: int = pix * 10000000 + k + 1
{body}
        k += 1
      }}
      print_int(pix)
      print(" ")
      print_int(sum)
      print(" ")
      print_int(sumsq)
      print("\\n")
      pix += 1
    }}
    return 0
  }}
}}
"""


def parse_image_output(stdout: str, n_per_pixel: int):
    sums = [0] * NPIX
    sumsqs = [0] * NPIX
    counts = [0] * NPIX
    for line in stdout.splitlines():
        parts = line.split()
        if len(parts) == 3 and all(x.lstrip("-").isdigit() for x in parts):
            pix, s, q = (int(x) for x in parts)
            if 0 <= pix < NPIX:
                sums[pix] += s
                sumsqs[pix] += q
                counts[pix] += 1
    for pix in range(NPIX):
        assert counts[pix] == 1, (pix, counts[pix])
    return sums, sumsqs


def run_method(method: str, p: int, n_per_pixel: int, aa, bb):
    src = image_source(method, p, n_per_pixel, aa, bb)
    with tempfile.TemporaryDirectory() as td:
        path = Path(td) / "image.svl"
        path.write_text(src)
        proc = subprocess.run(
            [sys.executable, str(RUNNER), str(path)],
            cwd=ROOT, capture_output=True, text=True, check=True,
        )
    sums, sumsqs = parse_image_output(proc.stdout, n_per_pixel)
    n = n_per_pixel
    out = []
    if method == "noisy":
        for i in range(NPIX):
            mean_fid = sums[i] / n
            mean = mean_fid / 32768.0
            mean_sq = (sumsqs[i] / n) * (4096.0 * 4096.0) / (32768.0 * 32768.0)
            var = max(mean_sq - mean * mean, 0.0)
            out.append((mean, math.sqrt(var / n)))
    else:
        par = pec_params(p)
        q = par["Q"] * 4
        for i in range(NPIX):
            mean_w = sums[i] / n
            mean = q * mean_w / 32768.0
            var_w = max(sumsqs[i] / n - mean_w * mean_w, 0.0)
            out.append((mean, q * math.sqrt(var_w / n) / 32768.0))
    return out


def reshape8(values):
    return [values[i * 8:(i + 1) * 8] for i in range(8)]


def mae(recon, original=IMAGE):
    return sum(abs(recon[i][j] - original[i][j])
               for i in range(8) for j in range(8)) / 64.0


def run_image(p: int, n_per_pixel: int = 20000) -> dict:
    aa, bb = image_amplitudes(IMAGE)
    noisy = run_method("noisy", p, n_per_pixel, aa, bb)
    pec = run_method("pec", p, n_per_pixel, aa, bb)
    levels = [p, p // 2, p // 4]
    zne_runs = [noisy]
    for level in levels[1:]:
        zne_runs.append(run_method("noisy", level, n_per_pixel, aa, bb))
    zne = []
    for i in range(NPIX):
        points = [
            (levels[0], noisy[i][0], noisy[i][1]),
            (levels[1], zne_runs[1][i][0], zne_runs[1][i][1]),
            (levels[2], zne_runs[2][i][0], zne_runs[2][i][1]),
        ]
        est = zne_estimate(points, 2)
        zne.append((est["estimate"], est["sem"]))
    flat_noisy = [x[0] for x in noisy]
    flat_pec = [x[0] for x in pec]
    flat_zne = [x[0] for x in zne]
    return {
        "original": IMAGE,
        "noisy": reshape8(flat_noisy),
        "pec": reshape8(flat_pec),
        "zne": reshape8(flat_zne),
        "noisy_sem": [x[1] for x in noisy],
        "pec_sem": [x[1] for x in pec],
        "zne_sem": [x[1] for x in zne],
        "mae_noisy": mae(reshape8(flat_noisy)),
        "mae_pec": mae(reshape8(flat_pec)),
        "mae_zne": mae(reshape8(flat_zne)),
    }


def ascii_art(image) -> str:
    ramp = " .:-=+*#%@"
    lines = []
    for row in image:
        lines.append("".join(ramp[min(len(ramp) - 1, int(v * (len(ramp) - 1) + 0.5))]
                            for v in row))
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--p", type=int, default=500, help="noise level in per mille")
    ap.add_argument("--n-per-pixel", type=int, default=20000)
    args = ap.parse_args()

    res = run_image(args.p, args.n_per_pixel)
    print(f"Quantum image transmission: 8x8 heart, p={args.p}, "
          f"{args.n_per_pixel:,} shots/pixel (noisy/PEC), "
          f"{3 * args.n_per_pixel:,} for ZNE")
    for name in ("original", "noisy", "pec", "zne"):
        print()
        print(name.upper())
        print(ascii_art(res[name]))
    print()
    print(f"MAE vs original: noisy {res['mae_noisy']:.4f}  "
          f"PEC {res['mae_pec']:.4f}  ZNE {res['mae_zne']:.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())