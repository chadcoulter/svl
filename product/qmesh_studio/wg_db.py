"""Host bridge for the SVL workgroup database.

The SVL module ``wg_core`` owns the schema, records, authorization decisions
and the compact snapshot format.  This module owns only the boring parts: it
loads the precompiled WASM, moves length-prefixed int arrays in and out of
linear memory, and persists the snapshot atomically.  No policy logic lives
here -- every join/approve/role decision is evaluated by ``wg_core``.

The database is a single process-wide store.  Requests are serialized with a
lock; that keeps the WASM instance simple and is fine for a pilot server.
"""

from __future__ import annotations

import json
import os
from contextlib import contextmanager
import re
import tempfile
import threading
import time
import zlib
from pathlib import Path
from typing import Any, Iterable

import wasmtime

ROLE_NAMES = {0: "member", 1: "admin", 2: "owner"}
STATE_NAMES = {0: "pending", 1: "active", 2: "revoked"}

# The SVL heap starts after its static strings.  Keep the host allocator well
# above it so the two never collide; the instance grows memory on demand.
HOST_BUMP = 0x200000
OUT_WORDS = 400000  # header + every full slot's worst-case record
LIST_WORDS = 4096
CONN_WORDS = 2048


class WorkgroupDbError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _auth_ref(account_id: Any) -> int:
    """Map a stable account id to the int stored in the SVL user record.

    qms_accounts.py ids are ``u_<8 hex>``; parse them directly.  Other ids get
    a stable 31-bit hash.  Auth refs are not secrets and are never written to
    the client.
    """
    s = str(account_id)
    if s.startswith("u_") and re.fullmatch(r"[0-9a-fA-F]{8}", s[2:]):
        ref = int(s[2:], 16)
        # 0 is the kernel's "not found" sentinel; never store an auth ref of 0.
        if ref == 0:
            return zlib.crc32(("u_00000000\x00").encode("utf-8")) & 0x7FFFFFFF
        return ref
    ref = zlib.crc32(s.encode("utf-8")) & 0x7FFFFFFF
    if ref == 0:
        ref = 1
    return ref


def _words_text(words: Iterable[int]) -> str:
    """Decode SVL text bytes (one byte per array element) to str."""
    return bytes(int(w) & 0xFF for w in words).decode("utf-8", "replace")


def _slice_text(words: list[int], pos: int, length: int) -> tuple[int, str]:
    raw = words[pos:pos + length]
    return pos + length, _words_text(raw)


class WorkgroupDb:
    def __init__(self, wasm_path: str | os.PathLike, snapshot_path: str | os.PathLike | None = None,
                 cap: int = 512, *, create: bool = True) -> None:
        self.wasm_path = Path(wasm_path)
        self.snapshot_path = Path(snapshot_path) if snapshot_path else None
        self.cap = int(cap)
        if self.cap < 1 or self.cap > 2048:
            raise ValueError("cap must be between 1 and 2048")
        self._lock = threading.RLock()
        self._engine = wasmtime.Engine()
        self._store = wasmtime.Store(self._engine)
        self._module = wasmtime.Module(self._engine, self.wasm_path.read_bytes())
        self._instance = wasmtime.Instance(self._store, self._module, [])
        self._exports = self._instance.exports(self._store)
        self._mem = self._exports["memory"]
        self._bump = HOST_BUMP
        self._db = 0
        self._snapshot: list[int] = []
        self._dirty = False
        if create:
            self._init_or_load()

    # ---- memory / array helpers -------------------------------------------------
    def _grow(self, need: int) -> None:
        pages = (need + 65535) // 65536
        have_pages = self._mem.size(self._store)
        if pages > have_pages:
            self._mem.grow(self._store, pages - have_pages)

    def _alloc(self, words: list[int]) -> int:
        """Allocate a length-prefixed SVL array; return its handle."""
        n = len(words)
        size = 4 + n * 4
        off = self._bump
        self._bump = off + size
        self._grow(self._bump)
        mem = self._mem
        mem.write(self._store, len(words).to_bytes(4, "little"), off)
        if n:
            mem.write(self._store, self._pack(words), off + 4)
        return off

    @staticmethod
    def _pack(words: Iterable[int]) -> bytes:
        # WASM linear memory is unsigned 32-bit; some values (pointers/hashes)
        # legitimately exceed signed 32-bit.  Serialize the bit pattern so
        # snapshots round-trip exactly.
        return b"".join((int(w) & 0xFFFFFFFF).to_bytes(4, "little") for w in words)

    def _read_word(self, handle: int, index: int) -> int:
        off = handle + 4 + index * 4
        raw = self._mem.read(self._store, off, off + 4)
        return struct_unpack(raw)[0]

    def _read_words(self, handle: int, n: int) -> list[int]:
        self._grow(handle + 4 + n * 4)
        raw = self._mem.read(self._store, handle + 4, handle + 4 + n * 4)
        return list(struct_unpack(raw))

    def _call(self, name: str, *args: int) -> int:
        try:
            return int(self._exports[name](self._store, *args))
        except Exception as exc:  # noqa: BLE001
            raise WorkgroupDbError(500, f"svl kernel {name} failed: {exc}") from exc

    def _save_snapshot(self) -> None:
        out = self._alloc([0] * OUT_WORDS)
        n = self._call("wg_core_wg_save", self._db, out, OUT_WORDS)
        if n < 0:
            raise WorkgroupDbError(500, "database snapshot too large")
        words = self._read_words(out, n)
        self._snapshot = words
        self._write_snapshot(words)
        self._dirty = False

    def _write_snapshot(self, words: list[int]) -> None:
        if self.snapshot_path is None:
            return
        self.snapshot_path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=str(self.snapshot_path.parent), prefix=".wg-", suffix=".db")
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(b"WGB1")
                f.write(len(words).to_bytes(4, "little"))
                f.write(self._pack(words))
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp, 0o600)
            os.replace(tmp, self.snapshot_path)
        finally:
            try:
                os.unlink(tmp)
            except OSError:
                pass

    def _read_snapshot(self) -> list[int] | None:
        if self.snapshot_path is None or not self.snapshot_path.exists():
            return None
        try:
            data = self.snapshot_path.read_bytes()
        except OSError:
            return None
        if len(data) < 8 or data[:4] != b"WGB1":
            raise WorkgroupDbError(500, "workgroup database is corrupt")
        n = int.from_bytes(data[4:8], "little")
        if n < 32 or 8 + n * 4 != len(data):
            raise WorkgroupDbError(500, "workgroup database has an invalid length")
        raw = data[8:]
        return list(struct_unpack(raw))

    def _init_or_load(self) -> None:
        words = self._read_snapshot()
        newdb = self._call("wg_core_wg_new", self.cap)
        if words is None:
            self._db = newdb
            self._snapshot = []
            self._dirty = False
            return
        snap = self._alloc(words)
        loaded = self._call("wg_core_wg_load", newdb, snap, len(words))
        if loaded != 0:
            raise WorkgroupDbError(500, "workgroup database snapshot did not load")
        self._db = newdb
        self._snapshot = words
        self._dirty = False

    # ---- record helpers ---------------------------------------------------------
    def _ensure_user(self, account_id: Any, label: str) -> int:
        ref = _auth_ref(account_id)
        uid = self._call("wg_core_wg_user_by_auth", self._db, ref)
        if uid != 0:
            return uid
        name = self._clip_text(str(account_id), 64) or "local"
        display = self._clip_text(label or name, 96) or "?"
        name_words = self._text_words(name, 64)
        display_words = self._text_words(display, 96)
        name_handle = self._alloc(name_words)
        display_handle = self._alloc(display_words)
        uid = self._call("wg_core_wg_create_user", self._db, name_handle, len(name_words),
                         display_handle, len(display_words), ref, int(time.time()))
        if uid < 0:
            raise WorkgroupDbError(500, "could not create workgroup user")
        self._save_snapshot()
        return uid

    def _clip_text(self, text: str, cap: int) -> str:
        """Clip text by UTF-8 bytes without splitting a code point.

        SVL text fields are byte arrays, so a character count bound is not
        enough for labels and account ids made of multibyte characters.
        """
        if len(text.encode("utf-8")) <= cap:
            return text
        out: list[str] = []
        used = 0
        for ch in text:
            n = len(ch.encode("utf-8"))
            if used + n > cap:
                break
            out.append(ch)
            used += n
        if not out:
            out.append("?")
        return "".join(out)

    def _text_words(self, text: str, cap: int) -> list[int]:
        """SVL text arrays are byte arrays: length in bytes, one int per byte."""
        b = text.encode("utf-8")
        if len(b) > cap:
            raise WorkgroupDbError(400, "text too long")
        return list(b)

    def _user(self, user_id: int) -> dict | None:
        out = self._alloc([0] * 400)
        n = self._call("wg_core_wg_user_get", self._db, user_id, out, 400)
        if n < 0:
            return None
        w = self._read_words(out, n)
        p = 0
        uid = w[p]; p += 1
        auth = w[p]; p += 1
        state = w[p]; p += 1
        created = w[p]; p += 1
        updated = w[p]; p += 1
        namelen = w[p]; p += 1
        p, name = _slice_text(w, p, namelen)
        dislen = w[p]; p += 1
        p, display = _slice_text(w, p, dislen)
        return {"id": uid, "auth_ref": auth, "state": state,
                "created": created, "updated": updated,
                "name": name, "label": display}

    def _workgroup(self, wg_id: int) -> dict | None:
        out = self._alloc([0] * 400)
        n = self._call("wg_core_wg_workgroup_get", self._db, wg_id, out, 400)
        if n < 0:
            return None
        w = self._read_words(out, n)
        p = 0
        gid = w[p]; p += 1
        owner = w[p]; p += 1
        state = w[p]; p += 1
        created = w[p]; p += 1
        updated = w[p]; p += 1
        slen = w[p]; p += 1
        p, slug = _slice_text(w, p, slen)
        namelen = w[p]; p += 1
        p, name = _slice_text(w, p, namelen)
        return {"id": gid, "owner": owner, "state": state,
                "created": created, "updated": updated,
                "slug": slug, "name": name}

    def _connection(self, conn_id: int) -> dict | None:
        out = self._alloc([0] * 400)
        n = self._call("wg_core_wg_connection_get", self._db, conn_id, out, 400)
        if n < 0:
            return None
        w = self._read_words(out, n)
        p = 0
        cid = w[p]; p += 1
        wg_id = w[p]; p += 1
        uid = w[p]; p += 1
        role = w[p]; p += 1
        state = w[p]; p += 1
        created = w[p]; p += 1
        updated = w[p]; p += 1
        devlen = w[p]; p += 1
        p, device = _slice_text(w, p, devlen)
        notelen = w[p]; p += 1
        p, note = _slice_text(w, p, notelen)
        return {"id": cid, "workgroup": wg_id, "user": uid, "role": role,
                "state": state, "created": created, "updated": updated,
                "device": device, "note": note}

    def _conn_view(self, conn_id: int, *, include_user: bool = True) -> dict | None:
        c = self._connection(conn_id)
        if c is None:
            return None
        c["role_name"] = ROLE_NAMES.get(c["role"], str(c["role"]))
        c["state_name"] = STATE_NAMES.get(c["state"], str(c["state"]))
        if include_user:
            u = self._user(c["user"])
            c["user_label"] = u["label"] if u else str(c["user"])
            c["user_name"] = u["name"] if u else str(c["user"])
        else:
            c["user_label"] = str(c["user"])
            c["user_name"] = str(c["user"])
        return c

    def _workgroup_view(self, wg_id: int, *, member_count: int | None = None,
                        pending_count: int | None = None) -> dict | None:
        wg = self._workgroup(wg_id)
        if wg is None:
            return None
        if member_count is None or pending_count is None:
            active_out = self._alloc([0] * CONN_WORDS)
            pending_out = self._alloc([0] * CONN_WORDS)
            ma = self._call("wg_core_wg_connections_for", self._db, wg_id, active_out, CONN_WORDS, 0)
            mp = self._call("wg_core_wg_connections_for", self._db, wg_id, pending_out, CONN_WORDS, 2)
            if ma < 0 or mp < 0:
                raise WorkgroupDbError(500, "could not count workgroup members")
            member_count = ma
            pending_count = mp
        # Report the live owner rather than the creator recorded when the
        # group was made: ownership can move to another account, and the
        # API's owner field must not point at a demoted or revoked user.
        owner = self._active_owner(wg_id) or wg["owner"]
        return {**wg, "owner": owner, "member_count": member_count,
                "pending_count": pending_count}

    def _my_role(self, uid: int, wg_id: int) -> int:
        return self._call("wg_core_wg_role_in", self._db, uid, wg_id)

    def _active_owner_count(self, workgroup_id: int) -> int:
        """Count active owner connections, or -1 if the kernel call fails."""
        out = self._alloc([0] * CONN_WORDS)
        n = self._call("wg_core_wg_connections_for", self._db, workgroup_id, out, CONN_WORDS, 0)
        if n < 0:
            return -1
        count = 0
        for i in range(n):
            c = self._connection(self._read_word(out, i))
            if c is not None and c["state"] == 1 and c["role"] == 2:
                count += 1
        return count

    def _active_owner(self, workgroup_id: int) -> int:
        """Return the user id of an active owner, or 0 if there is none."""
        out = self._alloc([0] * CONN_WORDS)
        n = self._call("wg_core_wg_connections_for", self._db, workgroup_id, out, CONN_WORDS, 0)
        if n < 0:
            return 0
        for i in range(n):
            c = self._connection(self._read_word(out, i))
            if c is not None and c["state"] == 1 and c["role"] == 2:
                return c["user"]
        return 0

    @contextmanager
    def request_scope(self):
        """Hold the DB lock for one HTTP request and reclaim the host arena.

        The host allocator is a bump pointer above the SVL heap.  Without a
        reset it would grow forever across requests; releasing it at the start
        of each request keeps memory bounded by the largest single request.
        The lock is already held by the nested calls (RLock), and holding it
        here also prevents two requests from resetting each other's arena.
        """
        with self._lock:
            self._bump = HOST_BUMP
            yield

    # ---- public API -------------------------------------------------------------
    def ensure_user(self, account_id: Any, label: str) -> int:
        with self._lock:
            return self._ensure_user(account_id, label)

    def create_workgroup(self, account_id: Any, label: str, slug: str, name: str) -> dict:
        slug = (slug or "").strip().lower()
        name = (name or "").strip()
        if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,63}", slug):
            raise WorkgroupDbError(400, "slug must be 1-64 chars: a-z, 0-9, . or -")
        if not name or len(name.encode("utf-8")) > 96:
            raise WorkgroupDbError(400, "name must be 1-96 bytes")
        with self._lock:
            uid = self._ensure_user(account_id, label)
            # Refuse a duplicate slug before creating the owner connection.
            probe = self._alloc(self._text_words(slug, 64))
            existing = self._call("wg_core_wg_workgroup_id", self._db, probe, len(slug))
            if existing != 0:
                raise WorkgroupDbError(409, "a workgroup with that slug already exists")
            slug_words = self._text_words(slug, 64)
            name_words = self._text_words(name, 96)
            slug_handle = self._alloc(slug_words)
            name_handle = self._alloc(name_words)
            wg_id = self._call("wg_core_wg_create_workgroup", self._db, slug_handle, len(slug_words),
                               name_handle, len(name_words), uid, int(time.time()))
            if wg_id < 0:
                raise WorkgroupDbError(500, "could not create workgroup")
            self._save_snapshot()
            view = self._workgroup_view(wg_id)
            if view is None:
                raise WorkgroupDbError(500, "created workgroup disappeared")
            view["my_role"] = "owner"
            view["my_conn"] = self._find_conn(uid, wg_id, active_only=True)
            return view

    def join(self, account_id: Any, label: str, slug: str, device: str = "browser") -> dict:
        slug = (slug or "").strip().lower()
        if not slug:
            raise WorkgroupDbError(400, "slug is required")
        device = (device or "browser").strip() or "browser"
        if len(device.encode("utf-8")) > 64:
            raise WorkgroupDbError(400, "device is too long")
        with self._lock:
            uid = self._ensure_user(account_id, label)
            probe = self._alloc(self._text_words(slug, 64))
            wg_id = self._call("wg_core_wg_workgroup_id", self._db, probe, len(slug))
            if wg_id == 0:
                raise WorkgroupDbError(404, "no workgroup with that slug")
            device_words = self._text_words(device, 64)
            device_handle = self._alloc(device_words)
            conn_id = self._call("wg_core_wg_rejoin", self._db, wg_id, uid,
                                 device_handle, len(device_words), int(time.time()))
            if conn_id < 0:
                raise WorkgroupDbError(409, "that request was revoked; ask an admin")
            self._save_snapshot()
            c = self._conn_view(conn_id)
            if c is None:
                raise WorkgroupDbError(500, "connection disappeared")
            wg = self._workgroup_view(wg_id)
            return {"workgroup": wg, "connection": c, "my_role": ROLE_NAMES.get(c["role"], str(c["role"])),
                    "state": c["state_name"]}

    def mine(self, account_id: Any, label: str) -> dict:
        with self._lock:
            uid = self._ensure_user(account_id, label)
            wg_out = self._alloc([0] * LIST_WORDS)
            nwg = self._call("wg_core_wg_workgroups_for", self._db, uid, wg_out, LIST_WORDS)
            if nwg < 0:
                raise WorkgroupDbError(500, "could not list workgroups")
            workgroups = []
            for i in range(nwg):
                wg_id = self._read_word(wg_out, i)
                wg = self._workgroup_view(wg_id)
                if wg is None:
                    continue
                role = self._my_role(uid, wg_id)
                conn_id = self._find_conn(uid, wg_id, active_only=False)
                conn = self._connection(conn_id) if conn_id else None
                active = conn is not None and conn["state"] == 1
                # A pending request is not a membership: keep it out of
                # "Your workgroups" so Discover can show "Request pending".
                if role < 1 and not active:
                    continue
                wg["my_role"] = ROLE_NAMES.get(role, str(role)) if role >= 0 else "none"
                wg["my_conn"] = conn_id
                workgroups.append(wg)
            pending_out = self._alloc([0] * LIST_WORDS)
            np = self._call("wg_core_wg_pending_for", self._db, uid, pending_out, LIST_WORDS)
            if np < 0:
                raise WorkgroupDbError(500, "could not list requests")
            pending = []
            for i in range(np):
                cid = self._read_word(pending_out, i)
                c = self._conn_view(cid)
                if c is None:
                    continue
                wg = self._workgroup_view(c["workgroup"])
                if wg is None:
                    continue
                pending.append({"connection": c, "workgroup": wg})
            approvals = self._approvals(uid)
            public = self._public_workgroups()
            return {"ok": True, "me": {"id": uid, "label": label},
                    "workgroups": workgroups, "pending": pending,
                    "approvals": approvals, "workgroups_public": public}

    def _approvals(self, uid: int) -> list[dict]:
        # Pending requests in workgroups where the caller is an admin/owner.
        result: list[dict] = []
        wg_out = self._alloc([0] * LIST_WORDS)
        nwg = self._call("wg_core_wg_workgroups_all", self._db, wg_out, LIST_WORDS)
        if nwg < 0:
            return result
        for i in range(nwg):
            wg_id = self._read_word(wg_out, i)
            if self._my_role(uid, wg_id) < 1:
                continue
            conn_out = self._alloc([0] * CONN_WORDS)
            n = self._call("wg_core_wg_connections_for", self._db, wg_id, conn_out, CONN_WORDS, 1)
            if n < 0:
                continue
            for j in range(n):
                cid = self._read_word(conn_out, j)
                c = self._conn_view(cid, include_user=True)
                if c is None or c["state"] != 0:
                    continue
                wg = self._workgroup_view(wg_id)
                if wg is None:
                    continue
                result.append({"connection": c, "workgroup": wg})
        return result

    def _public_workgroups(self) -> list[dict]:
        out = self._alloc([0] * LIST_WORDS)
        n = self._call("wg_core_wg_workgroups_all", self._db, out, LIST_WORDS)
        if n < 0:
            return []
        result = []
        for i in range(n):
            wg_id = self._read_word(out, i)
            wg = self._workgroup_view(wg_id)
            if wg is not None:
                result.append(wg)
        return result

    def _find_conn(self, uid: int, wg_id: int, *, active_only: bool) -> int | None:
        out = self._alloc([0] * CONN_WORDS)
        include_pending = 0 if active_only else 1
        n = self._call("wg_core_wg_connections_for", self._db, wg_id, out, CONN_WORDS, include_pending)
        if n < 0:
            return None
        fallback = None
        for i in range(n):
            cid = self._read_word(out, i)
            c = self._connection(cid)
            if c is None or c["user"] != uid:
                continue
            if c["state"] == 1:
                # Prefer a live connection when the caller asked for any: a
                # stale revoked row must not shadow an active one.
                return cid
            if fallback is None:
                fallback = cid
        return fallback

    def _mutating(self, account_id: Any, label: str, fn, *args: Any) -> dict:
        uid = self.ensure_user(account_id, label)
        return fn(uid, *args)

    def approve(self, account_id: Any, label: str, conn_id: int) -> dict:
        return self._mutating(account_id, label, self._approve, int(conn_id))

    def _approve(self, uid: int, conn_id: int) -> dict:
        c = self._connection(conn_id)
        if c is None:
            raise WorkgroupDbError(404, "request not found")
        if c["state"] != 0:
            raise WorkgroupDbError(409, "request is not pending")
        if self._my_role(uid, c["workgroup"]) < 1:
            raise WorkgroupDbError(403, "only a workgroup admin can approve requests")
        r = self._call("wg_core_wg_approve", self._db, conn_id, uid, int(time.time()))
        if r < 0:
            raise WorkgroupDbError(403, "only a workgroup admin can approve requests")
        self._save_snapshot()
        v = self._conn_view(conn_id)
        return {"connection": v, "workgroup": self._workgroup_view(c["workgroup"])}

    def reject(self, account_id: Any, label: str, conn_id: int) -> dict:
        return self._mutating(account_id, label, self._reject, int(conn_id))

    def _reject(self, uid: int, conn_id: int) -> dict:
        c = self._connection(conn_id)
        if c is None:
            raise WorkgroupDbError(404, "request not found")
        if c["state"] != 0:
            raise WorkgroupDbError(409, "request is not pending")
        if self._my_role(uid, c["workgroup"]) < 1:
            raise WorkgroupDbError(403, "only a workgroup admin can reject requests")
        r = self._call("wg_core_wg_reject", self._db, conn_id, uid, int(time.time()))
        if r < 0:
            raise WorkgroupDbError(403, "only a workgroup admin can reject requests")
        self._save_snapshot()
        return {"connection": self._conn_view(conn_id), "workgroup": self._workgroup_view(c["workgroup"])}

    def revoke(self, account_id: Any, label: str, conn_id: int) -> dict:
        return self._mutating(account_id, label, self._revoke, int(conn_id))

    def _revoke(self, uid: int, conn_id: int) -> dict:
        c = self._connection(conn_id)
        if c is None:
            raise WorkgroupDbError(404, "connection not found")
        if c["state"] != 1:
            raise WorkgroupDbError(409, "connection is not active")
        if c["user"] == uid and c["role"] == 2:
            raise WorkgroupDbError(409, "owner cannot revoke their own connection")
        if c["role"] == 2 and c["user"] != uid and self._active_owner_count(c["workgroup"]) <= 1:
            # The kernel also enforces this; the explicit check gives the UI a
            # clear reason instead of a generic permission failure.
            raise WorkgroupDbError(409, "cannot revoke the last owner")
        if self._my_role(uid, c["workgroup"]) < 1 and uid != c["user"]:
            raise WorkgroupDbError(403, "only a member can revoke their own connection or an admin can revoke anyone")
        r = self._call("wg_core_wg_revoke", self._db, conn_id, uid, int(time.time()))
        if r < 0:
            raise WorkgroupDbError(403, "not allowed to revoke that connection")
        self._save_snapshot()
        return {"connection": self._conn_view(conn_id), "workgroup": self._workgroup_view(c["workgroup"])}

    def set_role(self, account_id: Any, label: str, conn_id: int, role: int) -> dict:
        return self._mutating(account_id, label, self._set_role, int(conn_id), int(role))

    def _set_role(self, uid: int, conn_id: int, role: int) -> dict:
        if role not in (0, 1, 2):
            raise WorkgroupDbError(400, "role must be 0 (member), 1 (admin) or 2 (owner)")
        c = self._connection(conn_id)
        if c is None:
            raise WorkgroupDbError(404, "connection not found")
        if c["state"] != 1:
            raise WorkgroupDbError(409, "connection is not active")
        if self._my_role(uid, c["workgroup"]) < 1:
            raise WorkgroupDbError(403, "only a workgroup admin can change roles")
        if c["role"] == 2 and role != 2 and self._active_owner_count(c["workgroup"]) <= 1:
            raise WorkgroupDbError(409, "cannot change the last owner's role")
        r = self._call("wg_core_wg_set_role", self._db, conn_id, uid, role, int(time.time()))
        if r < 0:
            raise WorkgroupDbError(403, "not allowed to change that role")
        self._save_snapshot()
        return {"connection": self._conn_view(conn_id), "workgroup": self._workgroup_view(c["workgroup"])}

    def members(self, account_id: Any, label: str, workgroup_id: int, *, include_pending: bool = False) -> dict:
        return self._mutating(account_id, label, self._members, int(workgroup_id), include_pending)

    def _members(self, uid: int, workgroup_id: int, include_pending: bool) -> dict:
        wg = self._workgroup(workgroup_id)
        if wg is None:
            raise WorkgroupDbError(404, "workgroup not found")
        if self._my_role(uid, workgroup_id) < 0:
            # A non-member must not be able to enumerate the roster.  A pending
            # requester also has no active role, so they only see their own
            # request through /mine.
            raise WorkgroupDbError(403, "membership required")
        # Kernel flag 1 returns *every* connection for the group (active,
        # pending and revoked), so build the pending roster by asking for
        # active and pending separately: revoked rows must never appear.
        active_out = self._alloc([0] * CONN_WORDS)
        active_n = self._call("wg_core_wg_connections_for", self._db, workgroup_id, active_out, CONN_WORDS, 0)
        if active_n < 0:
            raise WorkgroupDbError(500, "could not list connections")
        ids = [self._read_word(active_out, i) for i in range(active_n)]
        if include_pending:
            pending_out = self._alloc([0] * CONN_WORDS)
            pending_n = self._call("wg_core_wg_connections_for", self._db, workgroup_id, pending_out, CONN_WORDS, 2)
            if pending_n < 0:
                raise WorkgroupDbError(500, "could not list connections")
            ids.extend(self._read_word(pending_out, i) for i in range(pending_n))
        items = []
        for cid in ids:
            c = self._conn_view(cid)
            if c is None:
                continue
            if not include_pending and c["state"] != 1:
                continue
            if c["state"] == 0 and self._my_role(uid, workgroup_id) < 1:
                continue
            items.append(c)
        return {"workgroup": wg, "connections": items}

    def workgroups(self) -> dict:
        with self._lock:
            return {"ok": True, "workgroups": self._public_workgroups()}


def struct_unpack(raw: bytes) -> list[int]:
    import struct
    return list(struct.unpack("<%dI" % (len(raw) // 4), raw))