#!/usr/bin/env python3
"""Scale the SVL hashcat-lite attack core across Wasmtime worker processes.

This is a wordlist-mode scaling benchmark: one contiguous chunk of lines per
worker, the same fixed SVL hashcat_lite.svl (with MAX_WORDS raised for the
benchmark), the same target (not in the wordlist), and one result per chunk.
The measured window is the pool task (worker import + SVL compile + hash the
chunk); wordlist generation and pool process startup are outside it.  The
1-worker run uses the same harness, so the speedup is apples-to-apples.

The temp SVL is a copy of examples/hashcat_lite.svl with MAX_WORDS raised
(40,000,000 bytes; the default 4M-line wordlist is 36MB) so a chunk larger
than the shipped 65,536-byte limit can run.  The fixed sha256.svl is copied
next to it.  Nothing in the repo is modified.

Usage:
    python3 examples/bench_hashcat_parallel.py --total 4000000 --workers 1,2,4,8

Output: a table and examples/bench_hashcat_parallel.json.
"""

import argparse
import json
import multiprocessing
import os
import shutil
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys_path_inserted = False


def _ensure_path():
    global sys_path_inserted
    if not sys_path_inserted:
        if HERE not in __import__("sys").path:
            __import__("sys").path.insert(0, HERE)
        sys_path_inserted = True


# Forked children inherit these; the task is just the chunk index.
CHUNKS = []
TARGET = ""
SOURCE = ""
BASE = ""


def _run_index(i):
    _ensure_path()
    from hashcat_lite_harness import HashcatLite

    try:
        hc = HashcatLite(0, TARGET, wordlist=CHUNKS[i], source=SOURCE, base_dir=BASE)
        rc, out = hc.run()
        return (0, rc, out[:60], len(CHUNKS[i]) // 9, b"")
    except BaseException as e:  # return a picklable error, not a traceback
        return (1, -1, b"", 0, f"{type(e).__name__}: {e}".encode())


def make_wordlist(n):
    # Nine bytes per line: "w" + seven digits + newline.  The fixed line
    # length makes chunking exact; the lines are unique.
    return b"".join(b"w%07d\n" % i for i in range(n))


def run_n(n, wordlist, total, target, source, base):
    global CHUNKS, TARGET, SOURCE, BASE
    per = total // n
    chunk_size = per * 9
    CHUNKS = [wordlist[i * chunk_size:(i + 1) * chunk_size] for i in range(n)]
    TARGET = target
    SOURCE = source
    BASE = base

    ctx = multiprocessing.get_context("fork")
    t0 = time.perf_counter()
    with ctx.Pool(n) as pool:
        results = pool.map(_run_index, range(n))
    elapsed = time.perf_counter() - t0

    assert all(
        status == 0 and rc == 1 and b"NOT FOUND" in out and err == b""
        for status, rc, out, _, err in results
    ), results
    assert sum(count for _, _, _, count, _ in results) == total
    return elapsed, results


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--total", type=int, default=4_000_000,
                    help="wordlist lines (must be divisible by every worker count)")
    ap.add_argument("--workers", default="1,2,4,8")
    ap.add_argument("--target", default="44" * 32,
                    help="64-hex target not in the generated wordlist")
    ap.add_argument("--out", default=os.path.join(HERE, "bench_hashcat_parallel.json"))
    args = ap.parse_args(argv)

    counts = [int(x) for x in args.workers.split(",") if x.strip()]
    if any(c < 1 for c in counts) or any(args.total % c for c in counts):
        ap.error("total must be divisible by every worker count")
    if args.total > 4_000_000:
        ap.error("this bench uses the 40,000,000-byte MAX_WORDS cap; keep total <= 4,000,000")
    if len(args.target) != 64:
        ap.error("target must be 64 hex characters")

    source_repo = os.path.join(HERE, "hashcat_lite.svl")
    sha_repo = os.path.join(HERE, "sha256.svl")
    with open(source_repo, encoding="utf-8") as f:
        text = f.read()
    old = "const MAX_WORDS: int = 65536"
    assert old in text, "unexpected MAX_WORDS line in hashcat_lite.svl"
    text = text.replace(old, "const MAX_WORDS: int = 40000000", 1)

    gen0 = time.perf_counter()
    wordlist = make_wordlist(args.total)
    gen_s = time.perf_counter() - gen0

    rows = []
    elapsed1 = None
    with tempfile.TemporaryDirectory() as td:
        bench_svl = os.path.join(td, "hashcat_lite_bench.svl")
        with open(bench_svl, "w", encoding="utf-8") as f:
            f.write(text)
        shutil.copyfile(sha_repo, os.path.join(td, "sha256.svl"))

        for n in counts:
            elapsed, results = run_n(
                n, wordlist, args.total, args.target, bench_svl, td
            )
            if elapsed1 is None:
                elapsed1 = elapsed
            rows.append({
                "workers": n,
                "wall_s": round(elapsed, 3),
                "cands_per_s": int(args.total / elapsed),
                "speedup": round(elapsed1 / elapsed, 2),
                "efficiency": round((elapsed1 / elapsed) / n, 2),
            })

    payload = {
        "total": args.total,
        "target": args.target,
        "wordlist_bytes": len(wordlist),
        "wordlist_generation_s": round(gen_s, 3),
        "cpu_count": os.cpu_count(),
        "runs": rows,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
        f.write("\n")

    print(f"total={args.total} lines ({len(wordlist)} bytes), generation={gen_s:.2f}s, cpus={os.cpu_count()}")
    print("workers  wall_s   cands/s   speedup  efficiency")
    for r in rows:
        print(f"{r['workers']:7d}  {r['wall_s']:7.3f}  {r['cands_per_s']:9d}  "
              f"{r['speedup']:7.2f}  {r['efficiency']:9.2f}")
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())