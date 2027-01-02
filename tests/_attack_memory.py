"""Run a hashcat-lite attack in a fresh interpreter for memory guards.

The pytest process accumulates RSS from earlier tests, so asserting on
RUSAGE_SELF would fail the 1M-candidate guard for reasons unrelated to
the attack.  This helper re-runs the attack in a child that prints its
own RUSAGE_SELF peak, so the assertion measures the attack only.
"""

import base64
import subprocess
import sys


def run_attack_isolated(
    module_path,
    mode,
    target_hex,
    wordlist=b"",
    mask=b"",
    source=None,
    base_dir=None,
):
    """Return (rc, output, peak child RSS in KiB) for one attack run."""
    code = f"""
import base64, resource, runpy
ns = runpy.run_path({module_path!r})
kwargs = {{
    'mode': {mode!r},
    'target_hex': {target_hex!r},
    'wordlist': {wordlist!r},
    'mask': {mask!r},
}}
if {source!r} is not None:
    kwargs['source'] = {source!r}
if {base_dir!r} is not None:
    kwargs['base_dir'] = {base_dir!r}
rc, out = ns['run_attack'](**kwargs)
print('MAXRSS_KB', resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
print('RC', rc)
print('OUT_B64', base64.b64encode(out).decode())
"""
    p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    assert p.returncode == 0, p.stderr
    maxrss = rc = out = None
    for line in p.stdout.splitlines():
        if line.startswith("MAXRSS_KB "):
            maxrss = int(line.split()[1])
        elif line.startswith("RC "):
            rc = int(line.split()[1])
        elif line.startswith("OUT_B64 "):
            out = base64.b64decode(line.split(" ", 1)[1])
    assert maxrss is not None and rc is not None and out is not None, p.stdout
    return rc, out, maxrss