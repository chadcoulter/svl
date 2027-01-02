"""ECDSA secp256k1 biased-nonce lattice attack recovers a 256-bit key.

The signer uses nonces below 2^240 (16 high bits zero).  The HNP lattice
is reduced with fpylll's non-square Babai CVP; the small error vector is
the nonce list, and one equation recovers the private key.
"""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools" / "ecdsa256_nonce_attack.py"


def run(*args):
    return subprocess.run(
        [sys.executable, str(TOOL), *map(str, args)],
        cwd=ROOT, capture_output=True, text=True,
    )


def key_field(proc, label):
    for line in proc.stdout.splitlines():
        if line.startswith(label):
            return line.split(":", 1)[1].strip()
    raise AssertionError(f"missing {label}")


def test_recovers_key_from_30_biased_signatures():
    proc = run("--sigs", "30", "--nonce-bits", "240", "--seed", "1")
    assert proc.returncode == 0, proc.stderr
    assert key_field(proc, "original private key:") == key_field(proc, "recovered private key:")
    assert "keys match: True" in proc.stdout
    assert "recovered public key matches: True" in proc.stdout
    assert "fresh signature verifies: True" in proc.stdout
    assert "all 30 original signatures verify: True" in proc.stdout


def test_recovers_key_from_20_shorter_nonces():
    proc = run("--sigs", "20", "--nonce-bits", "224", "--seed", "1")
    assert proc.returncode == 0, proc.stderr
    assert key_field(proc, "original private key:") == key_field(proc, "recovered private key:")
    assert "keys match: True" in proc.stdout
    assert "all 20 original signatures verify: True" in proc.stdout