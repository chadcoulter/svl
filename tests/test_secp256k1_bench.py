import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'examples'))
import secp256k1_bench_harness as bench


def test_bench_checksum_matches_python():
    out = subprocess.run(
        [sys.executable, 'examples/run_example.py', 'examples/secp256k1_bench.svl'],
        capture_output=True,
        text=True,
        timeout=120,
    )
    m = re.search(r'BENCH 32 (\d+)', out.stdout)
    assert m, out.stdout + out.stderr
    assert int(m.group(1)) == bench.python_checksum(32)