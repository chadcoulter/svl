# SVL git core for the QMinSky OS terminal

`gitsvl.svl` is a git core written in SVL. The QMinSky OS shell command `git`
(`product/qmesh_studio/site/git_core.js`) drives it, so the OS can version files
in its own virtual filesystem.

## Split

SVL owns the protocol/computation (`gitsvl.svl`):

* SHA-1 and the git object hash (`"<type> <len>\0" + body`)
* blob, tree and commit serialization; git's `base_name_compare` tree ordering
* v2 index file layout, 8-byte entry padding, trailing SHA-1, and parsing
* commit parsing (headers, parents, author/committer, message)
* the HEAD/index/worktree status comparison
* `cat-file` header parsing and tree entry listing

The host (`git_core.js`) owns everything that touches the OS: the text-only
VFS, the object store encoding, refs/HEAD, the worktree walk, identity and
clock, and terminal rendering. The kernel performs no I/O: the host supplies a
request byte array through `req_byte`/`req_len` exports and reads a framed
byte stream (`OBJ`/`TEXT`/`RAW`/`ERR`/`ENTRY`/`COMMIT`/`TENTRY`/`DIFF`) from
`emit_byte`.

## Storage format

The OS VFS stores text, so a loose object is kept as
`base64("<type> <len>\0" + body)` at `/repo/.git/objects/ab/cdef...`.
That is the canonical git object with zlib removed; the object id is SHA-1 of
exactly the stored bytes. The index is `base64(<v2 index file>)` at
`/repo/.git/index`. Exporting to a real repository is only
`base64-decode → zlib-compress → write`, which
`verify_browser_export.py` does and then asks git to validate.

## Commands

```
git init [path]             git status
git add [-A|-f] <path>...   git rm [-r] [--cached] <path>...
git commit -m "msg"         git branch [-d] [name]
git checkout [-b] <name>    git switch [-c] <name>
git merge <branch>          git tag [-a] [-m msg] [-d] [name] [rev]
git log [--oneline] [rev]   git show [--stat] [rev]
git diff [--stat|--cached|--name-status] [rev] [rev] [-- path]
git ls-files [-s]           git ls-tree [rev]
git cat-file [-t|-p] <rev>  git rev-parse <rev>        (rev:path, rev^, rev~N, rev^N work)
```

`.gitignore` at the repository root filters untracked files in `status`, `add`
and `diff`; `git add -f` overrides it.  Branches, lightweight and annotated
tags, `checkout`/`switch` with worktree update, and fast-forward `merge` are
implemented.  `diff` computes line operations in SVL (LCS) and formats unified
hunks in the host.

## Verification

Kernel vs real git (`git_svl_harness.py`, 88 checks): SHA-1 for lengths
0..4096 including the 55/56/63/64/65 padding boundaries; blob ids and bodies
against `git hash-object`; tree ids, bodies and ordering against
`git write-tree`/`cat-file tree`; commit ids and bodies against
`git commit-tree` and parsing of real commits; annotated tag ids and bodies
against `git tag -a`; the v2 index written to a real repository and read back
by `git ls-files` (tampered trailer rejected); the status matrix; the line
diff checked for exact reconstruction and LCS-minimal +/- counts (with the
large-input fallback); the `.gitignore` matcher against `git check-ignore`; a
mutated SHA-1 constant must change the digest; determinism.  `RESULT OK`
requires all checks.

End-to-end (`verify_browser_export.py`): a repository created in the OS
terminal through the real UI is exported from the VFS and rebuilt as a real
git repository; `git fsck --strict` passes, HEAD/branch/tag refs match,
annotated tags peel to their commits, `git log` walks all commits,
`ls-tree -r`, the index and `git status --porcelain` agree with the OS
(ignored files stay hidden), deleted paths are absent, and `HEAD:path` returns
the committed content.

## Build

```
python3 product/qmesh_studio/build_git.py          # -> site/git_svl.wasm
python3 product/qmesh_studio/build_git.py --check  # drift check
make -C product/qmesh_studio git-kernel verify-git
```

## Boundary

Not implemented: zlib/packfiles (objects are uncompressed base64), three-way
merge (only fast-forward), rebase/cherry-pick, rename detection, partial
staging (`add -p`/hunks), submodules, and symlinks/executable modes (the VFS
has no mode bits, so every entry is `100644`).  Only the root `.gitignore` is
read (no nested ignore files, no escaped trailing spaces).  The index stores
zeroed dev/ino/uid/gid and the worktree `updated` time; real git refreshes
those stat fields on first status without changing content.  `checkout`
refuses to discard staged or unstaged changes; untracked files that a switch
would overwrite are refused too.  Deleting a tracked file works through the
OS `rm` path now that the filesystem merge honours deletion tombstones
(7-day TTL); a tombstoned file is not resurrected by a stale tab's copy.
