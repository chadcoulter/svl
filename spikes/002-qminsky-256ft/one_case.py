#!/usr/bin/env python3
"""Run one no-fault distance point and print status/attempts/time/maxrss."""
import sys
import time
import resource
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(REPO / "examples"))
sys.path.insert(0, str(REPO))

import run_attempt as ra  # noqa: E402
import secp256k1_core_harness as core  # noqa: E402


def main() -> int:
    dist = int(sys.argv[1])
    bound = int(sys.argv[2])
    t = time.perf_counter()
    res = ra.run_case(f"dist{dist}", core.N - dist, bound, [], f"/tmp/probe_d{dist}.svl")
    dt = time.perf_counter() - t
    print(f"dist={dist} bound={bound} status={res['status']} attempts={res['attempts']} "
          f"match={res['limbs_match']} ok={res['ok']} time={dt:.2f}s "
          f"maxrss_kb={resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}", flush=True)
    print("raw:", res["raw"][:300], flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
