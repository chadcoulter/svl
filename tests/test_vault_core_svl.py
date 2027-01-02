"""Verify the SVL vault core against an independent Python oracle.

The SVL module is the implementation.  This test compiles it through the
SVL gate, runs it under Wasmtime, and compares GF(256) parity, erasure
recovery, BB84 sifting, Toeplitz extraction, and bit packing with a
straightforward Python model.  The Python model is an oracle only; the
shipped engine is vault_core.svl.
"""
from __future__ import annotations

import random
import struct
import sys
from pathlib import Path

import wasmtime

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

VAULT_SVL = ROOT / "product" / "qmesh_studio" / "vault_core.svl"
BLOCK = 414
NODES = 8
DATA = 6
PARITY = 2


# ---------------- independent oracle ----------------
class GF:
    def __init__(self):
        self.exp = [0] * 510
        self.log = [0] * 256
        x = 1
        for i in range(255):
            self.exp[i] = x
            self.log[x] = i
            x <<= 1
            if x & 0x100:
                x ^= 0x11D
        for j in range(255, 510):
            self.exp[j] = self.exp[j - 255]

    def mul(self, a, b):
        if a == 0 or b == 0:
            return 0
        return self.exp[self.log[a] + self.log[b]]

    def inv(self, a):
        if a == 0:
            raise ValueError("gfInv(0)")
        return self.exp[255 - self.log[a]]

    def pow(self, a, e):
        if a == 0:
            return 1 if e == 0 else 0
        return self.exp[(self.log[a] * e) % 255]


GF = GF()
G = [[GF.pow(i + 1, j) for j in range(DATA)] for i in range(NODES)]


def oracle_parity(data_blocks):
    parity = [[0] * BLOCK for _ in range(PARITY)]
    for r in range(PARITY):
        for b in range(BLOCK):
            v = 0
            for j in range(DATA):
                v ^= GF.mul(G[DATA + r][j], data_blocks[j][b])
            parity[r][b] = v
    return parity


def oracle_solve(a, rhs):
    m = [list(a[i]) + [rhs[i]] for i in range(DATA)]
    for col in range(DATA):
        piv = next((r for r in range(col, DATA) if m[r][col] != 0), None)
        if piv is None:
            return None
        m[col], m[piv] = m[piv], m[col]
        inv = GF.inv(m[col][col])
        for c in range(col, DATA + 1):
            m[col][c] = GF.mul(m[col][c], inv)
        for r in range(DATA):
            if r == col or m[r][col] == 0:
                continue
            f = m[r][col]
            for c in range(col, DATA + 1):
                m[r][c] ^= GF.mul(f, m[col][c])
    return [m[i][DATA] for i in range(DATA)]


def oracle_recover(missing, available):
    # available: list of (index, block); at least DATA shards.
    if len(available) < DATA:
        return None
    rows = [G[idx] if idx >= DATA else [1 if j == idx else 0 for j in range(DATA)]
            for idx, _ in available[:DATA]]
    data_blocks = [[0] * BLOCK for _ in range(DATA)]
    for b in range(BLOCK):
        rhs = [available[i][1][b] for i in range(DATA)]
        x = oracle_solve(rows, rhs)
        if x is None:
            return None
        for j in range(DATA):
            data_blocks[j][b] = x[j]
    out = [None] * NODES
    for idx, block in available:
        out[idx] = block
    for idx in missing:
        if idx < DATA:
            out[idx] = data_blocks[idx][:]
        else:
            block = [0] * BLOCK
            for b in range(BLOCK):
                v = 0
                for j in range(DATA):
                    v ^= GF.mul(G[idx][j], data_blocks[j][b])
                block[b] = v
            out[idx] = block
    return out

def oracle_bb84_sift(a, ab, bb, bob):
    kept = []
    errors = 0
    for x, xb, yb, yb_ob in zip(a, ab, bb, bob):
        if xb == yb:
            kept.append(x)
            if x != yb_ob:
                errors += 1
    return kept, errors


def oracle_toeplitz(bits, t, m, n):
    # Correct general Toeplitz: out[i] = XOR_j t[i+j] & bits[j].
    out = []
    for i in range(m):
        p = 0
        for j in range(n):
            if t[i + j] and bits[j]:
                p ^= 1
        out.append(p)
    return out


def oracle_bits_to_bytes(bits):
    out = bytearray((len(bits) + 7) // 8)
    for i, bit in enumerate(bits):
        if bit:
            out[i >> 3] |= 1 << (7 - (i & 7))
    return list(out)


# ---------------- wasm adapter ----------------
class Core:
    def __init__(self, wasm: bytes):
        self.engine = wasmtime.Engine()
        self.store = wasmtime.Store(self.engine)
        self.module = wasmtime.Module(self.engine, wasm)
        self.instance = wasmtime.Instance(self.store, self.module, [])
        self.exports = self.instance.exports(self.store)
        self.mem = self.exports["memory"]
        self.base = 0x200000
        self.bump = self.base
        self.ge_off = self._alloc_array(GF.exp)
        self.gl_off = self._alloc_array(GF.log)
        self.g_off = self._alloc_array([0] * 48)
        self.call("vault_core_build_g", self.g_off, NODES, DATA, self.ge_off, self.gl_off)
        self.g = self._read_array(self.g_off, 48)

    def _ensure(self, need):
        size = self.mem.size(self.store)
        if need > size:
            pages = (need - size + 65535) // 65536
            self.mem.grow(self.store, pages)

    def _alloc(self, n):
        self._ensure(self.bump + (n + 1) * 4)
        off = self.bump
        self.bump += (n + 1) * 4
        return off

    def _write(self, off, vals):
        data = struct.pack("<%dI" % len(vals), *[v & 0xFFFFFFFF for v in vals])
        self.mem.write(self.store, data, off)

    def _read(self, off, n):
        raw = self.mem.read(self.store, off, off + 4 * n)
        return list(struct.unpack("<%dI" % n, raw))

    def _alloc_array(self, vals):
        """Allocate a length-prefixed [int] handle: [len, e0, e1, ...]."""
        n = len(vals)
        off = self._alloc(n + 1)
        self._write(off, [n])
        self._write(off + 4, vals)
        return off

    def _read_array(self, off, n):
        # Element data starts after the length word.
        return self._read(off + 4, n)

    def call(self, name, *args):
        return self.exports[name](self.store, *args)

    def compute_parity(self, data_blocks):
        flat = [b for block in data_blocks for b in block]
        data_off = self._alloc_array(flat)
        out_off = self._alloc_array([0] * (PARITY * BLOCK))
        rc = self.call("vault_core_compute_parity", data_off, DATA, BLOCK,
                       self.g_off, NODES, DATA, self.ge_off, self.gl_off, out_off)
        got = self._read_array(out_off, PARITY * BLOCK)
        return rc, [got[i * BLOCK:(i + 1) * BLOCK] for i in range(PARITY)]

    def recover_missing(self, missing, available):
        # available: list of (index, block)
        miss_off = self._alloc_array(missing)
        ai_off = self._alloc_array([idx for idx, _ in available])
        ab_off = self._alloc_array([b for _, block in available for b in block])
        sa_off = self._alloc_array([0] * 36)
        sx_off = self._alloc_array([0] * 6)
        sr_off = self._alloc_array([0] * 6)
        out_off = self._alloc_array([0] * (len(missing) * BLOCK))
        rc = self.call(
            "vault_core_recover_missing",
            miss_off, len(missing), ai_off, len(available), ab_off, BLOCK,
            self.g_off, NODES, DATA, self.ge_off, self.gl_off,
            sa_off, sx_off, sr_off, out_off,
        )
        got = self._read_array(out_off, len(missing) * BLOCK)
        return rc, [got[i * BLOCK:(i + 1) * BLOCK] for i in range(len(missing))]

    def bb84_sift(self, a, ab, bb, bob):
        n = len(a)
        ao = self._alloc_array(a)
        abo = self._alloc_array(ab)
        bbo = self._alloc_array(bb)
        boo = self._alloc_array(bob)
        ko = self._alloc_array([0] * n)
        so = self._alloc_array([0] * 2)
        k = self.call("vault_core_bb84_sift", ao, abo, bbo, boo, ko, so)
        kept = self._read_array(ko, k)
        stats = self._read_array(so, 2)
        return k, stats[0], stats[1], kept

    def toeplitz(self, bits, t, m, n):
        noff = self._alloc_array(bits)
        toff = self._alloc_array(t)
        boff = self._alloc_array([0] * m)
        rc = self.call("vault_core_toeplitz_extract", noff, toff, boff, m, n)
        return rc, self._read_array(boff, m)

    def bits_to_bytes(self, bits):
        n = len(bits)
        nbytes = (n + 7) // 8
        noff = self._alloc_array(bits)
        ooff = self._alloc_array([0] * nbytes)
        rc = self.call("vault_core_bits_to_bytes", ooff, noff, n, nbytes)
        return rc, self._read_array(ooff, nbytes)


def _rand_bytes(n, rng):
    return [rng.randrange(256) for _ in range(n)]


def test_vault_core():
    wasm = compile_file_to_wasm(VAULT_SVL.read_text(), export_all=True)
    wasm = bytes(wasmtime.wat2wasm(wasm))
    core = Core(wasm)

    # G from the SVL builder matches the Vandermonde oracle.
    assert core.g == [G[i][j] for i in range(NODES) for j in range(DATA)], "build_g mismatch"

    rng = random.Random(0x5EED)
    # GF spot checks through the exported mul/inv/pow.
    for _ in range(200):
        a, b = rng.randrange(256), rng.randrange(256)
        assert core.call("vault_core_gf_mul", a, b, core.ge_off, core.gl_off) == GF.mul(a, b)
        if a:
            assert core.call("vault_core_gf_inv", a, core.ge_off, core.gl_off) == GF.inv(a)
        if a:
            e = rng.randrange(256)
            assert core.call("vault_core_gf_pow", a, e, core.ge_off, core.gl_off) == GF.pow(a, e)

    # Parity: 30 random 6x414 data sets.
    for t in range(30):
        blocks = [_rand_bytes(BLOCK, rng) for _ in range(DATA)]
        rc, got = core.compute_parity(blocks)
        want = oracle_parity(blocks)
        assert rc == PARITY, (t, rc)
        assert got == want, f"parity mismatch case {t}"

    # Recovery: 1- and 2-shard losses, data and parity, 40 cases.
    for t in range(40):
        all_blocks = [_rand_bytes(BLOCK, rng) for _ in range(NODES)]
        if t % 3 == 0:
            missing = [0, NODES - 1]
        elif t % 3 == 1:
            missing = [DATA - 1, DATA]
        else:
            missing = [7, 2]
        available = [(i, all_blocks[i]) for i in range(NODES) if i not in missing]
        rc, got = core.recover_missing(missing, available)
        want_all = oracle_recover(missing, available)
        want = [want_all[i] for i in missing]
        assert rc == 1, (t, missing, rc)
        assert got == want, f"recovery mismatch case {t} missing {missing}"

    # Three missing must be refused (only two parity shards).
    all_blocks = [_rand_bytes(BLOCK, rng) for _ in range(NODES)]
    available = [(i, all_blocks[i]) for i in range(3, 8)]
    rc, _ = core.recover_missing([0, 1, 2], available)
    assert rc == 0, "3-shard loss should be refused"

    # BB84 sift: 20 cases, including the full 4096-bit demo size.
    for t in range(20):
        n = 4096 if t == 0 else rng.randrange(64, 3000)
        a = [rng.randrange(2) for _ in range(n)]
        ab = [rng.randrange(2) for _ in range(n)]
        bb = [rng.randrange(2) for _ in range(n)]
        bob = [rng.randrange(2) for _ in range(n)]
        k, kept_n, errors, kept = core.bb84_sift(a, ab, bb, bob)
        want_kept, want_errors = oracle_bb84_sift(a, ab, bb, bob)
        assert k == len(want_kept) == kept_n
        assert errors == want_errors
        assert kept == want_kept

    # Toeplitz: small cases plus the full 4096 -> 256 shape.  The oracle uses
    # the general n-column vector length n+m-1; the old 2m-1 vector would
    # fail here.
    for t in range(10):
        n = rng.randrange(17, 1200)
        m = rng.randrange(5, 300)
        bits = [rng.randrange(2) for _ in range(n)]
        tv = [rng.randrange(2) for _ in range(n + m - 1)]
        rc, got = core.toeplitz(bits, tv, m, n)
        want = oracle_toeplitz(bits, tv, m, n)
        assert rc == m
        assert got == want, f"toeplitz mismatch case {t}"

    n, m = 4096, 256
    bits = [rng.randrange(2) for _ in range(n)]
    tv = [rng.randrange(2) for _ in range(n + m - 1)]
    # Put a 1 at an index the old 2m-1 vector could not address.
    tv[1000] = 1
    rc, got = core.toeplitz(bits, tv, m, n)
    want = oracle_toeplitz(bits, tv, m, n)
    assert rc == m and got == want, "full-size Toeplitz mismatch"

    # Bit packing: random lengths including non-byte multiples.
    for t in range(20):
        n = rng.randrange(1, 5000)
        bits = [rng.randrange(2) for _ in range(n)]
        rc, got = core.bits_to_bytes(bits)
        assert rc == (n + 7) // 8
        assert got == oracle_bits_to_bytes(bits)

    print("RESULT OK vault_core svl: build_g, gf, parity 30, recovery 40, 3-shard refusal, "
          "bb84_sift 20, toeplitz 10+full 4096, bits_to_bytes 20")


if __name__ == "__main__":
    test_vault_core()
