#!/usr/bin/env python3
"""Generate the preset table for the MZI studio.

The studio ships a small set of exact SO(4) targets.  For each target this
script finds six real angles in [0, pi] that the six-MZI mesh realizes
(``synthesize_real``), then searches the shipped 129-point 0..pi table for
the best integer indices (``local_table_search``).  The generated JSON is
the browser's preset table; ``verify.py`` checks that the compiled SVL
module reproduces the table and qsim models for every preset.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
import mesh_synth as ms  # pyright: ignore[reportMissingImports]

Q = 10000
PI = math.pi


def rot(i: int, j: int, angle: float) -> np.ndarray:
    r = np.eye(4)
    c, s = math.cos(angle), math.sin(angle)
    r[i, i] = c
    r[i, j] = -s
    r[j, i] = s
    r[j, j] = c
    return r


def block(*pairs: tuple[int, int, float]) -> np.ndarray:
    out = np.eye(4)
    for i, j, angle in pairs:
        out = rot(i, j, angle) @ out
    return out


def make_preset(
    *,
    pid: str,
    label: str,
    family: str,
    description: str,
    target: np.ndarray,
    angles: list[float],
    table: str = "129",
) -> dict:
    cos_tab, sin_tab = ms.load_tables() if table == "129" else ms.load_tables_2pi()
    max_index = 128 if table == "129" else 256
    idx0 = [min(max_index, max(0, int(round(a * 128.0 / PI)))) for a in angles]
    idx, err = ms.local_table_search(idx0, target, cos_tab, sin_tab, max_index=max_index)
    # The exact angles are the design; the table indices are the shipped
    # fixed-point approximation.  Keep both distinct in the JSON.
    return {
        "id": pid,
        "label": label,
        "family": family,
        "description": description,
        "angles": [float(a) for a in angles],
        "indices": [int(x) for x in idx],
        "target": [[float(x) for x in row] for row in target],
        "table_points": 129 if table == "129" else 257,
        "table_range_pi": table == "129",
        "table_err": float(err),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(Path(__file__).with_name("site") / "presets.json"))
    args = ap.parse_args()

    named = [
        make_preset(
            pid="splitter",
            label="50/50 splitter",
            family="splitter",
            description="A 50/50 beam splitter on modes 0 and 1; modes 2 and 3 pass through.",
            target=block((0, 1, PI / 4)),
            angles=[PI / 4, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        make_preset(
            pid="phase",
            label="Phase plate",
            family="phase",
            description=(
                "A real 2-mode phase plate on modes 2 and 3 (0.90 rad). "
                "The studio mesh is real SO(4), so this is the phase-shifting "
                "rotation it can realize; a complex single-mode phase is not representable."
            ),
            target=block((2, 3, 0.9)),
            angles=[0.0, 0.9, 0.0, 0.0, 0.0, 0.0],
        ),
        make_preset(
            pid="mixer",
            label="Two-mode mixer",
            family="mixer",
            description="A 50/50 mixer on the central pair, modes 1 and 2.",
            target=block((1, 2, PI / 4)),
            angles=[0.0, 0.0, PI / 4, 0.0, 0.0, 0.0],
        ),
    ]

    rng = np.random.default_rng(20261208)
    candidates = []
    attempts = 0
    while len(candidates) < 40 and attempts < 240:
        attempts += 1
        a = rng.normal(size=(4, 4))
        q, r = np.linalg.qr(a)
        q = q @ np.diag(np.sign(np.diag(r)))
        if np.linalg.det(q) < 0:
            q[:, 0] *= -1.0
        # Prefer targets with an exact six-angle solution in the 0..pi chamber.
        err, angles = ms.synthesize_real(q, starts=8, seed=attempts, lower=0.0, upper=PI)
        if err > 1e-9:
            continue
        preset = make_preset(
            pid=f"random{len(candidates) + 1}",
            label=f"Random SO(4) {len(candidates) + 1}",
            family="random",
            description=(
                "A random real 4x4 rotation (det +1), synthesized in the six-angle "
                "0..pi chamber. The indices are the best 129-point table approximation."
            ),
            target=q,
            angles=[float(x) for x in angles],
        )
        candidates.append(preset)
    # Keep the four cleanest random targets; the studio's point is the
    # fixed-point table error, so do not advertise a worst-fit sample.
    randoms = sorted(candidates, key=lambda p: p["table_err"])[:4]
    for i, p in enumerate(randoms, 1):
        p["id"] = f"random{i}"
        p["label"] = f"Random SO(4) {i}"

    presets = named + randoms
    doc = {
        "schema": "qmesh-studio-presets/1",
        "table": {"points": 129, "range": "0..pi", "q": Q},
        "matrix_convention": "rows=output mode, columns=input mode; columns are one-photon amplitudes",
        "presets": presets,
    }
    out = Path(args.out)
    out.write_text(json.dumps(doc, indent=2, sort_keys=False) + "\n")
    print(f"wrote {out} ({len(presets)} presets)")
    for p in presets:
        print(f"  {p['id']:8s} table_err={p['table_err']:.3e} indices={p['indices']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())