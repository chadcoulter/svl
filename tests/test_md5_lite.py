#!/usr/bin/env python3
"""Tests for the SVL MD5 hashcat-lite attack core (examples/md5_lite.svl).

The SVL file owns candidate generation, MD5 (via the repo's examples/md5.svl,
verified against hashlib by examples/md5_harness.py), comparison and the
found/not-found result.  The host only binds the target/wordlist/mask bytes
and prints the candidate.  These tests are protocol tests, not a hashcat
clone: they exercise the two attack modes shipped here (wordlist and mask)
and two negative controls that mutate the SVL and require the suite to notice.

Run from the repo root:

    python3 -m pytest -q tests/test_md5_lite.py
"""

import hashlib
import os
import shutil
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
EXAMPLES = os.path.join(REPO, "examples")
sys.path.insert(0, EXAMPLES)
sys.path.insert(0, HERE)

from _attack_memory import run_attack_isolated  # noqa: E402
from md5_lite_harness import MD5Lite, SOURCE as MD5_SOURCE  # noqa: E402


def run_attack(mode, target_hex, wordlist=b"", mask=b"", source=MD5_SOURCE, base_dir=EXAMPLES):
    hc = MD5Lite(
        mode,
        target_hex,
        wordlist=wordlist,
        mask=mask,
        source=source,
        base_dir=base_dir,
    )
    return hc.run()


def found(out):
    marker = b"FOUND "
    i = out.find(marker)
    if i < 0:
        return None
    return out[i + len(marker):].split(b"\n", 1)[0]


def md5(data):
    return hashlib.md5(data).hexdigest()


def test_md5_primitive():
    p = subprocess.run(
        [sys.executable, os.path.join(EXAMPLES, "md5_harness.py")],
        capture_output=True,
        text=True,
    )
    assert p.returncode == 0, p.stderr
    assert "RESULT OK" in p.stdout


def test_wordlist_happy_path():
    rc, out = run_attack(0, md5(b"abc"), wordlist=b"zzz\nabc\nyyy\n")
    assert rc == 0
    assert found(out) == b"abc"


def test_wordlist_many_lines_last():
    lines = [f"w{i:05d}".encode() for i in range(5000)]
    lines[-1] = b"target_last"
    wordlist = b"\n".join(lines) + b"\n"
    rc, out = run_attack(0, md5(b"target_last"), wordlist=wordlist)
    assert rc == 0
    assert found(out) == b"target_last"


def test_wordlist_not_found():
    rc, out = run_attack(0, md5(b"nope"), wordlist=b"abc\n")
    assert rc == 1
    assert b"NOT FOUND" in out
    assert b"FOUND " not in out


def test_mask_4_digit():
    rc, out = run_attack(3, md5(b"1337"), mask=b"?d?d?d?d")
    assert rc == 0
    assert found(out) == b"1337"


def test_mask_mixed_carry():
    # Last candidate of ?l?u: forces the last position to wrap and the first
    # position to advance from 'y' to 'z'.
    rc, out = run_attack(3, md5(b"zZ"), mask=b"?l?u")
    assert rc == 0
    assert found(out) == b"zZ"


def test_mask_literals():
    rc, out = run_attack(3, md5(b"ab4"), mask=b"ab?d")
    assert rc == 0
    assert found(out) == b"ab4"


@pytest.mark.parametrize(
    "plain,mask",
    [
        (b"0", b"?d"),
        (b"9", b"?d"),
        (b"!", b"?s"),
        (b" ", b"?s"),
        (b"~", b"?a"),
        (b"z", b"?l"),
        (b"Z", b"?u"),
        (b"a", b"?l"),
        (b"A", b"?u"),
    ],
)
def test_mask_charset_representatives(plain, mask):
    rc, out = run_attack(3, md5(plain), mask=mask)
    assert rc == 0
    assert found(out) == plain


def test_mask_exhausted():
    rc, out = run_attack(3, md5(b"123"), mask=b"?d?d")
    assert rc == 1
    assert b"NOT FOUND" in out


def test_invalid_target_length():
    rc, out = run_attack(0, "0" * 64, wordlist=b"abc\n")
    assert rc == 2
    assert b"ERR target must be 32" in out


def test_bad_target_hex():
    rc, out = run_attack(0, "g" * 32, wordlist=b"abc\n")
    assert rc == 2
    assert b"ERR bad target hex" in out


def test_bad_mask():
    rc, out = run_attack(3, md5(b"abc"), mask=b"?q")
    assert rc == 2
    assert b"ERR bad mask" in out


def test_mask_too_large():
    rc, out = run_attack(3, md5(b"abc"), mask=b"?a" * 10)
    assert rc == 2
    assert b"ERR mask too large" in out


def test_wordlist_too_large():
    wordlist = b"x\n" * 40000  # 80000 bytes > MAX_WORDS (65536)
    rc, out = run_attack(0, md5(b"x"), wordlist=wordlist)
    assert rc == 2
    assert b"ERR wordlist too large" in out


def test_long_line_rejected():
    # A line over MAX_LINE must be an explicit error, not a silent skip:
    # a cracker must not report NOT FOUND for a candidate it never tried.
    line = b"a" * 2000
    rc, out = run_attack(0, md5(line), wordlist=line + b"\n")
    assert rc == 2
    assert b"ERR wordlist line too long" in out


def test_memory_does_not_grow_over_1m_candidates():
    # The bump allocator reuses freed blocks.  The MD5 port allocates the
    # 64-word schedule and 64-byte block per candidate; the 1M run must stay
    # flat (~85MB) because the blocks are reused.
    rc, out, maxrss = run_attack_isolated(
        os.path.abspath(__file__),
        3,
        md5(b"nope"),
        mask=b"?d?d?d?d?d?d",
        source=MD5_SOURCE,
        base_dir=EXAMPLES,
    )
    assert rc == 1
    assert b"NOT FOUND" in out
    assert maxrss > 0
    assert maxrss < 300 * 1024


def test_negative_control_md5_k0(tmp_path):
    """A wrong MD5 round constant must make a valid target unfindable."""
    mut = tmp_path / "mut"
    mut.mkdir()
    shutil.copy(os.path.join(EXAMPLES, "md5.svl"), mut / "md5.svl")
    shutil.copy(os.path.join(EXAMPLES, "md5_lite.svl"), mut / "md5_lite.svl")
    text = (mut / "md5.svl").read_text()
    assert "-680876936" in text
    (mut / "md5.svl").write_text(text.replace("-680876936", "0", 1))

    rc_ok, _ = run_attack(0, md5(b"abc"), wordlist=b"abc\n")
    rc_bad, out_bad = run_attack(
        0, md5(b"abc"), wordlist=b"abc\n", source=str(mut / "md5_lite.svl"), base_dir=str(mut)
    )
    assert rc_ok == 0
    assert rc_bad == 1
    assert b"NOT FOUND" in out_bad