"""Integration and model tests for the photonic Q-Minsky machine in SVL.

The example is compiled and run through the real SVL WASM backend.  The expected
transcript is checked against two independent things:

* a plain-Python model of the same inc/dec and Q-seeding arithmetic (C-style
  truncating division, xorshift32, and the threshold branch), and
* the closed-form cos^2 table identity.

A separate test feeds the machine's operation sequence to SVL's H35
time-travel debugger, jumps into the middle (the C-section q_seed), replays
forward, and steps back to the same state.

The feed-forward example adds a measurement-controlled phase kick, and the
generator emits self-checking mesh modules that are compiled and checked too.
The MZI example adds a phase scan, input-port complementarity, and a 4-mode
mesh checked against an independent model and its orthonormality.
The teleportation example adds a 3-qubit Bell-pair teleportation circuit and
checks all four feedforward syndromes against an independent model. It also
checks the no-communication reduced state and a Pauli-noise fidelity table
against the same model.
"""

import math
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "photonic_qminsky.svl"
EXAMPLE_FF = ROOT / "examples" / "photonic_qminsky_ff.svl"
EXAMPLE_MZI = ROOT / "examples" / "photonic_qminsky_mzi.svl"

M = (1 << 31) - 1


# ---------------------------------------------------------------------------
# Independent model (deliberately not importing the SVL implementation)
# ---------------------------------------------------------------------------

def xs31(s: int) -> int:
    x = s & M
    x ^= (x << 13) & M
    x ^= x >> 17
    x ^= (x << 5) & M
    return x & M


def sdiv(a: int, b: int) -> int:
    """Truncating integer division, as the SVL i32 backend does."""
    q = abs(a) // abs(b)
    return -q if (a < 0) != (b < 0) else q


def example_table(path: Path = EXAMPLE) -> list:
    text = path.read_text()
    m = re.search(r"let table: int = \[(.*?)\]", text, re.S)
    assert m, "example table not found"
    return [int(x) for x in m.group(1).split(",")]


def mzi_tables(path: Path = EXAMPLE_MZI):
    text = path.read_text()

    def one(name: str):
        m = re.search(rf"let {name}: int = \[(.*?)\]", text, re.S)
        assert m, f"{name} table not found"
        return [int(x) for x in m.group(1).split(",")]

    return one("table"), one("cos_tab"), one("sin_tab")


def make_q_seed(table: list):
    def shift_i(low: int, ctl: int) -> int:
        return (173 * low + 419 * ctl) * 128 // 6283

    def gate(ps: int, sh: int) -> int:
        s2 = (ps + ((sh << 24) & M)) & M
        i = s2 >> 24
        frac = (s2 >> 14) & 1023
        assert i + 1 < len(table)
        return table[i] + sdiv((table[i + 1] - table[i]) * frac, 1024)

    def q_seed(ctr: list, ctl: list, reg: int, bp: int, seed: int) -> dict:
        sh = shift_i(ctr[reg], ctl[reg])
        ps = xs31(seed + 19088743)
        ts = xs31(seed + 165559113)
        ones = sump = 0
        minp, maxp = 10000, 0
        for _ in range(bp):
            ps = xs31(ps)
            ts = xs31(ts)
            p = gate(ps, sh)
            thr = (ts >> 20) & 4095
            if thr * 10000 < p * 4096:
                ones += 1
            sump += p
            minp = min(minp, p)
            maxp = max(maxp, p)
        return {"count": bp, "ones": ones, "sump": sump,
                "minp": minp, "maxp": maxp}

    return q_seed


def ff_stats(table: list, ctr: list, ctl: list, ra: int, rb: int,
             bp: int, sa: int, sb: int, use_control: int) -> dict:
    """Model of the feed-forward combinator: A's bit advances B's phase."""
    def shift_i(low: int, ctl: int) -> int:
        return (173 * low + 419 * ctl) * 128 // 6283

    def gate(ps: int, sh: int) -> int:
        s2 = (ps + ((sh << 24) & M)) & M
        i = s2 >> 24
        frac = (s2 >> 14) & 1023
        assert i + 1 < len(table)
        return table[i] + sdiv((table[i + 1] - table[i]) * frac, 1024)

    sh_a = shift_i(ctr[ra], ctl[ra])
    sh_b = shift_i(ctr[rb], ctl[rb])
    ps_a = xs31(sa + 19088743)
    ts_a = xs31(sa + 165559113)
    ps_b = xs31(sb + 19088743)
    ts_b = xs31(sb + 165559113)
    ones = sump = 0
    minp, maxp = 10000, 0
    for _ in range(bp):
        ps_a = xs31(ps_a)
        ts_a = xs31(ts_a)
        p_a = gate(ps_a, sh_a)
        thr_a = (ts_a >> 20) & 4095
        bit_a = 1 if thr_a * 10000 < p_a * 4096 else 0
        ps_b = xs31(ps_b)
        ts_b = xs31(ts_b)
        ctrl = bit_a if use_control == 1 else 0
        p_out = gate(ps_b, sh_b + ctrl)
        thr_b = (ts_b >> 20) & 4095
        if thr_b * 10000 < p_out * 4096:
            ones += 1
        sump += p_out
        minp = min(minp, p_out)
        maxp = max(maxp, p_out)
    return {"count": bp, "ones": ones, "sump": sump,
            "minp": minp, "maxp": maxp}


def apply_rot(amps: list, i: int, j: int, c: int, s: int) -> None:
    a, b = amps[i], amps[j]
    amps[i] = sdiv(c * a - s * b, 10000)
    amps[j] = sdiv(s * a + c * b, 10000)


def mesh4(amps: list, cos_tab: list, sin_tab: list, angles: list) -> None:
    for i, j, idx in [(0, 1, angles[0]), (2, 3, angles[1]),
                     (1, 2, angles[2]), (0, 1, angles[3]),
                     (2, 3, angles[4]), (1, 2, angles[5])]:
        apply_rot(amps, i, j, cos_tab[idx], sin_tab[idx])


def inc(ctr: list, ctl: list, reg: int, n: int, bits: int) -> int:
    old = ctr[reg]
    new = (old + 1) % n
    ctr[reg] = new
    if old == n - 1:
        ctl[reg] = (ctl[reg] + 1) & ((1 << bits) - 1)
    return new


def dec_to(ctr: list, ctl: list, reg: int, n: int, bits: int,
           target: int, max_iter: int) -> int:
    mask = (1 << bits) - 1
    iters = 0
    while not (ctl[reg] == 0 and ctr[reg] == target) and iters < max_iter:
        if ctr[reg] == 0:
            ctl[reg] = (ctl[reg] - 1) & mask
            ctr[reg] = n - 1
        else:
            ctr[reg] -= 1
        iters += 1
    if ctl[reg] == 0 and ctr[reg] == target:
        return iters
    return -1


# ---------------------------------------------------------------------------
# Transcript helpers
# ---------------------------------------------------------------------------

def run_example_file(path: Path):
    return subprocess.run(
        [sys.executable, "examples/run_example.py", str(path)],
        cwd=ROOT, capture_output=True, text=True,
    )


def run_example():
    return run_example_file(EXAMPLE)


def parse_transcript(out: str) -> dict:
    vals = {}
    for line in out.splitlines():
        m = re.fullmatch(r"([A-Za-z0-9_]+)=(-?\d+)", line.strip())
        if m:
            vals[m.group(1)] = int(m.group(2))
    return vals


EXPECTED = {
    "A_ctl_pre": 1, "A0": 1, "A1": 2, "A2": 3, "A3": 0, "A4": 1,
    "A_ctl_post": 0, "A_dec": 5, "A_ctr": 0, "A_ctl0": 0,
    "B_ctr_pre": 6, "B_ctl_pre": 2, "B_dec": 17,
    "B_ctr_post": 3, "B_ctl_post": 0,
    "C_count": 8, "C_ones": 7, "C_mean": 5352,
    "C_min": 318, "C_max": 9684, "C_unchanged": 1,
    "D_same_ones": 1, "D_same_sum": 1, "D_diff_ones": 1,
}

FF_EXPECTED = {
    "F0_count": 6, "F0_ones": 5, "F0_sump": 27321,
    "F0_min": 124, "F0_max": 9959, "F0_mean": 4553,
    "F1_count": 6, "F1_ones": 4, "F1_sump": 26978,
    "F1_min": 76, "F1_max": 9984, "F1_mean": 4496,
    "F2_sump": 28924, "F2_ones": 5, "F2_min": 338, "F2_max": 9290,
    "F3_sump": 27330, "F3_ones": 4, "F3_min": 76, "F3_max": 9959,
}


def test_example_runs_and_self_checks(wasmtime_module):
    proc = run_example()
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    assert "returned 0" in proc.stdout
    assert parse_transcript(proc.stdout) == EXPECTED


def test_feed_forward_example_runs_and_self_checks(wasmtime_module):
    proc = run_example_file(EXAMPLE_FF)
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    assert "returned 0" in proc.stdout
    assert parse_transcript(proc.stdout) == FF_EXPECTED


def test_feed_forward_matches_independent_model(wasmtime_module):
    table = example_table(EXAMPLE_FF)
    assert table == example_table()
    ctr = [0, 0, 0, 0]
    ctl = [0, 0, 0, 0]
    ctl[2] = 2
    f0 = ff_stats(table, ctr, ctl, 1, 2, 6, 42, 42, 0)
    f1 = ff_stats(table, ctr, ctl, 1, 2, 6, 42, 42, 1)
    f2 = ff_stats(table, ctr, ctl, 1, 2, 6, 42, 43, 1)
    f3 = ff_stats(table, ctr, ctl, 1, 2, 6, 43, 42, 1)
    assert f0 == {"count": 6, "ones": 5, "sump": 27321,
                  "minp": 124, "maxp": 9959}
    assert f1 == {"count": 6, "ones": 4, "sump": 26978,
                  "minp": 76, "maxp": 9984}
    assert f2 == {"count": 6, "ones": 5, "sump": 28924,
                  "minp": 338, "maxp": 9290}
    assert f3 == {"count": 6, "ones": 4, "sump": 27330,
                  "minp": 76, "maxp": 9959}
    # The control stream actually changes the target stream.
    assert f0["sump"] != f1["sump"]
    assert f1["sump"] != f2["sump"]
    assert f1["sump"] != f3["sump"]


def test_feed_forward_is_deterministic(wasmtime_module):
    first = run_example_file(EXAMPLE_FF)
    second = run_example_file(EXAMPLE_FF)
    assert first.returncode == 0 and second.returncode == 0
    assert first.stdout == second.stdout


def test_generated_mesh_runs_and_matches_model(wasmtime_module, tmp_path):
    gen = ROOT / "tools" / "gen_photonic_mesh.py"
    for regs, steps, seed in [(4, 10, 7), (5, 13, 99), (1, 0, 5)]:
        out = tmp_path / f"mesh_{regs}_{steps}_{seed}.svl"
        gen_proc = subprocess.run(
            [sys.executable, str(gen), "--regs", str(regs),
             "--steps", str(steps), "--seed", str(seed), "--out", str(out)],
            cwd=ROOT, capture_output=True, text=True,
        )
        assert gen_proc.returncode == 0, gen_proc.stderr
        proc = run_example_file(out)
        assert proc.returncode == 0, proc.stderr
        assert "RESULT OK" in proc.stdout, proc.stdout
        vals = parse_transcript(proc.stdout)

        table = example_table()
        ctr = [0] * regs
        ctl = [0] * regs
        for _ in range(steps):
            for r in range(regs):
                inc(ctr, ctl, r, 4, 2)
        stats = make_q_seed(table)(ctr, ctl, regs - 1, 8, seed)
        expected = {}
        for r in range(regs):
            expected[f"c{r}"] = ctr[r]
            expected[f"k{r}"] = ctl[r]
        expected.update({
            "q_count": stats["count"],
            "q_ones": stats["ones"],
            "q_mean": stats["sump"] // stats["count"],
            "q_min": stats["minp"],
            "q_max": stats["maxp"],
        })
        assert vals == expected


def test_mzi_scan_matches_table_and_exact_cosine(wasmtime_module):
    table, _, _ = mzi_tables()
    proc = run_example_file(EXAMPLE_MZI)
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    vals = parse_transcript(proc.stdout)
    for i in [0, 16, 32, 48, 64, 80, 96, 112, 128]:
        assert vals[f"mz{i}_p0"] == table[i]
        assert vals[f"mz{i}_p1"] == 10000 - table[i]
        assert vals[f"mz{i}_p0"] + vals[f"mz{i}_p1"] == 10000
        exact0 = int(round(10000 * math.cos(math.pi * i / 128) ** 2))
        assert vals[f"mz{i}_p0"] == exact0
        assert vals[f"mz{i}_p1"] == 10000 - exact0
    # Fringe: 50/50 at phi = pi/2 and 3*pi/2, dark at pi.
    assert vals["mz32_p0"] == 5000 and vals["mz96_p0"] == 5000
    assert vals["mz64_p0"] == 0 and vals["mz64_p1"] == 10000


def test_mzi_input_port_complementarity(wasmtime_module):
    table, _, _ = mzi_tables()
    proc = run_example_file(EXAMPLE_MZI)
    assert proc.returncode == 0, proc.stderr
    vals = parse_transcript(proc.stdout)
    for i in [0, 32, 64, 96, 128]:
        a = vals[f"port{i}_in0"]
        b = vals[f"port{i}_in1"]
        assert a == table[i]
        assert b == 10000 - table[i]
        assert a + b == 10000
    assert vals["port32_in0"] == 5000 and vals["port32_in1"] == 5000
    assert vals["port64_in0"] == 0 and vals["port64_in1"] == 10000


def test_mesh_matches_model_and_is_orthogonal(wasmtime_module):
    _, cos_tab, sin_tab = mzi_tables()
    proc = run_example_file(EXAMPLE_MZI)
    assert proc.returncode == 0, proc.stderr
    vals = parse_transcript(proc.stdout)
    angles = [10, 20, 30, 40, 50, 60]
    matrix = []
    for b in range(4):
        amps = [0, 0, 0, 0]
        amps[b] = 10000
        mesh4(amps, cos_tab, sin_tab, angles)
        matrix.append(amps[:])
        for a in range(4):
            assert vals[f"m{b}{a}"] == amps[a]
        probs = [(amps[a] * amps[a]) // 10000 for a in range(4)]
        assert 9990 <= sum(probs) <= 10010

    # M^T M must be 10000^2 * I up to fixed-point truncation.
    gram = [[sum(matrix[k][i] * matrix[k][j] for k in range(4))
             for j in range(4)] for i in range(4)]
    for i in range(4):
        assert abs(gram[i][i] - 10000 ** 2) < 60000
        for j in range(4):
            if i != j:
                assert abs(gram[i][j]) < 20000


def test_mzi_is_deterministic(wasmtime_module):
    first = run_example_file(EXAMPLE_MZI)
    second = run_example_file(EXAMPLE_MZI)
    assert first.returncode == 0 and second.returncode == 0
    assert first.stdout == second.stdout


def test_table_is_exact_cosine_squared(wasmtime_module):
    table = example_table()
    assert len(table) == 129
    for i, v in enumerate(table):
        expected = int(round(10000 * math.cos(math.pi * i / 128) ** 2))
        assert v == expected, (i, v, expected)


def test_q_seed_matches_independent_model(wasmtime_module):
    table = example_table()
    q_seed = make_q_seed(table)
    ctr = [0, 0, 5, 0]
    ctl = [0, 0, 2, 0]
    stats = q_seed(ctr, ctl, 2, 8, 42)
    assert stats == {"count": 8, "ones": 7, "sump": 42817,
                     "minp": 318, "maxp": 9684}
    # The transcript's mean is the Q10000 sum divided by the branch count.
    assert stats["sump"] // stats["count"] == 5352


def test_inc_dec_matches_independent_model(wasmtime_module):
    ctr, ctl = [0] * 4, [0] * 4
    seen = [inc(ctr, ctl, 0, 4, 2) for _ in range(5)]
    assert seen == [1, 2, 3, 0, 1]
    assert ctl[0] == 1
    assert dec_to(ctr, ctl, 0, 4, 2, 0, 100) == 5
    assert ctr[0] == 0 and ctl[0] == 0

    ctr, ctl = [0] * 4, [0] * 4
    for _ in range(20):
        inc(ctr, ctl, 1, 7, 3)
    assert ctr[1] == 6 and ctl[1] == 2
    assert dec_to(ctr, ctl, 1, 7, 3, 3, 100) == 17
    assert ctr[1] == 3 and ctl[1] == 0


def test_q_seed_is_deterministic_and_seed_sensitive(wasmtime_module):
    table = example_table()
    q_seed = make_q_seed(table)
    ctr, ctl = [0, 0, 5, 0], [0, 0, 2, 0]
    s1 = q_seed(ctr, ctl, 2, 8, 42)
    s2 = q_seed(ctr, ctl, 2, 8, 42)
    s3 = q_seed(ctr, ctl, 2, 8, 43)
    assert s1 == s2
    assert s3["ones"] != s1["ones"]


# ---------------------------------------------------------------------------
# Quantum-Ry seeding (photonic_qminsky_qsim.svl): the cos^2(pi*u) gate is a real
# Ry(2*pi*u) on an f32 statevector instead of the table + interpolation.
# ---------------------------------------------------------------------------

QSIM_EXAMPLE = ROOT / "examples" / "photonic_qminsky_qsim.svl"


def numpy_qsim_p(ps: int, sh: int) -> int:
    """float64 reference for the Ry gate: round(10000 * cos^2(pi*u))."""
    s2 = (ps + ((sh << 24) & M)) & M
    u = s2 >> 14
    return int(round(10000 * math.cos(math.pi * u / 131072) ** 2))


def numpy_table_gate(table: list, ps: int, sh: int) -> int:
    s2 = (ps + ((sh << 24) & M)) & M
    i = s2 >> 24
    frac = (s2 >> 14) & 1023
    return table[i] + sdiv((table[i + 1] - table[i]) * frac, 1024)


def numpy_q_seed_qsim(ctr: list, ctl: list, reg: int, bp: int, seed: int) -> dict:
    def shift_i(low: int, ctl: int) -> int:
        return (173 * low + 419 * ctl) * 128 // 6283
    sh = shift_i(ctr[reg], ctl[reg])
    ps = xs31(seed + 19088743)
    ts = xs31(seed + 165559113)
    ones = sump = 0
    minp, maxp = 10000, 0
    for _ in range(bp):
        ps = xs31(ps)
        ts = xs31(ts)
        p = numpy_qsim_p(ps, sh)
        thr = (ts >> 20) & 4095
        if thr * 10000 < p * 4096:
            ones += 1
        sump += p
        minp = min(minp, p)
        maxp = max(maxp, p)
    return {"count": bp, "ones": ones, "sump": sump, "minp": minp, "maxp": maxp}


def test_qsim_seeding_matches_numpy_and_table(wasmtime_module):
    proc = run_example_file(QSIM_EXAMPLE)
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    v = parse_transcript(proc.stdout)

    table = example_table()
    np_q = numpy_q_seed_qsim([0, 0, 5, 0], [0, 0, 2, 0], 2, 8, 42)
    t_q = make_q_seed(table)([0, 0, 5, 0], [0, 0, 2, 0], 2, 8, 42)

    # The SVL float32 Ry matches the independent float64 Ry exactly on this config.
    assert (v["Q_ones"], v["Q_sump"], v["Q_min"], v["Q_max"]) == (
        np_q["ones"], np_q["sump"], np_q["minp"], np_q["maxp"])
    # The in-example table reference matches the independent table model.
    assert (v["T_ones"], v["T_sump"], v["T_min"], v["T_max"]) == (
        t_q["ones"], t_q["sump"], t_q["minp"], t_q["maxp"])

    # The two gates are the same machine: same branch count, no flips, tiny deviation.
    assert v["Q_ones"] == v["T_ones"]
    assert v["Q_flips"] == 0
    assert v["Q_worstdev"] <= 4
    # The Ry statevector is norm-preserving (unitarity) across the sweep.
    assert v["Q_normdev"] == 0
    assert abs(v["Q_sump"] - v["T_sump"]) <= 4 * 8
    assert abs(v["Q_min"] - v["T_min"]) <= 4
    assert abs(v["Q_max"] - v["T_max"]) <= 4


def test_qsim_is_deterministic(wasmtime_module):
    first = run_example_file(QSIM_EXAMPLE)
    second = run_example_file(QSIM_EXAMPLE)
    assert first.returncode == 0 and second.returncode == 0
    assert first.stdout == second.stdout


def test_qsim_gate_is_unitary(wasmtime_module):
    """The Ry rotation must be a valid quantum gate: the statevector built in
    SVL is norm-preserving (Q_normdev == 0), and independently the Ry matrix
    is orthogonal with |0> seeding satisfying cos^2 + sin^2 = 1, so the Q10000
    |0>/|1> probabilities complement to 10000."""
    proc = run_example_file(QSIM_EXAMPLE)
    assert proc.returncode == 0, proc.stderr
    v = parse_transcript(proc.stdout)
    assert v["Q_normdev"] == 0

    for low in range(6):
        for ctl in range(3):
            sh = (173 * low + 419 * ctl) * 128 // 6283
            for seed in range(50):
                ps = xs31(seed + 19088743)
                for _ in range(8):
                    ps = xs31(ps)
                    s2 = (ps + ((sh << 24) & M)) & M
                    u = s2 >> 14
                    p0 = numpy_qsim_p(ps, sh)
                    p1 = int(round(10000 * math.sin(math.pi * u / 131072) ** 2))
                    # |0>/|1> Q10000 probabilities complement to 10000 (allow 1
                    # for independent rounding).
                    assert abs(p0 + p1 - 10000) <= 1
                    # The Ry 2x2 matrix is orthogonal: it preserves the norm of
                    # a general unit vector, not just |0>.
                    c = math.cos(math.pi * u / 131072)
                    s = math.sin(math.pi * u / 131072)
                    n2 = (0.6 * c - 0.8 * s) ** 2 + (0.6 * s + 0.8 * c) ** 2
                    assert abs(n2 - 1.0) < 1e-9


def test_qsim_full_machine(wasmtime_module):
    """The example now drives the whole register machine (sections A-E), not
    just the C seed.  Verify the new aggregate fields and independently
    reproduce the qsim-vs-table full-machine comparison (per-seed branch
    decisions must match; sums stay close), plus the determinism/sensitivity/
    register-untouched invariants."""
    proc = run_example_file(QSIM_EXAMPLE)
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    v = parse_transcript(proc.stdout)
    assert v["F_reg_ok"] == 2      # A (inc/dec reg0) and B (20x inc reg1)
    assert v["F_full_ok"] == 1     # C/D/E invariants all hold

    table = example_table()
    ctr = [0, 0, 5, 0]
    ctl = [0, 0, 2, 0]

    # Per-seed qsim-vs-table full-machine comparison, seeds 42..49: the branch
    # decisions must match exactly (0 ones-flips) and the sums stay within the
    # per-sample bound * 8.
    flips = 0
    worst = 0
    for seed in range(42, 50):
        t = make_q_seed(table)(ctr, ctl, 2, 8, seed)
        q = numpy_q_seed_qsim(ctr, ctl, 2, 8, seed)
        assert t["ones"] == q["ones"]
        if t["ones"] != q["ones"]:
            flips += 1
        worst = max(worst, abs(t["sump"] - q["sump"]))
    assert flips == 0
    assert worst <= 32

    # Determinism (same seed -> same stats) and sensitivity (different seed ->
    # different ones), and the seed does not mutate the register/control.
    a = numpy_q_seed_qsim(ctr, ctl, 2, 8, 42)
    b = numpy_q_seed_qsim(ctr, ctl, 2, 8, 42)
    c = numpy_q_seed_qsim(ctr, ctl, 2, 8, 43)
    assert a == b
    assert a["ones"] != c["ones"]
    snap = (list(ctr), list(ctl))
    numpy_q_seed_qsim(ctr, ctl, 2, 8, 42)
    assert (ctr, ctl) == snap


def test_qsim_gate_agrees_with_table_across_sweep():
    """The Ry gate tracks the table to <=3/10000 across a broad sweep of
    register configs and seeds (method validation).

    Branch flips are rare and are exactly the points where the table's
    interpolation error crosses a decision threshold -- there the qsim (exact
    cos^2) is the correct side and the table is the approximation, so the gate
    is not asserted to agree bit-for-bit everywhere, only to be within 3/10000
    on every sample with flips vanishingly rare."""
    table = example_table()
    worst = 0
    flips = 0
    for low in range(6):
        for ctl in range(3):
            sh = (173 * low + 419 * ctl) * 128 // 6283
            for seed in range(200):
                ps = xs31(seed + 19088743)
                ts = xs31(seed + 165559113)
                for _ in range(8):
                    ps = xs31(ps)
                    ts = xs31(ts)
                    p = numpy_qsim_p(ps, sh)
                    t = numpy_table_gate(table, ps, sh)
                    thr = (ts >> 20) & 4095
                    if abs(p - t) > worst:
                        worst = abs(p - t)
                    if (thr * 10000 < p * 4096) != (thr * 10000 < t * 4096):
                        flips += 1
    assert worst <= 3
    # Flips are table-approximation boundary crossings, not systematic: a
    # handful out of tens of thousands of samples.
    assert flips < 100


def test_example_is_deterministic_across_processes(wasmtime_module):
    first = run_example()
    second = run_example()
    assert first.returncode == 0 and second.returncode == 0
    assert first.stdout == second.stdout


def test_false_assert_actually_traps(wasmtime_module):
    """The machine's asserts are compiled to a trap, not documentation."""
    from svl.compiler_wasm import compile_file_to_wasm
    from tests.conftest import run_main

    wat = compile_file_to_wasm(
        "module m { func main() type int { assert 1 == 2 return 0 } }")
    with pytest.raises(Exception):
        run_main(wasmtime_module, wat)


# ---------------------------------------------------------------------------
# H35 time travel: jump into the middle, replay, and step back
# ---------------------------------------------------------------------------

def test_time_travel_jump_and_replay(wasmtime_module):
    from svl.time_travel import (ExecutionEvent, ExecutionTrace, EventType,
                                TimeTravelDebugger)

    table = example_table()
    q_seed = make_q_seed(table)

    trace = ExecutionTrace(program_hash="photonic_qminsky_h35", start_time=0.0)

    def op(label: str, name: str, operands, state: dict):
        trace.add_event(ExecutionEvent(
            EventType.FUNCTION_CALL, 0.0, 0,
            function_name=name, operands=list(operands)))
        trace.add_event(ExecutionEvent(
            EventType.SNAPSHOT, 0.0, 0, snapshot_data={"label": label, **state}))

    # Section A: five increments on register 0 (mod 4, 2-bit control), then
    # decrement to (0, 0).
    ctr, ctl = [0] * 4, [0] * 4
    for k in range(5):
        inc(ctr, ctl, 0, 4, 2)
        op(f"A{k}", "inc", (0, 4, 2), {"ctr": ctr[:], "ctl": ctl[:]})
    dec_to(ctr, ctl, 0, 4, 2, 0, 100)
    op("A_dec", "dec_to", (0, 4, 2, 0, 100), {"ctr": ctr[:], "ctl": ctl[:]})

    # Section B: twenty increments on register 1 (mod 7, 3-bit control), then
    # decrement to (3, 0).
    ctr, ctl = [0] * 4, [0] * 4
    for _ in range(20):
        inc(ctr, ctl, 1, 7, 3)
    op("B_pre", "inc", (1, 7, 3), {"ctr": ctr[:], "ctl": ctl[:]})
    dec_to(ctr, ctl, 1, 7, 3, 3, 100)
    op("B_dec", "dec_to", (1, 7, 3, 3, 100), {"ctr": ctr[:], "ctl": ctl[:]})

    # Section C: register-aware q-seeding.  This is the middle of the run.
    ctr_c, ctl_c = [0, 0, 5, 0], [0, 0, 2, 0]
    stats_c = q_seed(ctr_c, ctl_c, 2, 8, 42)
    op("C_q_seed", "q_seed", (2, 8, 42), {"stats": stats_c})

    # Section D: determinism and seed sensitivity.
    stats_d = q_seed(ctr_c, ctl_c, 2, 8, 42)
    stats_e = q_seed(ctr_c, ctl_c, 2, 8, 43)
    op("D_same", "q_seed", (2, 8, 42), {"stats": stats_d})
    op("D_diff", "q_seed", (2, 8, 43), {"stats": stats_e})

    dbg = TimeTravelDebugger(trace)
    assert dbg.jump_to_function_call("q_seed", 1)          # the C call
    assert dbg.current_index > 0

    # Replay forward to the end and read the last snapshot.
    seen = None
    while dbg.current_index < len(trace.events):
        dbg.step_forward()
        ev = trace.events[dbg.current_index - 1]
        if ev.event_type == EventType.SNAPSHOT:
            seen = ev.snapshot_data
    assert seen is not None and seen["label"] == "D_diff"
    assert seen["stats"] == stats_e

    # Jump back to the C q_seed and replay the same suffix.
    assert dbg.jump_to_function_call("q_seed", 1)
    c_snapshot = None
    while dbg.current_index < len(trace.events):
        dbg.step_forward()
        ev = trace.events[dbg.current_index - 1]
        if ev.event_type == EventType.SNAPSHOT and ev.snapshot_data["label"] == "C_q_seed":
            c_snapshot = ev.snapshot_data
            break
    assert c_snapshot is not None, "C_q_seed snapshot not found on replay"
    assert c_snapshot["stats"] == stats_c

    # Step backward from the end of the trace to the same C state.
    assert dbg.jump_to(len(trace.events) - 1)
    c_snapshot2 = None
    while dbg.current_index > 0:
        dbg.step_backward()
        ev = trace.events[dbg.current_index]
        if ev.event_type == EventType.SNAPSHOT and ev.snapshot_data["label"] == "C_q_seed":
            c_snapshot2 = ev.snapshot_data
            break
    assert c_snapshot2 is not None, "C_q_seed snapshot not found walking backward"
    assert c_snapshot2["stats"] == stats_c


# ---------------------------------------------------------------------------
# Photonic qubit teleportation (3-qubit circuit, Q15 state vector)
# ---------------------------------------------------------------------------

TELEPORT_EXAMPLE = ROOT / "examples" / "photonic_qminsky_teleport.svl"

# (q0 amplitude, q1 amplitude, seed1, seed2).  The last two columns pick the
# four Bell-measurement syndromes: 00, 01, 10, 11 all occur below.
TELEPORT_CASES = [
    (32768, 0, 1, 2),          # |0>,  syndrome 01
    (0, 32768, 3, 4),          # |1>,  syndrome 10
    (23170, 23170, 1, 1),      # |+>,  syndrome 00
    (23170, 23170, 2, 2),      # |+>,  syndrome 11
    (23170, 23170, 2, 1),      # |+>,  syndrome 10
    (19661, 26214, 11, 12),    # cos(0.6)|0> + sin(0.6)|1>, syndrome 10
    (32768, 0, 13, 14),        # |0>,  syndrome 01
    (0, 32768, 15, 16),        # |1>,  syndrome 10
]


def tele_isqrt(n: int) -> int:
    lo, hi = 0, 46340
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if mid * mid <= n:
            lo = mid
        else:
            hi = mid - 1
    return lo


def tele_hadamard(amps, q: int) -> None:
    base = 1 << (2 - q)
    i = 0
    while i < 8:
        if (i & base) == 0:
            j = i | base
            a, b = amps[i], amps[j]
            amps[i] = sdiv(23170 * (a + b), 32768)
            amps[j] = sdiv(23170 * (a - b), 32768)
        i += 1


def tele_cnot(amps, c: int, t: int) -> None:
    bc = 1 << (2 - c)
    bt = 1 << (2 - t)
    i = 0
    while i < 8:
        if ((i & bc) != 0) and ((i & bt) == 0):
            j = i ^ bt
            amps[i], amps[j] = amps[j], amps[i]
        i += 1


def tele_pauli_x(amps, q: int) -> None:
    bt = 1 << (2 - q)
    i = 0
    while i < 8:
        if (i & bt) == 0:
            j = i | bt
            amps[i], amps[j] = amps[j], amps[i]
        i += 1


def tele_pauli_z(amps, q: int) -> None:
    bt = 1 << (2 - q)
    for i in range(8):
        if i & bt:
            amps[i] = -amps[i]


def tele_measure(amps, q: int, seed: int) -> int:
    """Z measurement with the SVL xs31 seed (low 15 bits) and renormalization."""
    base = 1 << (2 - q)
    p0 = p1 = 0
    i = 0
    while i < 8:
        prob = (amps[i] * amps[i]) // 32768
        if (i & base) == 0:
            p0 += prob
        else:
            p1 += prob
        i += 1
    r = xs31(seed) & 32767
    m = 0 if r < p0 else 1
    i = 0
    while i < 8:
        if ((i >> (2 - q)) & 1) != m:
            amps[i] = 0
        i += 1
    norm2 = 0
    i = 0
    while i < 8:
        if ((i >> (2 - q)) & 1) == m:
            norm2 += amps[i] * amps[i]
        i += 1
    scale = 1073741824 // tele_isqrt(norm2)
    i = 0
    while i < 8:
        if ((i >> (2 - q)) & 1) == m:
            amps[i] = sdiv(amps[i] * scale, 32768)
        i += 1
    return m


def teleport_model(a: int, b: int, seed1: int, seed2: int):
    """Independent model of examples/photonic_qminsky_teleport.svl."""
    amps = [0] * 8
    amps[0], amps[4] = a, b
    tele_hadamard(amps, 1)
    tele_cnot(amps, 1, 2)
    tele_cnot(amps, 0, 1)
    tele_hadamard(amps, 0)
    m1 = tele_measure(amps, 0, seed1)
    m2 = tele_measure(amps, 1, seed2)
    if m2 == 1:
        tele_pauli_x(amps, 2)
    if m1 == 1:
        tele_pauli_z(amps, 2)
    base = (m1 << 2) | (m2 << 1)
    return m1, m2, amps[base], amps[base | 1]


def test_teleportation_example_matches_independent_model():
    proc = run_example_file(TELEPORT_EXAMPLE)
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    assert "[photonic_qminsky_teleport_main() returned 0]" in proc.stdout
    transcript = parse_transcript(proc.stdout)

    syndromes = set()
    for i, (a, b, seed1, seed2) in enumerate(TELEPORT_CASES):
        m1, m2, f0, f1 = teleport_model(a, b, seed1, seed2)
        assert transcript[f"t{i}_m1"] == m1, (i, "m1")
        assert transcript[f"t{i}_m2"] == m2, (i, "m2")
        assert transcript[f"t{i}_f0"] == f0, (i, "f0")
        assert transcript[f"t{i}_f1"] == f1, (i, "f1")
        assert abs(f0 - a) <= 1 and abs(f1 - b) <= 1, (i, a, b, f0, f1)
        syndromes.add((m1, m2))

    # The four feedforward cases must all be exercised, otherwise the test
    # would not catch a wrong X/Z correction for a particular syndrome.
    assert syndromes == {(0, 0), (0, 1), (1, 0), (1, 1)}


def test_teleportation_example_is_deterministic():
    first = run_example_file(TELEPORT_EXAMPLE)
    second = run_example_file(TELEPORT_EXAMPLE)
    assert first.returncode == 0 and second.returncode == 0
    assert first.stdout == second.stdout


def tele_purity(r00: int, r01: int, r11: int) -> float:
    return (r00 * r00 + r11 * r11 + 2 * r01 * r01) / (32768 * 32768)


def tele_expected_rho(a: int, b: int):
    """Density matrix of the input state in Q15 units."""
    return (sdiv(a * a, 32768), sdiv(a * b, 32768), sdiv(b * b, 32768))


def test_teleportation_no_communication_reduced_state():
    """Bob's pre-correction state is maximally mixed and input-independent.

    After the Bell measurement but before the two classical bits and the
    X/Z feed-forward, Bob's reduced density matrix must be I/2 for every
    input.  After the feed-forward it must be the pure input state.  This is
    the quantitative no-signaling check: the classical bits are necessary.
    """
    proc = run_example_file(TELEPORT_EXAMPLE)
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    tr = parse_transcript(proc.stdout)

    cases = {
        "t0": (32768, 0),          # |0>
        "t2": (23170, 23170),      # |+>
        "t5": (19661, 26214),      # cos(0.6)|0> + sin(0.6)|1>
    }
    before = {}
    after = {}
    for prefix, (a, b) in cases.items():
        rb = (tr[f"{prefix}_r00b"], tr[f"{prefix}_r01b"], tr[f"{prefix}_r11b"])
        ra = (tr[f"{prefix}_r00a"], tr[f"{prefix}_r01a"], tr[f"{prefix}_r11a"])
        before[prefix] = rb
        after[prefix] = ra

        # Before the correction bits: maximally mixed, I/2.
        assert abs(rb[0] - 16384) <= 16, (prefix, "r00b", rb)
        assert abs(rb[2] - 16384) <= 16, (prefix, "r11b", rb)
        assert abs(rb[1]) <= 8, (prefix, "r01b", rb)
        assert tele_purity(*rb) == pytest.approx(0.5, abs=1e-3), (prefix, "purity before", rb)

        # After the correction bits: pure and equal to the input state.
        expected = tele_expected_rho(a, b)
        for got, want in zip(ra, expected):
            assert abs(got - want) <= 16, (prefix, "after rho", ra, expected)
        assert tele_purity(*ra) == pytest.approx(1.0, abs=1e-3), (prefix, "purity after", ra)

    # Different inputs must give the same pre-correction state (no signal).
    base = before["t0"]
    for prefix in ("t2", "t5"):
        for got, want in zip(before[prefix], base):
            assert abs(got - want) <= 16, (prefix, "pre-state differs", before[prefix], base)


def hash31(x: int) -> int:
    """The SVL example's 31-bit splitmix-style hash."""
    mask = 0x7FFFFFFF
    z = (x + 506952121) & mask
    z = ((z ^ (z >> 16)) * 99338871) & mask
    z = ((z ^ (z >> 13)) * 1119006269) & mask
    z = (z ^ (z >> 16)) & mask
    return z


def noisy_pauli(amps, q: int, thr_seed: int, pauli_seed: int, p: int) -> None:
    """The SVL example's Pauli error channel, with the same RNG draws."""
    r = xs31(thr_seed) >> 16
    if r * 1000 < 32768 * p:
        which = (xs31(pauli_seed) >> 16) & 3
        if which == 0:
            tele_pauli_x(amps, q)
        elif which == 1:
            tele_pauli_z(amps, q)
        elif which == 2:
            tele_pauli_x(amps, q)
            tele_pauli_z(amps, q)


def teleport_noisy_model(a: int, b: int, seed1: int, seed2: int,
                         noise_seed: int, p: int):
    amps = [0] * 8
    amps[0], amps[4] = a, b
    tele_hadamard(amps, 1)
    tele_cnot(amps, 1, 2)
    noisy_pauli(amps, 1, hash31(noise_seed ^ 1), hash31(noise_seed ^ 2), p)
    noisy_pauli(amps, 2, hash31(noise_seed ^ 3), hash31(noise_seed ^ 4), p)
    tele_cnot(amps, 0, 1)
    tele_hadamard(amps, 0)
    m1 = tele_measure(amps, 0, seed1)
    m2 = tele_measure(amps, 1, seed2)
    if m2 == 1:
        tele_pauli_x(amps, 2)
    if m1 == 1:
        tele_pauli_z(amps, 2)
    base = (m1 << 2) | (m2 << 1)
    return amps[base], amps[base | 1]


def noise_average(p: int) -> int:
    total = 0
    for s in range(1, 101):
        f0, _ = teleport_noisy_model(32768, 0, s, s + 1, s, p)
        total += sdiv(f0 * f0, 32768)
    return total // 100


def test_teleportation_noise_fidelity_table():
    proc = run_example_file(TELEPORT_EXAMPLE)
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout

    noise = []
    lines = proc.stdout.splitlines()
    i = 0
    while i < len(lines) - 1:
        mp = re.fullmatch(r"noise_p=(\d+)", lines[i].strip())
        if mp:
            ma = re.fullmatch(r"noise_avg=(-?\d+)", lines[i + 1].strip())
            assert ma is not None, lines[i + 1]
            noise.append((int(mp.group(1)), int(ma.group(1))))
            i += 2
        else:
            i += 1

    assert [p for p, _ in noise] == [0, 100, 200, 300, 400, 500]
    avgs = []
    for p, got in noise:
        want = noise_average(p)
        assert got == want, (p, got, want)
        avgs.append(got)

    # The no-noise case is essentially perfect, and the average fidelity
    # falls monotonically as the Pauli error probability rises.
    assert avgs[0] >= 32760
    assert all(avgs[i] > avgs[i + 1] for i in range(len(avgs) - 1))


# ---------------------------------------------------------------------------
# sin_f32/cos_f32 and sin_f64/cos_f64: embedded Taylor reduce/expand, no libm.
# Checked against the standard library across the whole real line: signs, all
# four quadrants, the 2pi wrap, large arguments, and the exact identities
# (odd/even, periodicity, key values, and sin^2+cos^2=1).
# ---------------------------------------------------------------------------

import struct as _struct


def _f32(v):
    """Round a Python float to the nearest f32 (the value the f32 builtin sees)."""
    return _struct.unpack("<f", _struct.pack("<f", float(v)))[0]


def _run_float(wasmtime_module, body, ret="true", typ="float"):
    """Compile `module t { func main() type T { <body> return <ret> } }` and run it."""
    from svl.compiler_wasm import compile_file_to_wasm
    from tests.conftest import run_main

    src = (f"module t {{\n  func main() type {typ} {{\n"
           + "".join(f"    {s}\n" for s in body)
           + f"    return {ret}\n  }}\n}}\n")
    wat = compile_file_to_wasm(src)
    return run_main(wasmtime_module, wat)


def _identity_expr(fname, x, is_f32):
    """Sum of squared identity violations for one trig function (computed in f64)."""
    def S(a):
        a = _f32(a) if is_f32 else a
        return f"{fname}(f32({a!r}))" if is_f32 else f"{fname}({a!r})"
    two_pi = 6.2831855 if is_f32 else 6.283185307179586
    is_sin = fname.startswith("sin")
    terms = [f"({S(0.0)}-{0.0 if is_sin else 1.0})*({S(0.0)}-{0.0 if is_sin else 1.0})"]
    if is_sin:
        terms.append(f"({S(1.5707963267948966)}-1.0)*({S(1.5707963267948966)}-1.0)")
        terms.append(f"({S(3.141592653589793)}-0.0)*({S(3.141592653589793)}-0.0)")
    else:
        terms.append(f"({S(0.0)}-1.0)*({S(0.0)}-1.0)")
    if is_sin:
        terms.append(f"({S(-x)}+{S(x)})*({S(-x)}+{S(x)})")        # odd: sin(-x) = -sin(x)
    else:
        terms.append(f"({S(-x)}-{S(x)})*({S(-x)}-{S(x)})")        # even: cos(-x) = cos(x)
    terms.append(f"({S(x+two_pi)}-{S(x)})*({S(x+two_pi)}-{S(x)})")  # +2pi
    terms.append(f"({S(x-two_pi)}-{S(x)})*({S(x-two_pi)}-{S(x)})")  # -2pi
    return " + ".join(terms)


def test_trig_f64_identities(wasmtime_module):
    """f64 sin/cos satisfy odd/even, period-2pi, and key values to ~1e-16."""
    ret = (_identity_expr("sin_f64", 1.2345, False)
           + " + " + _identity_expr("cos_f64", 1.2345, False)
           + f" + (sin_f64(1.2345)*sin_f64(1.2345) + cos_f64(1.2345)*cos_f64(1.2345) - 1.0)*(sin_f64(1.2345)*sin_f64(1.2345) + cos_f64(1.2345)*cos_f64(1.2345) - 1.0)")
    got = _run_float(wasmtime_module, [], ret=ret, typ="float")
    # ~12 squared deviations; each <= ~(1e-16)^2, period terms ~1e-32.
    assert got < 1e-24, got


def test_trig_f32_identities(wasmtime_module):
    """f32 sin/cos satisfy the same identities to f32 precision (~1e-7)."""
    ret = (_identity_expr("sin_f32", 1.2345, True)
           + " + " + _identity_expr("cos_f32", 1.2345, True)
           + f" + (sin_f32(f32(1.2345))*sin_f32(f32(1.2345)) + cos_f32(f32(1.2345))*cos_f32(f32(1.2345)) - 1.0)*(sin_f32(f32(1.2345))*sin_f32(f32(1.2345)) + cos_f32(f32(1.2345))*cos_f32(f32(1.2345)) - 1.0)")
    got = _run_float(wasmtime_module, [], ret=ret, typ="float")  # accumulate the check in f64
    # ~12 squared deviations, each ~ (1e-7)^2 = 1e-14, sum ~1e-13.
    assert got < 1e-10, got


def _sweep(fname, is_f32, angles):
    """Sum of fname over `angles` (f32-rounded when is_f32) accumulated in f64."""
    stmts, expected = [], 0.0
    for a in angles:
        av = _f32(a) if is_f32 else a
        stmts.append(f"s = s + {fname}(f32({av!r}))" if is_f32 else f"s = s + {fname}({av!r})")
        expected += math.sin(av) if fname.startswith("sin") else math.cos(av)
    return stmts, expected


def test_sin_cos_f32_sweep_matches_model(wasmtime_module):
    """f32 sweep: signs, all quadrants, the 2pi wrap, |x| up to 1e4."""
    angles = [i * 0.05 for i in range(-126, 127)] + [100.0, -100.0, 6.2831855, -6.2831855, 1e4, -1e4]
    for fname in ("sin_f32", "cos_f32"):
        stmts, expected = _sweep(fname, True, angles)
        got = _run_float(wasmtime_module, ["let s: float = 0.0"] + stmts, ret="s")
        # Each f32 term carries ~1e-7 of polynomial error; ~250 terms accumulate
        # to <1e-5 even with a systematic bias. 1e-4 still catches any real defect.
        assert abs(got - expected) < 1e-4, (fname, got, expected, abs(got - expected))


def test_sin_cos_f64_sweep_matches_model(wasmtime_module):
    """f64 sweep: same ranges; genuine f64 accuracy (~1e-15)."""
    angles = [i * 0.05 for i in range(-126, 127)] + [100.0, -100.0, 6.283185307179586, -6.283185307179586]
    for fname in ("sin_f64", "cos_f64"):
        stmts, expected = _sweep(fname, False, angles)
        got = _run_float(wasmtime_module, ["let s: float = 0.0"] + stmts, ret="s")
        assert abs(got - expected) < 1e-11, (fname, got, expected, abs(got - expected))


def test_trig_large_arguments_f64(wasmtime_module):
    """Large |x|: the f64 reduction keeps ~1e-10 absolute accuracy (quadrant count)."""
    for x in (1e6, -1e6, 12345.678, -98765.4321):
        for fname, ref in (("sin_f64", math.sin), ("cos_f64", math.cos)):
            got = _run_float(wasmtime_module, [], ret=f"{fname}({x!r})", typ="float")
            assert abs(got - ref(x)) < 1e-8, (fname, x, got, ref(x))


def test_trig_per_value_precision_f32(wasmtime_module):
    """Sharp per-value f32 check (tol ~2e-6, a couple of ulps) on key angles."""
    for x in (0.0, 0.5, 1.0, 1.5, 2.0, 3.0, 3.1415927, 6.0, 6.2831855, -1.0, -2.5, -7.0, 100.0):
        for fname, ref in (("sin_f32", math.sin), ("cos_f32", math.cos)):
            got = _run_float(wasmtime_module, [], ret=f"{fname}(f32({x!r}))", typ="float32")
            assert abs(got - ref(_f32(x))) < 2e-6, (fname, x, got, ref(_f32(x)))


def test_trig_per_value_precision_f64(wasmtime_module):
    """Sharp per-value f64 check (tol ~1e-14) on key angles."""
    for x in (0.0, 0.5, 1.0, 1.5, 2.0, 3.0, 3.141592653589793, 6.283185307179586, -1.0, -2.5, -7.0, 100.0):
        for fname, ref in (("sin_f64", math.sin), ("cos_f64", math.cos)):
            got = _run_float(wasmtime_module, [], ret=f"{fname}({x!r})", typ="float")
            assert abs(got - ref(x)) < 1e-14, (fname, x, got, ref(x))
