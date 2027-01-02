#!/usr/bin/env python3
"""Verify a git repository created by the QMinSky OS SVL git core.

The OS VFS is text-only, so the kernel's objects are stored as base64 of the
canonical git object ("<type> <len>\\0" + body, zlib omitted).  This script
rebuilds a byte-exact real git repository from an exported VFS snapshot, then
asks git itself to validate it.

Usage:
    python3 examples/git_svl/verify_browser_export.py vfs.json \
        --repo /g3 --commits 5 --paths a.txt,.gitignore --removed b.txt \
        --content a.txt=a2 [--keep]
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import zlib


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("vfs")
    ap.add_argument("--repo", default="/gitdemo", help="repo root inside the VFS")
    ap.add_argument("--commits", type=int, default=2)
    ap.add_argument("--paths", default="", help="comma-separated paths in HEAD's tree")
    ap.add_argument("--removed", default="", help="comma-separated paths that must be gone")
    ap.add_argument("--content", action="append", default=[], help="path=text checks against HEAD")
    ap.add_argument("--keep", action="store_true")
    args = ap.parse_args()
    data = json.load(open(args.vfs))
    fs = data.get("fs") if isinstance(data.get("fs"), dict) else data
    files = fs["files"]
    root = args.repo.rstrip("/")
    prefix = root + "/"

    work = tempfile.mkdtemp(prefix="gitsvl_export_")
    repo = os.path.join(work, "repo")
    gitdir = os.path.join(repo, ".git")
    os.makedirs(os.path.join(gitdir, "objects"), exist_ok=True)

    files_in_git = {}
    for path, raw in files.items():
        content = raw.get("content") if isinstance(raw, dict) else raw
        if not isinstance(content, str):
            continue
        if not path.startswith(prefix):
            continue
        rel = path[len(prefix):]
        if rel.startswith(".git/"):
            files_in_git[rel[len(".git/"):]] = content
            continue
        dest = os.path.join(repo, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        open(dest, "wb").write(content.encode())

    for rel, content in files_in_git.items():
        dest = os.path.join(gitdir, rel)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        open(dest, "w").write(content)

    counts = {"commit": 0, "tree": 0, "blob": 0, "tag": 0}
    for rel, content in files_in_git.items():
        m = re.fullmatch(r"objects/([0-9a-f]{2})/([0-9a-f]{38})", rel)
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

    idx = files_in_git.get("index")
    if idx:
        open(os.path.join(gitdir, "index"), "wb").write(base64.b64decode(idx.strip()))

    env = dict(os.environ)
    env.update({"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null"})
    env.pop("GIT_DIR", None)

    def git(*a, check=True):
        return subprocess.run(["git", *a], cwd=repo, env=env, text=True,
                              capture_output=True, check=check).stdout

    def read_text(p):
        raw = files.get(p, "")
        if isinstance(raw, dict):
            raw = raw.get("content", "")
        return (raw or "").strip()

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

    head_text = read_text(prefix + ".git/HEAD")
    m = re.match(r"ref: (refs/heads/.+)$", head_text)
    branch = m.group(1).split("/")[-1] if m else None
    expected_head = read_text(prefix + ".git/" + (m.group(1) if m else ""))
    head = git("rev-parse", "HEAD").strip()
    check("HEAD matches the OS ref", head == expected_head, f"{head} != {expected_head}")

    def refs_under(kind):
        base = prefix + ".git/refs/" + kind + "/"
        return {p[len(base):]: read_text(p) for p in files if p.startswith(base)}

    os_branches = refs_under("heads")
    git_branches = {}
    for line in git("for-each-ref", "refs/heads", "--format=%(refname:short) %(objectname)").strip().splitlines():
        name, oid = line.split()
        git_branches[name] = oid
    check("branch refs", branch in os_branches and git_branches == os_branches,
          f"{git_branches} != {os_branches}")

    os_tags = refs_under("tags")
    got_tags = git("tag").split()
    check("tag names", set(os_tags) == set(got_tags), f"{sorted(os_tags)} != {got_tags}")
    for name, oid in os_tags.items():
        resolved = git("rev-parse", name).strip()
        check(f"tag {name} resolves", resolved == oid, f"{resolved} != {oid}")
        canon = base64.b64decode(files_in_git[f"objects/{oid[:2]}/{oid[2:]}"].strip())
        typ = canon.split(b" ", 1)[0].decode()
        if typ == "tag":
            check(f"tag {name} is annotated", git("cat-file", "-t", name).strip() == "tag")
            body = git("cat-file", "tag", name)
            target = re.search(r"^object ([0-9a-f]{40})", body, re.M)
            check(f"tag {name} peels to a commit",
                  bool(target) and git("rev-parse", name + "^{commit}").strip() == target.group(1))

    status = git("status", "--porcelain").strip()
    check("worktree clean vs index (ignored files hidden)", status == "", status)

    want_paths = [p for p in args.paths.split(",") if p]
    if want_paths:
        tree = git("ls-tree", "-r", "HEAD").strip().splitlines()
        got_paths = [line.split("\t", 1)[1] for line in tree]
        check("HEAD tree paths", sorted(got_paths) == sorted(want_paths), f"{got_paths} != {want_paths}")
    for p in [x for x in args.removed.split(",") if x]:
        check(f"removed path {p} absent",
              not os.path.exists(os.path.join(repo, p)) and
              p not in git("ls-tree", "-r", "--name-only", "HEAD"))
    for spec in args.content:
        path, _, want = spec.partition("=")
        got = git("cat-file", "-p", "HEAD:" + path)
        check(f"HEAD:{path} content", got == want + "\n" or got == want, repr(got))

    log = git("log", "--format=%H %s").strip().splitlines()
    check(f"git log has {args.commits} commit(s)", len(log) == args.commits, str(log))
    commit = git("cat-file", "-p", "HEAD")
    check("commit author", "author root <root@qminsky.local>" in commit, commit[:120])

    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    if args.keep or failures:
        print("kept:", work)
    else:
        shutil.rmtree(work, ignore_errors=True)
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
