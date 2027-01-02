#!/usr/bin/env python3
"""Host harness for the SVL git core (examples/git_svl/gitsvl.svl).

The kernel does no I/O: it reads a request byte array via req_byte()/req_len()
and writes a framed byte stream via emit_byte().  This harness supplies the
request, parses the reply records, and runs the differential tests against
real git (blob/tree/commit object ids, the v2 index, status).

Usage:
    python3 examples/git_svl/git_svl_harness.py          # full suite
    python3 examples/git_svl/git_svl_harness.py --keep   # keep the temp repos
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
if REPO not in sys.path:
    sys.path.insert(0, REPO)

import wasmtime  # noqa: E402

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SVL_SOURCE = os.path.join(HERE, "gitsvl.svl")

R_END, R_OBJ, R_TEXT, R_ERR, R_ENTRY, R_COMMIT, R_TENTRY, R_DIFF, R_RAW, R_DLINE, R_DIFFMETA, R_IGNORE = range(12)


class Reply:
    def __init__(self) -> None:
        self.objects: list[tuple[str, bytes]] = []
        self.text: str = ""
        self.text_chunks: list[bytes] = []
        self.raw: bytes = b""
        self.errors: list[str] = []
        self.entries: list[dict] = []
        self.commits: list[dict] = []
        self.tree_entries: list[dict] = []
        self.diffs: list[tuple[str, str, bytes]] = []
        self.dlines: list[tuple[str, bytes]] = []
        self.diff_meta: dict | None = None
        self.ignored: list[bytes] = []


class GitKernel:
    def __init__(self, source: str = SVL_SOURCE) -> None:
        self.source = source
        self.engine = wasmtime.Engine()
        self.module = None
        self.store = None
        self.payload = b""
        self.out = bytearray()
        self._load()

    def _load(self) -> None:
        wat = compile_file_to_wasm(open(self.source).read(),
                                   base_dir=os.path.dirname(self.source),
                                   export_all=True)
        self.module = wasmtime.Module(self.engine, wasmtime.wat2wasm(wat))

    def call(self, export: str, payload: bytes = b"", module_name: str = "gitsvl") -> Reply:
        self.payload = payload
        self.out = bytearray()
        store = wasmtime.Store(self.engine)
        linker = wasmtime.Linker(self.engine)
        i32 = wasmtime.ValType.i32()

        def req_byte(i: int) -> int:
            return self.payload[i] if 0 <= i < len(self.payload) else 0

        linker.define_func("env", "req_byte", wasmtime.FuncType([i32], [i32]), req_byte)
        linker.define_func("env", "req_len", wasmtime.FuncType([], [i32]), lambda: len(self.payload))
        linker.define_func("env", "emit_byte", wasmtime.FuncType([i32], [i32]),
                           lambda b: (self.out.append(b & 0xFF), b & 0xFF)[1])
        linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []),
                           lambda p, n: None)
        linker.define_func("env", "print_int", wasmtime.FuncType([i32], []),
                           lambda v: None)
        inst = linker.instantiate(store, self.module)
        fn = inst.exports(store)[f"{module_name}_{export}"]
        rc = fn(store)
        if rc != 0:
            raise RuntimeError(f"{export} returned {rc}")
        return parse_reply(bytes(self.out))


def _u32(b: bytes, off: int) -> tuple[int, int]:
    return int.from_bytes(b[off:off + 4], "big"), off + 4


def parse_reply(data: bytes) -> Reply:
    r = Reply()
    i = 0
    while i < len(data):
        tag = data[i]
        i += 1
        if tag == R_END:
            break
        if tag == R_OBJ:
            oid = data[i:i + 40].decode()
            i += 40
            assert data[i] == 10, f"OBJ record: expected newline, got {data[i]}"
            i += 1
            n, i = _u32(data, i)
            body = data[i:i + n]
            i += n
            assert len(body) == n, "truncated OBJ body"
            r.objects.append((oid, body))
        elif tag == R_TEXT:
            n, i = _u32(data, i)
            chunk = data[i:i + n]
            r.text_chunks.append(chunk)
            r.text += chunk.decode("utf-8", "replace")
            i += n
        elif tag == R_RAW:
            n, i = _u32(data, i)
            r.raw += data[i:i + n]
            i += n
        elif tag == R_DLINE:
            kind = chr(data[i])
            i += 1
            n, i = _u32(data, i)
            r.dlines.append((kind, data[i:i + n]))
            i += n
        elif tag == R_DIFFMETA:
            oldn, i = _u32(data, i)
            newn, i = _u32(data, i)
            r.diff_meta = {"old": oldn, "new": newn, "fallback": bool(data[i])}
            i += 1
        elif tag == R_IGNORE:
            n, i = _u32(data, i)
            r.ignore = getattr(r, 'ignore', [])
            r.ignore.append(data[i:i + n])
            i += n
        elif tag == R_ERR:
            n, i = _u32(data, i)
            r.errors.append(data[i:i + n].decode("utf-8", "replace"))
            i += n
        elif tag == R_ENTRY:
            plen, i = _u32(data, i)
            path = data[i:i + plen]
            i += plen
            mode, i = _u32(data, i)
            oid = data[i:i + 20].hex()
            i += 20
            size, i = _u32(data, i)
            mtime, i = _u32(data, i)
            r.entries.append({"path": path, "mode": mode, "oid": oid, "size": size, "mtime": mtime})
        elif tag == R_COMMIT:
            tree = data[i:i + 20].hex()
            i += 20
            npar, i = _u32(data, i)
            parents = []
            for _ in range(npar):
                parents.append(data[i:i + 20].hex())
                i += 20
            alen, i = _u32(data, i)
            author = data[i:i + alen]
            i += alen
            clen, i = _u32(data, i)
            committer = data[i:i + clen]
            i += clen
            mlen, i = _u32(data, i)
            message = data[i:i + mlen]
            i += mlen
            r.commits.append({"tree": tree, "parents": parents, "author": author,
                              "committer": committer, "message": message})
        elif tag == R_TENTRY:
            mlen, i = _u32(data, i)
            mode = data[i:i + mlen].decode()
            i += mlen
            nlen, i = _u32(data, i)
            name = data[i:i + nlen]
            i += nlen
            oid = data[i:i + 20].hex()
            i += 20
            r.tree_entries.append({"mode": mode, "name": name, "oid": oid})
        elif tag == R_DIFF:
            x = chr(data[i])
            y = chr(data[i + 1])
            i += 2
            plen, i = _u32(data, i)
            path = data[i:i + plen]
            i += plen
            r.diffs.append((x, y, path))
        else:
            raise ValueError(f"bad record tag {tag} at offset {i - 1}")
    return r


# ------------------------------------------------------------------ helpers
def git(*args: str, cwd: str, env: dict | None = None) -> str:
    e = dict(os.environ)
    e.update({"GIT_AUTHOR_NAME": "QMinSky", "GIT_AUTHOR_EMAIL": "root@qminsky.local",
              "GIT_COMMITTER_NAME": "QMinSky", "GIT_COMMITTER_EMAIL": "root@qminsky.local",
              "GIT_AUTHOR_DATE": "1700000000 +0000", "GIT_COMMITTER_DATE": "1700000000 +0000",
              "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_SYSTEM": "/dev/null"})
    if env:
        e.update(env)
    return subprocess.run(["git", *args], cwd=cwd, env=e, check=True,
                          capture_output=True, text=True).stdout


def s32_be(v: int) -> bytes:
    return (v & 0xFFFFFFFF).to_bytes(4, "big")


def pack_tree(entries: list[tuple[int, bytes, str]]) -> bytes:
    """entries: (kind: 1 file 2 dir 3 exec 4 symlink, name, oid_hex)."""
    out = bytearray()
    out += s32_be(len(entries))
    for kind, name, oid in entries:
        out.append(kind)
        out += len(name).to_bytes(2, "big")
        out += name
        out += bytes.fromhex(oid)
    return bytes(out)


def pack_commit(tree_hex: str, parents: list[str], author: bytes, committer: bytes,
                message: bytes) -> bytes:
    out = bytearray()
    out += bytes.fromhex(tree_hex)
    out += s32_be(len(parents))
    for p in parents:
        out += bytes.fromhex(p)
    for want, buf in (("a", author), ("c", committer)):
        out += s32_be(len(buf))
        out += buf
    out += s32_be(len(message))
    out += message
    return bytes(out)


def pack_index(entries: list[dict]) -> bytes:
    out = bytearray()
    out += s32_be(len(entries))
    for e in entries:
        out += s32_be(e["mtime"])
        out += s32_be(e["size"])
        out += s32_be(e["mode"])
        out += bytes.fromhex(e["oid"])
        out += s32_be(len(e["path"]))
        out += e["path"]
    return bytes(out)


def pack_tag(oid_hex: str, tsel: int, name: bytes, tagger: bytes, message: bytes) -> bytes:
    out = bytearray(bytes.fromhex(oid_hex))
    out.append(tsel)
    out += len(name).to_bytes(4, "big") + name
    out += len(tagger).to_bytes(4, "big") + tagger
    out += len(message).to_bytes(4, "big") + message
    return bytes(out)


def pack_diff(old: bytes, new: bytes) -> bytes:
    return len(old).to_bytes(4, "big") + old + len(new).to_bytes(4, "big") + new


def pack_ignore(patterns: bytes, paths: list[bytes]) -> bytes:
    out = bytearray(len(patterns).to_bytes(4, "big") + patterns)
    out += len(paths).to_bytes(4, "big")
    for p in paths:
        out += len(p).to_bytes(4, "big") + p
    return bytes(out)


def pack_files(entries: list[tuple[bytes, str]]) -> bytes:
    out = bytearray()
    out += s32_be(len(entries))
    for path, oid in entries:
        out += s32_be(len(path))
        out += path
        out += bytes.fromhex(oid)
    return bytes(out)


# ------------------------------------------------------------------ tests
class Suite:
    def __init__(self, tmp: str) -> None:
        self.k = GitKernel()
        self.tmp = tmp
        self.failures = 0
        self.checks = 0

    def check(self, name: str, ok: bool, detail: str = "") -> None:
        self.checks += 1
        if ok:
            print(f"  ok   {name}")
        else:
            self.failures += 1
            print(f"  FAIL {name}  {detail}")

    # --- SHA-1 / blob ids against real git -----------------------------
    def test_sha1(self) -> None:
        print("sha1 / blob object ids vs git hash-object")
        cases = [b"", b"a", b"abc", b"hello\n", b"\x00" * 55, b"\x00" * 56,
                 b"\x00" * 63, b"\x00" * 64, b"\x00" * 65,
                 bytes(range(256)) * 16, b"line one\nline two\n"]
        for msg in cases:
            want = hashlib.sha1(msg).hexdigest()
            got = self.k.call("sha1_main", msg).text
            self.check(f"sha1 len={len(msg)}", got == want, f"{got} != {want}")

        # blob oid: canonical "blob <len>\0<content>" hash, and the object body
        repo = os.path.join(self.tmp, "oracle")
        os.makedirs(repo, exist_ok=True)
        git("init", "-q", cwd=repo)
        for i, msg in enumerate(cases):
            p = os.path.join(repo, f"f{i}.bin")
            open(p, "wb").write(msg)
            git("add", f"f{i}.bin", cwd=repo)
            want = git("rev-parse", f":f{i}.bin", cwd=repo).strip()
            rep = self.k.call("blob_main", msg)
            self.check(f"blob len={len(msg)} oid", len(rep.objects) == 1 and rep.objects[0][0] == want,
                       f"{rep.objects[:1]} != {want}")
            self.check(f"blob len={len(msg)} body", rep.objects and rep.objects[0][1] == msg)

    # --- tree objects ---------------------------------------------------
    def test_tree(self) -> None:
        print("tree objects vs git write-tree")
        repo = os.path.join(self.tmp, "tree")
        shutil.rmtree(repo, ignore_errors=True)
        os.makedirs(repo)
        git("init", "-q", cwd=repo)
        layout = {
            "a.txt": b"alpha\n",
            "b.txt": b"beta\n",
            "dir/c.txt": b"gamma\n",
            "dir/sub/d.txt": b"delta\n",
            "zed.txt": b"z\n",
        }
        oids: dict[str, str] = {}
        for rel, content in layout.items():
            p = os.path.join(repo, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, "wb").write(content)
            oids[rel] = git("hash-object", "-w", rel, cwd=repo).strip()
        git("add", "-A", cwd=repo)
        want = git("write-tree", cwd=repo).strip()

        def tree_at(path: str) -> str:
            line = git("ls-tree", want, path, cwd=repo).strip()
            return line.split()[2]

        # leaf trees first, bottom-up: dir/sub, dir, root
        sub_entries = [(1, b"d.txt", oids["dir/sub/d.txt"])]
        rep = self.k.call("tree_main", pack_tree(sub_entries))
        sub_oid = rep.objects[0][0] if rep.objects else ""
        self.check("tree dir/sub oid", sub_oid == tree_at("dir/sub"),
                   f"{sub_oid} != {tree_at('dir/sub')}")

        dir_entries = [(1, b"c.txt", oids["dir/sub/c.txt"] if "dir/sub/c.txt" in oids else oids["dir/c.txt"]), (2, b"sub", sub_oid)]
        rep = self.k.call("tree_main", pack_tree(dir_entries))
        dir_oid = rep.objects[0][0] if rep.objects else ""
        self.check("tree dir oid", dir_oid == tree_at("dir"), f"{dir_oid} != {tree_at('dir')}")

        root_entries = [(1, b"a.txt", oids["a.txt"]), (1, b"b.txt", oids["b.txt"]),
                        (2, b"dir", dir_oid), (1, b"zed.txt", oids["zed.txt"])]
        rep = self.k.call("tree_main", pack_tree(root_entries))
        root_oid = rep.objects[0][0] if rep.objects else ""
        self.check("tree root oid", root_oid == want, f"{root_oid} != {want}")

        # serialized body must match git cat-file tree output byte-for-byte
        raw = subprocess.run(["git", "cat-file", "tree", want], cwd=repo,
                             capture_output=True).stdout
        self.check("tree root body bytes", rep.objects and rep.objects[0][1] == raw,
                   f"{len(rep.objects[0][1]) if rep.objects else 0} != {len(raw)} bytes")

        # ordering: git sorts "a" < "a.txt" < "a/" and dirs compare as name+'/'
        order_entries = [(1, b"a.txt", oids["a.txt"]), (1, b"a", oids["a.txt"]),
                         (2, b"a", dir_oid), (1, b"a-b", oids["b.txt"])]
        rep_o = self.k.call("tree_main", pack_tree(order_entries))
        body = rep_o.objects[0][1]
        names = []
        i = 0
        while i < len(body):
            sp = body.index(b" ", i)
            nul = body.index(b"\0", sp)
            names.append(body[sp + 1:nul])
            i = nul + 21
        self.check("tree ordering", names == [b"a", b"a-b", b"a.txt", b"a"],
                   f"{names}")

    # --- commits --------------------------------------------------------
    def test_commit(self) -> None:
        print("commit objects vs git commit-tree")
        repo = os.path.join(self.tmp, "commit")
        shutil.rmtree(repo, ignore_errors=True)
        os.makedirs(repo)
        git("init", "-q", cwd=repo)
        open(os.path.join(repo, "a.txt"), "wb").write(b"alpha\n")
        git("add", "-A", cwd=repo)
        tree = git("write-tree", cwd=repo).strip()
        author = b"QMinSky <root@qminsky.local> 1700000000 +0000"
        msg = b"first commit\n"
        want = git("commit-tree", tree, "-m", "first commit", cwd=repo).strip()
        rep = self.k.call("commit_main", pack_commit(tree, [], author, author, msg))
        got = rep.objects[0][0] if rep.objects else ""
        self.check("commit oid (no parent)", got == want, f"{got} != {want}")

        body = rep.objects[0][1] if rep.objects else b""
        want_body = subprocess.run(["git", "cat-file", "commit", want], cwd=repo,
                                   capture_output=True).stdout
        self.check("commit body bytes", body == want_body,
                   f"{body!r} != {want_body!r}")

        # a second commit with a parent, parsed back through parse_commit_main
        want2 = git("commit-tree", tree, "-p", want, "-m", "second commit", cwd=repo).strip()
        msg2 = b"second commit\n"
        rep2 = self.k.call("commit_main", pack_commit(tree, [want], author, author, msg2))
        got2 = rep2.objects[0][0] if rep2.objects else ""
        self.check("commit oid (one parent)", got2 == want2, f"{got2} != {want2}")
        parsed = self.k.call("parse_commit_main", rep2.objects[0][1])
        c = parsed.commits[0] if parsed.commits else {}
        self.check("parse tree", c.get("tree") == tree)
        self.check("parse parents", c.get("parents") == [want])
        self.check("parse author", c.get("author") == author)
        self.check("parse message", c.get("message") == msg2)

        # parse a commit written by real git (message with blank line)
        real = git("commit-tree", tree, "-p", want2, "-m", "third\n\nbody line", cwd=repo).strip()
        raw = subprocess.run(["git", "cat-file", "commit", real], cwd=repo,
                             capture_output=True).stdout
        c3 = self.k.call("parse_commit_main", raw).commits[0]
        self.check("parse real commit tree", c3.get("tree") == tree)
        self.check("parse real commit parents", c3.get("parents") == [want2])
        self.check("parse real commit message", c3.get("message") == b"third\n\nbody line\n",
                   f"{c3.get('message')!r}")

    # --- index ----------------------------------------------------------
    def test_index(self) -> None:
        print("v2 index vs git ls-files")
        repo = os.path.join(self.tmp, "index")
        shutil.rmtree(repo, ignore_errors=True)
        os.makedirs(repo)
        git("init", "-q", cwd=repo)
        files = {"a.txt": b"alpha\n", "dir/b.txt": b"beta\n", "z": b"z\n"}
        entries = []
        for rel, content in files.items():
            p = os.path.join(repo, rel)
            os.makedirs(os.path.dirname(p) or repo, exist_ok=True)
            open(p, "wb").write(content)
            entries.append({"path": rel.encode(), "mode": 0o100644,
                            "oid": hashlib.sha1(b"blob %d\0" % len(content) + content).hexdigest(),
                            "size": len(content), "mtime": 1700000000})
        rep = self.k.call("index_main", pack_index(entries))
        idx = rep.objects[0][1] if rep.objects else b""
        self.check("index starts with DIRC", idx[:4] == b"DIRC")
        self.check("index version 2", idx[4:8] == (2).to_bytes(4, "big"))
        self.check("index trailer sha1", idx[-20:] == hashlib.sha1(idx[:-20]).digest())
        # real git must accept the index
        open(os.path.join(repo, ".git", "index"), "wb").write(idx)
        listed = git("ls-files", "-s", cwd=repo).strip().splitlines()
        want = [f"100644 {entries[0]['oid']} 0\t{os.fsdecode(entries[0]['path'])}",
                f"100644 {entries[1]['oid']} 0\t{os.fsdecode(entries[1]['path'])}",
                f"100644 {entries[2]['oid']} 0\tz"]
        self.check("git ls-files reads our index", sorted(listed) == sorted(want),
                   f"{listed} != {want}")
        # and our parser reads it back
        parsed = self.k.call("parse_index_main", idx)
        self.check("index round-trip count", len(parsed.entries) == 3)
        self.check("index round-trip paths",
                   [e["path"] for e in parsed.entries] == [e["path"] for e in entries],
                   f"{[e['path'] for e in parsed.entries]}")
        self.check("index round-trip oids",
                   [e["oid"] for e in parsed.entries] == [e["oid"] for e in entries])
        # tampered trailer must be rejected
        bad = idx[:-1] + bytes([idx[-1] ^ 0xFF])
        rej = self.k.call("parse_index_main", bad)
        self.check("index tamper rejected", bool(rej.errors), f"{rej.entries}")

    # --- status ---------------------------------------------------------
    def test_status(self) -> None:
        print("status comparison (head / index / worktree)")
        # tiny maps built by hand
        def blob_oid(c: bytes) -> str:
            return hashlib.sha1(b"blob %d\0" % len(c) + c).hexdigest()

        a0, a1, b0 = blob_oid(b"a0\n"), blob_oid(b"a1\n"), blob_oid(b"b0\n")
        head = [(b"keep.txt", a0), (b"mod.txt", a0), (b"gone.txt", b0)]
        index = [(b"keep.txt", a0), (b"mod.txt", a1), (b"new.txt", b0), (b"gone.txt", b0)]
        work = [(b"keep.txt", a0), (b"mod.txt", a0), (b"new.txt", b0), (b"untracked.txt", b0)]
        payload = pack_files(head) + pack_files(index) + pack_files(work)
        rep = self.k.call("status_main", payload)
        want = {
            b"gone.txt": (" ", "D"),
            b"mod.txt": ("M", "M"),
            b"new.txt": ("A", " "),
            b"untracked.txt": ("?", "?"),
        }
        got = {p: (x, y) for x, y, p in rep.diffs if p != b"keep.txt"}
        self.check("status codes", got == want, f"{got} != {want}")
        self.check("status ignores clean file", b"keep.txt" not in [p for _, _, p in rep.diffs])

    def test_object_readers(self) -> None:
        print("cat-file / tree-list readers")
        blob = b"blob 5\0hello"
        rep = self.k.call("catfile_main", blob)
        self.check("cat-file type", rep.text_chunks[:1] == [b"blob"], f"{rep.text_chunks[:1]}")
        self.check("cat-file raw body", rep.raw == b"hello", f"{rep.raw!r}")

        repo = os.path.join(self.tmp, "readers")
        shutil.rmtree(repo, ignore_errors=True)
        os.makedirs(repo)
        git("init", "-q", cwd=repo)
        for rel, content in {"a.txt": b"a\n", "dir/b.txt": b"b\n"}.items():
            p = os.path.join(repo, rel)
            os.makedirs(os.path.dirname(p) or repo, exist_ok=True)
            open(p, "wb").write(content)
        git("add", "-A", cwd=repo)
        tree = git("write-tree", cwd=repo).strip()
        raw = subprocess.run(["git", "cat-file", "tree", tree], cwd=repo,
                             capture_output=True).stdout
        rep = self.k.call("tree_list_main", raw)
        got = [(int(e["mode"], 8), e["name"], e["oid"]) for e in rep.tree_entries]
        want = []
        for line in git("ls-tree", tree, cwd=repo).strip().splitlines():
            meta, name = line.split("\t", 1)
            mode, typ, oid = meta.split()
            want.append((int(mode, 8), name.encode(), oid))
        self.check("tree-list entries", got == want, f"{got} != {want}")

    def test_tag(self) -> None:
        print("annotated tags vs git tag -a")
        repo = os.path.join(self.tmp, "tag")
        shutil.rmtree(repo, ignore_errors=True)
        os.makedirs(repo)
        git("init", "-q", cwd=repo)
        open(os.path.join(repo, "a.txt"), "wb").write(b"alpha\n")
        git("add", "-A", cwd=repo)
        commit = git("commit-tree", git("write-tree", cwd=repo).strip(), "-m", "c", cwd=repo).strip()
        tagger = b"root <root@qminsky.local> 1700000000 +0000"
        env = {"GIT_COMMITTER_NAME": "root", "GIT_COMMITTER_EMAIL": "root@qminsky.local"}
        git("tag", "-a", "v1", "-m", "release one", commit, cwd=repo, env=env)
        want = git("rev-parse", "v1", cwd=repo).strip()
        rep = self.k.call("tag_main", pack_tag(commit, 1, b"v1", tagger, b"release one\n"))
        got = rep.objects[0][0] if rep.objects else ""
        self.check("annotated tag oid", got == want, f"{got} != {want}")
        body = rep.objects[0][1] if rep.objects else b""
        want_body = subprocess.run(["git", "cat-file", "tag", want], cwd=repo,
                                   capture_output=True).stdout
        self.check("annotated tag body", body == want_body, f"{body!r} != {want_body!r}")

    def test_diff(self) -> None:
        print("line diff vs LCS (ops reconstruct the new text)")
        cases = [
            (b"", b""),
            (b"", b"one\ntwo\n"),
            (b"one\ntwo\n", b""),
            (b"a\nb\nc\n", b"a\nb\nc\n"),
            (b"a\nb\nc\n", b"a\nB\nc\n"),
            (b"a\nb\nc\n", b"a\nX\nb\nc\n"),
            (b"a\nb\nc\n", b"a\nc\n"),
            (b"one\ntwo", b"one\ntwo\n"),
            (b"x\ny\nz\n", b"z\ny\nx\n"),
            (bytes(range(40)) + b"\n" + b"tail", b"head\n" + bytes(range(40)) + b"\n"),
        ]
        for old, new in cases:
            rep = self.k.call("diff_main", pack_diff(old, new))
            rebuilt = b"".join(line + b"\n" for kind, line in rep.dlines if kind in " +")
            want = new
            if old or new:
                # every emitted line carries a newline; the last line may not
                if new and not new.endswith(b"\n"):
                    want = new + b"\n"
                rebuilt = rebuilt
            self.check(f"diff reconstruct {len(old)}->{len(new)}", rebuilt == want,
                       f"{rebuilt!r} != {want!r}")
            ol = new.splitlines()
            nl = old.splitlines()
            # LCS length on line lists must explain the +/- counts
            m, n = len(nl), len(ol)
            dp = [[0] * (n + 1) for _ in range(m + 1)]
            for r in range(m - 1, -1, -1):
                for c in range(n - 1, -1, -1):
                    dp[r][c] = 1 + dp[r + 1][c + 1] if nl[r] == ol[c] else max(dp[r + 1][c], dp[r][c + 1])
            lcs = dp[0][0]
            minus = sum(1 for k, _ in rep.dlines if k == "-")
            plus = sum(1 for k, _ in rep.dlines if k == "+")
            self.check(f"diff counts {len(old)}->{len(new)}", minus == m - lcs and plus == n - lcs,
                       f"-{minus}/+{plus} vs lcs {lcs} of {m}/{n}")
        # a big input falls back but still reconstructs
        big_old = b"".join(b"line %d\n" % i for i in range(1200))
        big_new = big_old.replace(b"line 600\n", b"LINE 600\n")
        rep = self.k.call("diff_main", pack_diff(big_old, big_new))
        self.check("diff fallback flagged", rep.diff_meta and rep.diff_meta["fallback"] is True,
                   str(rep.diff_meta))
        rebuilt = b"".join(line + b"\n" for kind, line in rep.dlines if kind in " +")
        self.check("diff fallback reconstructs", rebuilt == big_new)

    def test_ignore(self) -> None:
        print("gitignore matcher vs git check-ignore")
        repo = os.path.join(self.tmp, "ignore")
        shutil.rmtree(repo, ignore_errors=True)
        os.makedirs(os.path.join(repo, "build"), exist_ok=True)
        os.makedirs(os.path.join(repo, "dir"), exist_ok=True)
        os.makedirs(os.path.join(repo, "a", "b"), exist_ok=True)
        patterns = b"# comment\n*.log\n!keep.log\nbuild/\n/rootonly\ndir/*.tmp\n**/deep\n"
        open(os.path.join(repo, ".gitignore"), "wb").write(patterns)
        paths = [b"x.log", b"keep.log", b"sub/y.log", b"build/out.bin", b"a/build/z",
                 b"rootonly", b"sub/rootonly", b"dir/a.tmp", b"dir/sub/a.tmp",
                 b"a/b/deep", b"deep", b"src/main.c", b"dir/a.txt"]
        for p in paths:
            full = os.path.join(repo, os.fsdecode(p))
            os.makedirs(os.path.dirname(full) or repo, exist_ok=True)
            open(full, "wb").write(b"x")
        git("init", "-q", cwd=repo)
        want = set()
        for p in paths:
            r = subprocess.run(["git", "check-ignore", "-q", "--no-index", os.fsdecode(p)],
                               cwd=repo, capture_output=True)
            if r.returncode == 0:
                want.add(p)
        rep = self.k.call("ignore_main", pack_ignore(patterns, paths))
        got = set(rep.ignore)
        self.check("gitignore set", got == want, f"{sorted(got)} != {sorted(want)}")

    def test_negative_controls(self) -> None:
        print("negative controls (mutated kernel must fail)")
        src = open(SVL_SOURCE).read()
        tmp_svl = os.path.join(self.tmp, "mutated.svl")
        open(tmp_svl, "w").write(src.replace("1518500249", "1518500250", 1))
        try:
            k = GitKernel(tmp_svl)
        except Exception as exc:  # a gate refusal is also a caught mutation
            self.check("mutated kernel rejected or wrong", True, str(exc)[:60])
            return
        got = k.call("sha1_main", b"abc").text
        want = hashlib.sha1(b"abc").hexdigest()
        self.check("mutated SHA-1 constant detected", got != want, f"{got} == {want}")
        # determinism: the same call twice must agree
        a = self.k.call("blob_main", b"hello\n").objects
        b = self.k.call("blob_main", b"hello\n").objects
        self.check("blob deterministic", a == b)

    def run(self) -> int:
        self.test_sha1()
        self.test_tree()
        self.test_commit()
        self.test_index()
        self.test_status()
        self.test_object_readers()
        self.test_tag()
        self.test_diff()
        self.test_ignore()
        self.test_negative_controls()
        print(f"\n{self.checks - self.failures}/{self.checks} checks passed")
        print("RESULT OK" if self.failures == 0 else "RESULT FAIL")
        return 0 if self.failures == 0 else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--keep", action="store_true")
    args = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix="gitsvl_")
    try:
        rc = Suite(tmp).run()
        if args.keep:
            print(f"kept: {tmp}")
    finally:
        if not args.keep:
            shutil.rmtree(tmp, ignore_errors=True)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
