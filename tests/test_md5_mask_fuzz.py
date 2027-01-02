#!/usr/bin/env python3
"""Differential tests for the mask engine in examples/md5_lite.svl.

The mask expander is an odometer over per-position classes.  These tests check it
against an independent Python reference of the same mask language (including the
exact 33-character ?s set and the 95-character ?a set), not just against
hand-picked hashes:

  * boundary targets (first/last of every class, carry into position 0, the last
    combination of a multi-wildcard mask),
  * mixed literal/class masks, all five classes, max-length masks,
  * seeded random masks with targets at small / middle / last odometer indices,
  * absent targets (a position changed to a byte outside its class) for masks
    whose keyspace is small enough to exhaust,
  * the two documented limits: masks over MAX_CANDIDATES (1e8) and over
    MAX_MASK (64) are rejected with exit code 2.

Run from the repo root:

    python3 -m pytest -q tests/test_md5_mask_fuzz.py
"""

import hashlib
import os
import random
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
EXAMPLES = os.path.join(REPO, "examples")
sys.path.insert(0, EXAMPLES)

from md5_lite_harness import MD5Lite  # noqa: E402

MAX_CANDIDATES = 100_000_000
MAX_MASK = 64

# Exact character sets from examples/md5_lite.svl (class_count/class_char).
SPECIAL = [32] + list(range(33, 48)) + list(range(58, 65)) + list(range(91, 97)) + list(range(123, 127))
assert len(SPECIAL) == 33
CLASSES = {
    "l": list(range(97, 123)),
    "u": list(range(65, 91)),
    "d": list(range(48, 58)),
    "s": SPECIAL,
    "a": list(range(32, 127)),
}
LITS = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:-_"


def tokenize(mask: bytes):
    toks, i = [], 0
    while i < len(mask):
        if mask[i] == 63 and i + 1 < len(mask) and chr(mask[i + 1]) in CLASSES:
            toks.append(("cls", chr(mask[i + 1])))
            i += 2
        else:
            toks.append(("lit", mask[i]))
            i += 1
    return toks


def keyspace(toks) -> int:
    n = 1
    for kind, val in toks:
        if kind == "cls":
            n *= len(CLASSES[val])
    return n


def strides(toks):
    st = [1] * len(toks)
    for i in range(len(toks) - 2, -1, -1):
        st[i] = st[i + 1] * (len(CLASSES[toks[i][1]]) if toks[i][0] == "cls" else 1)
    return st


def odo_index(toks, choice, st) -> int:
    idx, ci = 0, 0
    for i, (kind, val) in enumerate(toks):
        if kind == "cls":
            idx += choice[ci] * st[i]
            ci += 1
    return idx


def build(toks, choice) -> bytes:
    out, ci = [], 0
    for kind, val in toks:
        if kind == "lit":
            out.append(bytes([val]))
        else:
            out.append(bytes([CLASSES[val][choice[ci]]]))
            ci += 1
    return b"".join(out)


@pytest.fixture(scope="module")
def hc():
    h = MD5Lite(3, "00" * 16)
    return h


def run_mask(hc, mask: bytes, plain: bytes):
    hc.inputs = {0: hashlib.md5(plain).hexdigest().encode(), 1: b"", 2: mask}
    hc.out_buf.clear()
    return hc.run()


def check_found(hc, mask: bytes, plain: bytes):
    rc, out = run_mask(hc, mask, plain)
    assert rc == 0, f"mask={mask!r} plain={plain!r} rc={rc} out={out[:120]!r}"
    assert out == b"FOUND " + plain + b"\n", f"mask={mask!r} plain={plain!r} out={out[:120]!r}"


def check_absent(hc, mask: bytes, plain: bytes):
    rc, out = run_mask(hc, mask, plain)
    assert rc == 1 and out == b"NOT FOUND\n", f"mask={mask!r} plain={plain!r} rc={rc} out={out[:120]!r}"


EDGE_CASES = [
    (b"?d", b"0"), (b"?d", b"9"),
    (b"?d?d", b"00"), (b"?d?d", b"99"), (b"?d?d", b"10"), (b"?d?d", b"20"),
    (b"?d?d?d", b"200"), (b"?d?d?d", b"999"),
    (b"?d?d?d?d", b"0000"), (b"?d?d?d?d", b"9999"),
    (b"?d?d?d?d?d?d?d?d", b"00000123"),
    (b"?d?d?d?d?d?d?d?d", b"00000000"),
    (b"?s", b" "), (b"?s", b"~"),
    (b"?a", b" "), (b"?a", b"~"),
    (b"?u?u", b"AA"), (b"?u?u", b"ZZ"),
    (b"?l?l", b"aa"), (b"?l?l", b"zz"),
    (b"?l?d?u?s", b"a0A!"), (b"?l?d?u?s", b"b0A "),
    (b"?d?l?u?s?a", b"0aA! "),
    (b"?a?a?a", b"   "), (b"?a?a?a", b"~~~"),
    (b"?l?l?l?l?l", b"aaaaa"), (b"?l?l?l?l?l", b"aaaab"),
    (b"?s?d?l?u", b" 0aB"),
    (b"ab?d?l", b"ab4z"),
    (b"?d?u?l?s", b"0Ba!"), (b"?d?u?l?s", b"0Bz!"),
    (b"?u?l?d?s", b"Ab0!"),
]


@pytest.mark.parametrize("mask,plain", EDGE_CASES)
def test_mask_matches_reference(hc, mask, plain):
    check_found(hc, mask, plain)


def test_max_mask_length_accepted(hc):
    check_found(hc, b"a" * 60 + b"?d?d", b"a" * 60 + b"42")


def test_mask_too_long_rejected(hc):
    rc, out = run_mask(hc, b"a" * 61 + b"?d?d", b"a" * 61 + b"00")
    assert rc == 2 and b"mask too long" in out


def test_keyspace_guard_rejects_before_scanning(hc):
    # 9 digits = 1e9 candidates, above MAX_CANDIDATES; refused even though the
    # target is the first combination.
    rc, out = run_mask(hc, b"?d" * 9, b"0" * 9)
    assert rc == 2 and b"mask too large" in out


def test_random_masks_against_reference(hc):
    rng = random.Random(20261209)
    for _ in range(120):
        toks = []
        for _ in range(rng.randint(1, 12)):
            if rng.random() < 0.45:
                toks.append(("cls", rng.choice(list(CLASSES))))
            else:
                toks.append(("lit", rng.choice(LITS)))
        mask = b"".join(bytes([63, ord(v)]) if k == "cls" else bytes([v]) for k, v in toks)
        if len(mask) > MAX_MASK:
            continue
        ks = keyspace(tokenize(mask))
        if ks > MAX_CANDIDATES:
            continue
        ncls = sum(1 for k, _ in toks if k == "cls")
        if ncls == 0:
            check_found(hc, mask, b"".join(bytes([v]) for k, v in toks))
            continue
        st = strides(tokenize(mask))
        mode = rng.random()
        if mode < 0.45:
            choice = [0] * ncls
        elif mode < 0.75:
            choice = [rng.choice([0, 1, 2]) for _ in range(ncls)]
        elif ks <= 4000:
            choice = [len(CLASSES[v]) - 1 for k, v in toks if k == "cls"]
        else:
            choice = [0] * ncls
        if odo_index(tokenize(mask), choice, st) > 20000:
            continue
        plain = build(tokenize(mask), choice)
        check_found(hc, mask, plain)
        # absent: move one wildcard position outside its class
        if ks <= 20000:
            pos = next(i for i, (k, _) in enumerate(toks) if k == "cls")
            alt = next(c for c in range(256) if c not in CLASSES[toks[pos][1]])
            lst = list(plain)
            lst[pos] = alt
            check_absent(hc, mask, bytes(lst))
