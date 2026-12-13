#!/usr/bin/env python3
"""Verify a git repository created by the QMinsky OS SVL git core.

The OS VFS is text-only, so the kernel's objects are stored as base64 of the
canonical git object body (`<type> <len>\\0` header removed, zlib removed).
This script rebuilds a byte-exact real git repository from an exported VFS
snapshot, then asks git itself to validate it.

Usage:
    python3 examples/git_svl/verify_browser_export.py vfs.json [--keep]

vfs.json: {"files": {"/repo/a.txt": "content", "/repo/.git/...": "base64"}, ...}
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zlib

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("vfs")
    ap.add_argument("--repo", default="/gitdemo", help="repo root inside the VFS")
    ap.add_argument("--keep", action="store_true")
    args = ap.parse_args()
    data = json.load(open(args.vfs))
    files = data["files"]
    root = args.repo.rstrip("/")
    prefix = root + "/"

    work = tempfile.mkdtemp(prefix="gitsvl_export_")
    repo = os.path.join(work, "repo")
    os.makedirs(os.path.join(repo, ".git", "objects"), exist_ok=True)
    os.makedirs(os.path.join(repo, ".git", "refs", "heads"), exist_ok=True)

    # worktree files + .git control files
    for path, content in files.items():
        if not path.startswith(prefix):
            continue
        rel = path[len(prefix):]
        if rel == ".git" or rel.startswith(".git/"):
            continue
        dest = os.path.join(repo, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        open(dest, "wb").write(content.encode())

    gitdir = os.path.join(repo, ".git")
    for rel in ("HEAD", "config", "description"):
        if prefix + ".git/" + rel in files:
            open(os.path.join(gitdir, rel), "w").write(files[prefix + ".git/" + rel])
    for path, content in files.items():
        if not path.startswith(prefix + ".git/refs/"):
            continue
        rel = path[len(prefix + ".git/"):]
        dest = os.path.join(gitdir, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        open(dest, "w").write(content)

    # objects: base64 of the canonical uncompressed object
    # ("<type> <len>\0" + body); a loose object file is zlib(canonical).
    counts = {"commit": 0, "tree": 0, "blob": 0}
    import hashlib
    for path, content in files.items():
        m = re.search(r"/\.git/objects/([0-9a-f]{2})/([0-9a-f]{38})$", path)
        if not m:
            continue
        oid = m.group(1) + m.group(2)
        canon = base64.b64decode(content.strip())
        want = hashlib.sha1(canon).hexdigest()
        assert want == oid, f"object {oid}: stored bytes hash to {want}"
        typ = canon.split(b" ", 1)[0].decode()
        assert typ in counts, f"object {oid}: unknown type {typ!r}"
        counts[typ] += 1
        out = os.path.join(gitdir, "objects", m.group(1), m.group(2))
        os.makedirs(os.path.dirname(out), exist_ok=True)
        open(out, "wb").write(zlib.compress(canon))

    # index: base64 of the v2 index file the kernel built
    idx = files.get(prefix + ".git/index")
    if idx:
        open(os.path.join(gitdir, "index"), "wb").write(base64.b64decode(idx.strip()))

    env = dict(os.environ)
    env.update({"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null"})
    env.pop("GIT_DIR", None)

    def git(*a, check=True):
        return subprocess.run(["git", *a], cwd=repo, env=env, text=True,
                              capture_output=True, check=check).stdout

    failures = 0
    def check(name, ok, detail=""):
        nonlocal failures
        print(f"  {'ok  ' if ok else 'FAIL'} {name}" + (f"  {detail}" if not ok and detail else ""))
        if not ok:
            failures += 1

    print(f"rebuilt {work}  objects={counts}")
    fsck = subprocess.run(["git", "fsck", "--strict", "--no-progress"], cwd=repo, env=env,
                          capture_output=True, text=True)
    check("git fsck --strict", fsck.returncode == 0, (fsck.stdout + fsck.stderr).strip())
    head = git("rev-parse", "HEAD").strip()
    expected_head = (files.get(prefix + ".git/refs/heads/master", "") or "").strip()
    check("HEAD matches the OS ref", head == expected_head, f"{head} != {expected_head}")
    log = git("log", "--format=%H %s").strip().splitlines()
    check("git log walks both commits", len(log) == 2, str(log))
    check("log subjects", [l.split(" ", 1)[1] for l in log] == ["second commit", "first commit"], str(log))
    tree = git("ls-tree", "-r", "HEAD").strip().splitlines()
    paths = [l.split("\t", 1)[1] for l in tree]
    check("ls-tree -r paths", paths == ["a.txt", "c.txt", "dir/b.txt"], str(paths))
    status = git("status", "--porcelain").strip()
    check("worktree clean vs index", status == "", status)
    tracked = git("ls-files", "-s").strip().splitlines()
    check("index has 3 entries", len(tracked) == 3, str(tracked))
    blob = git("cat-file", "-p", "HEAD:a.txt")
    check("HEAD:a.txt content", blob == "hello2\n", repr(blob))
    commit = git("cat-file", "-p", "HEAD")
    check("commit author", "author root <root@qminsky.local>" in commit, commit[:120])
    check("commit parent", "parent " + log[1].split()[0] in commit, commit[:200])

    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    if args.keep or failures:
        print("kept:", work)
    else:
        shutil.rmtree(work, ignore_errors=True)
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
