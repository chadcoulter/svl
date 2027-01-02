#!/usr/bin/env python3
"""Tests for the SVL hashcat-lite attack core (examples/hashcat_lite.svl).

The SVL file owns candidate generation, SHA-256 (via the repo's
examples/sha256.svl), comparison and the found/not-found result.  The host
only binds the target/wordlist/mask bytes and prints the candidate.  These
tests are protocol tests, not a hashcat clone: they exercise the two attack
modes shipped here (wordlist and mask) and two negative controls that mutate
the SVL and require the suite to notice.

Run from the repo root:

    python3 -m pytest -q tests/test_hashcat_lite.py
"""

import hashlib
import os
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
EXAMPLES = os.path.join(REPO, "examples")
sys.path.insert(0, EXAMPLES)
sys.path.insert(0, HERE)

from _attack_memory import run_attack_isolated  # noqa: E402
from hashcat_lite_harness import HashcatLite, SOURCE  # noqa: E402


def run_attack(mode, target_hex, wordlist=b"", mask=b"", source=SOURCE, base_dir=EXAMPLES):
    hc = HashcatLite(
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


def sha(data):
    return hashlib.sha256(data).hexdigest()


def test_sha256_primitive():
    p = subprocess.run(
        [sys.executable, os.path.join(EXAMPLES, "sha256_harness.py")],
        capture_output=True,
        text=True,
    )
    assert p.returncode == 0, p.stderr
    assert "RESULT OK" in p.stdout


def test_wordlist_happy_path():
    rc, out = run_attack(0, sha(b"abc"), wordlist=b"zzz\nabc\nyyy\n")
    assert rc == 0
    assert found(out) == b"abc"


def test_wordlist_many_lines_last():
    lines = [f"w{i:05d}".encode() for i in range(5000)]
    lines[-1] = b"target_last"
    wordlist = b"\n".join(lines) + b"\n"
    rc, out = run_attack(0, sha(b"target_last"), wordlist=wordlist)
    assert rc == 0
    assert found(out) == b"target_last"


def test_wordlist_crlf_and_blank_lines():
    rc, out = run_attack(0, sha(b"abc"), wordlist=b"\r\nzzz\r\nabc\r\n\r\n")
    assert rc == 0
    assert found(out) == b"abc"


def test_wordlist_not_found():
    rc, out = run_attack(0, sha(b"nope"), wordlist=b"abc\n")
    assert rc == 1
    assert b"NOT FOUND" in out
    assert b"FOUND " not in out


def test_wordlist_whole_line_not_substring():
    # "bc" is a substring of "abc" but not a line; hashing must be line-wise.
    rc, out = run_attack(0, sha(b"bc"), wordlist=b"abc\n")
    assert rc == 1
    assert b"NOT FOUND" in out


def test_mask_4_digit():
    rc, out = run_attack(3, sha(b"1337"), mask=b"?d?d?d?d")
    assert rc == 0
    assert found(out) == b"1337"


def test_mask_mixed_carry():
    # Last candidate of ?l?u: forces the last position to wrap and the first
    # position to advance from 'y' to 'z'.
    rc, out = run_attack(3, sha(b"zZ"), mask=b"?l?u")
    assert rc == 0
    assert found(out) == b"zZ"


def test_mask_literals():
    rc, out = run_attack(3, sha(b"ab4"), mask=b"ab?d")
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
    rc, out = run_attack(3, sha(plain), mask=mask)
    assert rc == 0
    assert found(out) == plain


def test_mask_exhausted():
    rc, out = run_attack(3, sha(b"123"), mask=b"?d?d")
    assert rc == 1
    assert b"NOT FOUND" in out


def test_invalid_target_length():
    rc, out = run_attack(0, "xyz", wordlist=b"abc\n")
    assert rc == 2
    assert b"ERR target must be 64" in out


def test_bad_target_hex():
    rc, out = run_attack(0, "g" * 64, wordlist=b"abc\n")
    assert rc == 2
    assert b"ERR bad target hex" in out


def test_bad_mask():
    rc, out = run_attack(3, sha(b"abc"), mask=b"?q")
    assert rc == 2
    assert b"ERR bad mask" in out


def test_mask_too_large():
    rc, out = run_attack(3, sha(b"abc"), mask=b"?a" * 10)
    assert rc == 2
    assert b"ERR mask too large" in out


def test_wordlist_too_large():
    wordlist = b"x\n" * 40000  # 80000 bytes > MAX_WORDS (65536)
    rc, out = run_attack(0, sha(b"x"), wordlist=wordlist)
    assert rc == 2
    assert b"ERR wordlist too large" in out


def test_long_line_rejected():
    # A line over MAX_LINE must be an explicit error, not a silent skip:
    # a cracker must not report NOT FOUND for a candidate it never tried.
    line = b"a" * 2000
    rc, out = run_attack(0, sha(line), wordlist=line + b"\n")
    assert rc == 2
    assert b"ERR wordlist line too long" in out


def test_memory_does_not_grow_over_1m_candidates():
    # The bump allocator reuses freed blocks.  The pre-fix port allocated a
    # fresh SHA-256 w/block/k and digest per candidate and peaked ~1GB at 1M;
    # the fix keeps the 1M run flat (~85MB).  This is the regression guard.
    rc, out, maxrss = run_attack_isolated(
        os.path.abspath(__file__),
        3,
        "33" * 32,
        mask=b"?d?d?d?d?d?d",
        source=SOURCE,
        base_dir=EXAMPLES,
    )
    assert rc == 1
    assert b"NOT FOUND" in out
    assert maxrss > 0
    assert maxrss < 300 * 1024


def mutated_source(tmp_path, old, new):
    text = open(SOURCE, encoding="utf-8").read()
    assert old in text
    p = tmp_path / "mutated.svl"
    p.write_text(text.replace(old, new), encoding="utf-8")
    return str(p)


def test_negative_control_mask_digit_count(tmp_path):
    """Changing ?d from 10 to 9 must make a target containing 9 unfindable."""
    src = mutated_source(tmp_path, "if cls == 3 then { return 10 }", "if cls == 3 then { return 9 }")
    rc_ok, _ = run_attack(3, sha(b"49"), mask=b"?d?d")
    rc_bad, out_bad = run_attack(3, sha(b"49"), mask=b"?d?d", source=src)
    assert rc_ok == 0
    assert rc_bad == 1
    assert b"NOT FOUND" in out_bad


def test_negative_control_wordlist_split(tmp_path):
    """Changing the newline split must make a valid line unfindable."""
    src = mutated_source(tmp_path, "if words[i] == 10 then {", "if words[i] == 11 then {")
    rc_ok, _ = run_attack(0, sha(b"abc"), wordlist=b"abc\n")
    rc_bad, out_bad = run_attack(0, sha(b"abc"), wordlist=b"abc\n", source=src)
    assert rc_ok == 0
    assert rc_bad == 1
    assert b"NOT FOUND" in out_bad