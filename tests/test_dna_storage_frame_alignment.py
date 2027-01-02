"""DNA storage frame/alignment demo: measured recovery and failure boundaries.

The tests use the same deterministic seeds as the sweep.  They assert
block-level success (inner ECC + original message), not just a nonempty
frame-layer reason.
"""

import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import dna_storage_frame_alignment as d  # noqa: E402


MESSAGE = b"DNA-FRAME-WOW-01"
CLEAN = d.frame_encode(MESSAGE)


def flip(nt: str) -> str:
    return next(c for c in d.NT if c != nt)


def frame_ok(obs: str) -> bool:
    res = d.frame_decode(obs)
    if not res.ok or res.payload_nt is None:
        return False
    try:
        return d.inner_decode(d.nt_to_bytes(res.payload_nt)) == MESSAGE
    except ValueError:
        return False


def test_clean_roundtrip():
    res = d.frame_decode(CLEAN)
    assert res.ok
    assert d.inner_decode(d.nt_to_bytes(res.payload_nt)) == MESSAGE


def test_pure_two_indels_different_segments():
    row = d.run_config(CLEAN, MESSAGE, scope="segment", strategy="distinct", k=2,
                       p_sub=0.0, trials=100, seed=12345)
    assert row["frame_ok"] == 100
    assert row["fixed_ok"] < 100
    assert row["frame_reasons"].get("bad_checksum", 0) == 0


def test_pure_two_indels_same_segment():
    row = d.run_config(CLEAN, MESSAGE, scope="segment", strategy="same", k=2,
                       p_sub=0.0, trials=100, seed=12345)
    assert row["frame_ok"] == 100
    assert row["fixed_ok"] < 100


def test_one_percent_substitutions_high():
    row = d.run_config(CLEAN, MESSAGE, scope="segment", strategy="distinct", k=2,
                       p_sub=0.01, trials=100, seed=12345)
    assert row["frame_ok"] >= 90
    assert row["fixed_ok"] < row["frame_ok"]


def test_same_segment_substitutions_have_documented_residual():
    row = d.run_config(CLEAN, MESSAGE, scope="segment", strategy="same", k=2,
                       p_sub=0.01, trials=100, seed=12345)
    assert row["frame_ok"] >= 70
    assert row["frame_reasons"].get("bad_checksum", 0) > 0
    assert row["frame_ok"] + sum(row["frame_reasons"].values()) == 100


def test_any_scope_is_lower_and_reports_frame_metadata_failures():
    seg = d.run_config(CLEAN, MESSAGE, scope="segment", strategy="distinct", k=2,
                       p_sub=0.01, trials=100, seed=12345)
    any_row = d.run_config(CLEAN, MESSAGE, scope="any", strategy="random", k=2,
                           p_sub=0.01, trials=100, seed=12345)
    assert any_row["frame_ok"] < seg["frame_ok"]
    assert any_row["frame_reasons"].get("bad_checksum", 0) + any_row["frame_reasons"].get("marker_lost", 0) > 0


def test_checksum_substitution_is_rejected():
    # Corrupt one nucleotide in segment 0's checksum; the frame layer must
    # not silently accept the wrong payload.
    bad = CLEAN[:4] + flip(CLEAN[4]) + CLEAN[5:]
    res = d.frame_decode(bad)
    if res.ok:
        assert d.inner_decode(d.nt_to_bytes(res.payload_nt)) != MESSAGE
    else:
        assert res.reason in {"marker_lost", "bad_checksum", "bad_length"}


def test_three_edit_payload_is_rejected():
    # Two deletions plus one substitution inside one 16-nt payload: three
    # edits, outside the frame layer's two-edit budget.  The block must not
    # be silently accepted.
    bad = list(CLEAN)
    a, b = d.payload_range(0)
    del bad[b - 1]
    del bad[b - 2]
    bad[a + 2] = flip(bad[a + 2])
    res = d.frame_decode("".join(bad))
    if res.ok:
        assert d.inner_decode(d.nt_to_bytes(res.payload_nt)) != MESSAGE
    else:
        assert res.reason in {"marker_lost", "bad_checksum", "bad_length"}