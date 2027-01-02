#!/usr/bin/env python3
"""DNA storage frame/alignment demo with indels.

The demo separates the inner ECC (repetition code over bytes) from the
frame/alignment layer (segment markers + per-segment 24-bit checksums).
The channel applies insertions/deletions and substitutions; the fixed-frame
control extracts the payload at the original frame offsets, while the frame
layer uses the markers/checksums to correct indels inside the payload frames.

This is a synthetic storage/channel model, not a claim about any real DNA
storage system or sequencing platform.
"""

from __future__ import annotations

import argparse
import random
import time
from collections import Counter
from dataclasses import dataclass
from typing import Optional

NT = "ACGT"
BITS = {"A": "00", "C": "01", "G": "10", "T": "11"}
BIT2NT = {v: k for k, v in BITS.items()}

DATA_BYTES = 16
REPEAT = 3
INNER_BYTES = DATA_BYTES * REPEAT       # 48 bytes
PAYLOAD_NT = INNER_BYTES * 4            # 192 nt (2 bits per nt)
SEG_NT = 16
NSEG = PAYLOAD_NT // SEG_NT             # 12
MARKER_NT = 4
CHECKSUM_NT = 12                        # 24 bits
FRAME_NT = MARKER_NT + CHECKSUM_NT + SEG_NT  # 32 nt


def bytes_to_nt(data: bytes) -> str:
    if len(data) % 2:
        raise ValueError("byte string must have even length")
    bits = "".join(f"{b:08b}" for b in data)
    return "".join(BIT2NT[bits[i:i + 2]] for i in range(0, len(bits), 2))


def nt_to_bytes(nt: str) -> bytes:
    if len(nt) % 2:
        raise ValueError("nt string must have even length")
    bits = "".join(BITS[c] for c in nt)
    if not bits:
        return b""
    return int(bits, 2).to_bytes(len(bits) // 8, "big")


def int_to_nt_bits(value: int, nbits: int) -> str:
    bits = f"{value:0{nbits}b}"
    return "".join(BIT2NT[bits[i:i + 2]] for i in range(0, nbits, 2))


def nt_bits_to_int(ntstr: str) -> int:
    bits = "".join(BITS[c] for c in ntstr)
    return int(bits, 2) if bits else 0


def checksum24(payload_nt: str) -> int:
    """24-bit FNV-style checksum over the payload nt string."""
    h = 0x811C9DC5
    for ch in payload_nt:
        h = ((h ^ NT.index(ch)) * 0x01000193) & 0xFFFFFFFF
    return h & ((1 << 24) - 1)


def crc4(value: int) -> int:
    h = (value ^ 0x5A) & 0xFFFFFFFF
    h ^= h >> 2
    h = (h * 0x7FEB352D) & 0xFFFFFFFF
    h ^= h >> 4
    h = (h * 0x846CA68B) & 0xFFFFFFFF
    h ^= h >> 8
    return h & 0xF


def encode_marker(index: int) -> str:
    # 2 nt index (4 bits) + 2 nt checksum (4 bits)
    return int_to_nt_bits(index, 4) + int_to_nt_bits(crc4(index), 4)


def marker_index(marker: str) -> Optional[int]:
    if len(marker) != MARKER_NT:
        return None
    idx = nt_bits_to_int(marker[:2])
    if idx >= NSEG or crc4(idx) != nt_bits_to_int(marker[2:]):
        return None
    return idx


def inner_encode(message: bytes) -> bytes:
    return bytes(b for b in message for _ in range(REPEAT))


def inner_decode(inner: bytes) -> Optional[bytes]:
    """Majority-vote each byte; fail on three distinct values in a group."""
    if len(inner) != INNER_BYTES:
        return None
    out = bytearray()
    for i in range(0, len(inner), REPEAT):
        group = inner[i:i + REPEAT]
        counts = {}
        for b in group:
            counts[b] = counts.get(b, 0) + 1
        best = max(counts.values())
        if best < 2:
            return None
        out.append(max(counts, key=counts.get))
    return bytes(out)


def frame_encode(message: bytes) -> str:
    inner = inner_encode(message)
    payload_nt = bytes_to_nt(inner)
    if len(payload_nt) != PAYLOAD_NT:
        raise ValueError("payload length mismatch")
    out = []
    for i in range(NSEG):
        seg = payload_nt[i * SEG_NT:(i + 1) * SEG_NT]
        out.append(encode_marker(i))
        out.append(int_to_nt_bits(checksum24(seg), 24))
        out.append(seg)
    return "".join(out)


def payload_range(segment: int) -> tuple[int, int]:
    start = segment * FRAME_NT + MARKER_NT + CHECKSUM_NT
    return start, start + SEG_NT


def correct_payload(obs_seg: str, expected_nt: int, checksum: int,
                    max_edits: int = 2, budget: int = 20000) -> tuple[bool, str, int]:
    """Return (ok, corrected_nt, candidates) for a payload with <= max_edits."""
    candidates = set()

    def add_one_edit(s: str) -> None:
        if len(s) == expected_nt:
            for i, old in enumerate(s):
                for c in NT:
                    if c != old:
                        candidates.add(s[:i] + c + s[i + 1:])
            # Two indels can cancel in length (one insertion + one deletion).
            # Keep the intermediate 15/17-nt strings so the second edit can
            # reach the corrected 16-nt string.
            for i in range(len(s)):
                candidates.add(s[:i] + s[i + 1:])
            for i in range(len(s) + 1):
                for c in NT:
                    candidates.add(s[:i] + c + s[i:])
        elif len(s) == expected_nt - 2:
            # Two deletions in the observed payload: one insertion first,
            # then the second insertion/substitution in the next pass.
            for i in range(len(s) + 1):
                for c in NT:
                    candidates.add(s[:i] + c + s[i:])
            for i, old in enumerate(s):
                for c in NT:
                    if c != old:
                        candidates.add(s[:i] + c + s[i + 1:])
        elif len(s) == expected_nt - 1:
            for i in range(len(s) + 1):
                for c in NT:
                    candidates.add(s[:i] + c + s[i:])
            for i, old in enumerate(s):
                for c in NT:
                    if c != old:
                        candidates.add(s[:i] + c + s[i + 1:])
        elif len(s) == expected_nt + 1:
            for i in range(len(s)):
                candidates.add(s[:i] + s[i + 1:])
            for i, old in enumerate(s):
                for c in NT:
                    if c != old:
                        candidates.add(s[:i] + c + s[i + 1:])
        elif len(s) == expected_nt + 2:
            for i in range(len(s)):
                candidates.add(s[:i] + s[i + 1:])
            for i, old in enumerate(s):
                for c in NT:
                    if c != old:
                        candidates.add(s[:i] + c + s[i + 1:])

    if len(obs_seg) == expected_nt:
        candidates.add(obs_seg)
    add_one_edit(obs_seg)

    # A one-edit correction is common; check it before the two-edit blowup.
    for s in candidates:
        if len(s) == expected_nt and checksum24(s) == checksum:
            return True, s, len(candidates)

    if max_edits >= 2:
        # Apply one more edit to every one-edit candidate.  The candidate set
        # is small for a 16-nt frame (a few thousand), so the checksum is a
        # cheap oracle.  The caller caps the set with a budget.
        for s in list(candidates):
            add_one_edit(s)
            if len(candidates) > budget:
                return False, "", len(candidates)

    for s in candidates:
        if len(s) == expected_nt and checksum24(s) == checksum:
            return True, s, len(candidates)
    return False, "", len(candidates)


@dataclass
class FrameResult:
    ok: bool
    payload_nt: Optional[str] = None
    reason: str = ""
    candidates: int = 0


def _marker_positions(obs: str, start: int, end: int, index: int) -> list[int]:
    """Positions of a complete marker (index + checksum) for `index`."""
    out = []
    last = min(len(obs) - MARKER_NT, end)
    for p in range(max(0, start), last + 1):
        if marker_index(obs[p:p + MARKER_NT]) == index:
            out.append(p)
    return out


def frame_decode(obs: str, max_edits: int = 2, budget: int = 20000) -> FrameResult:
    """Walk the segments in order, using markers and per-segment checksums."""
    cur = 0
    parts: list[str] = []
    total_candidates = 0

    for i in range(NSEG):
        # Find the current marker.  The first marker can be shifted by an
        # insertion at the very start; later markers were found by the
        # previous segment's next-marker search.
        positions = _marker_positions(obs, cur, cur + 16, i)
        if not positions:
            return FrameResult(False, reason="marker_lost")
        p = positions[0]

        cs_start = p + MARKER_NT
        if cs_start + CHECKSUM_NT > len(obs):
            return FrameResult(False, reason="marker_lost")
        checksum = nt_bits_to_int(obs[cs_start:cs_start + CHECKSUM_NT])

        # The next marker is approximately FRAME_NT after the current one.
        # Indels in the current payload shift it; the search window covers
        # two edits.  Try each index occurrence in the window and accept the
        # first one whose payload correction matches the checksum.
        if i == NSEG - 1:
            # No next marker: the final frame runs to the end of the read.
            next_positions = [len(obs)]
        else:
            approx = p + FRAME_NT
            search_start = max(cs_start + CHECKSUM_NT, approx - 12)
            search_end = min(len(obs) - 1, approx + 12)
            next_positions = _marker_positions(obs, search_start, search_end, i + 1)
        if not next_positions:
            return FrameResult(False, reason="marker_lost")

        accepted = None
        for q in next_positions:
            obs_seg = obs[cs_start + CHECKSUM_NT:q]
            if len(obs_seg) < SEG_NT - max_edits or len(obs_seg) > SEG_NT + max_edits:
                continue
            ok, corrected, cands = correct_payload(
                obs_seg, SEG_NT, checksum, max_edits=max_edits, budget=budget
            )
            total_candidates += cands
            if ok:
                accepted = (q, corrected)
                break
        if accepted is None:
            # Distinguish a marker problem from an unrecoverable payload.
            # If the next marker exists but no payload correction matched,
            # report a checksum/budget failure rather than pretending the
            # marker was lost.
            if len(next_positions) == 1:
                return FrameResult(False, reason="bad_checksum", candidates=total_candidates)
            return FrameResult(False, reason="bad_checksum", candidates=total_candidates)

        q, corrected = accepted
        parts.append(corrected)
        cur = q

    payload = "".join(parts)
    if len(payload) != PAYLOAD_NT:
        return FrameResult(False, reason="bad_length")
    return FrameResult(True, payload_nt=payload, candidates=total_candidates)


def fixed_frame_decode(obs: str, clean: str, message: bytes) -> tuple[bool, str]:
    """Control: assume the original frame layout and ignore markers/checksums."""
    if len(obs) != len(clean):
        return False, "frame_shift"
    parts = []
    for i in range(NSEG):
        start, end = payload_range(i)
        parts.append(obs[start:end])
    try:
        inner = nt_to_bytes("".join(parts))
    except ValueError:
        return False, "frame_shift"
    msg = inner_decode(inner)
    if msg is None:
        return False, "inner_fail"
    if msg != message:
        return False, "block_fail"
    return True, "ok"


def corrupt(clean: str, k_indels: int, p_sub: float, rng: random.Random,
            scope: str = "segment", strategy: str = "distinct",
            run_bias: float = 0.0) -> str:
    """Apply indels (ordered first) then substitutions to a clean DNA string.

    ``scope='segment'`` restricts both indels and substitutions to payload
    frames; ``scope='any'`` allows edits anywhere (markers, checksums,
    payloads).
    """
    seq = list(clean)
    indel_positions: list[int] = []
    if scope == "segment":
        if strategy == "distinct":
            segs = rng.sample(range(NSEG), min(k_indels, NSEG))
            for i in segs:
                a, b = payload_range(i)
                indel_positions.append(rng.randrange(a, b))
            if len(indel_positions) < k_indels:
                pool = []
                for i in range(NSEG):
                    a, b = payload_range(i)
                    pool.extend(range(a, b))
                extra = rng.sample(pool, min(k_indels - len(indel_positions), len(pool)))
                indel_positions.extend(extra)
        elif strategy == "same":
            i = rng.randrange(NSEG)
            a, b = payload_range(i)
            indel_positions = rng.sample(range(a, b), min(k_indels, b - a))
            if k_indels > len(indel_positions):
                indel_positions.extend(rng.randrange(a, b) for _ in range(k_indels - len(indel_positions)))
        else:  # random payload positions
            pool = []
            for i in range(NSEG):
                a, b = payload_range(i)
                pool.extend(range(a, b))
            indel_positions = rng.sample(pool, min(k_indels, len(pool)))
    else:  # any position in the string
        indel_positions = rng.sample(range(len(clean)), min(k_indels, len(clean)))

    # Deduplicate while preserving the requested count where possible.
    indel_positions = list(dict.fromkeys(indel_positions))
    if len(indel_positions) < k_indels:
        pool = list(range(len(clean))) if scope == "any" else [
            p for i in range(NSEG) for p in range(*payload_range(i))
        ]
        indel_positions.extend(rng.choice(pool) for _ in range(k_indels - len(indel_positions)))
        indel_positions = list(dict.fromkeys(indel_positions))

    ops = []
    for pos in sorted(set(indel_positions), reverse=True):
        if rng.random() < 0.5:
            seq.pop(pos)
            ops.append((pos, "delete"))
        else:
            seq.insert(pos, NT[rng.randrange(4)])
            ops.append((pos, "insert"))
    seq = "".join(seq)

    # Substitution positions are chosen in clean coordinates, then mapped
    # through the indel operations so the scope still refers to the original
    # payload frames (indels first, substitutions second).
    if scope == "segment":
        allowed = [p for i in range(NSEG) for p in range(*payload_range(i))]
    else:
        allowed = list(range(len(clean)))
    indel_set = set(p for p, _ in ops)
    sub_clean: list[int] = []
    i = 0
    while i < len(allowed):
        j = allowed[i]
        if j in indel_set:
            i += 1
            continue
        if rng.random() < p_sub:
            run_len = rng.choice([2, 2, 3]) if (run_bias > 0 and rng.random() < run_bias) else 1
            for jj in range(i, min(len(allowed), i + run_len)):
                jj_clean = allowed[jj]
                if jj_clean not in indel_set:
                    sub_clean.append(jj_clean)
            i += run_len
        else:
            i += 1

    chars = list(seq)
    for j in sub_clean:
        obs_idx = (j
                   + sum(1 for pos, op in ops if op == "insert" and pos <= j)
                   - sum(1 for pos, op in ops if op == "delete" and pos < j))
        if 0 <= obs_idx < len(chars):
            old = chars[obs_idx]
            chars[obs_idx] = NT[(NT.index(old) + rng.randrange(1, 4)) % 4]
    return "".join(chars)


def run_config(clean: str, message: bytes, *, scope: str, strategy: str, k: int,
               p_sub: float, trials: int, seed: int, run_bias: float = 0.0) -> dict:
    fixed_ok = 0
    frame_ok = 0
    frame_reasons: Counter[str] = Counter()
    fixed_reasons: Counter[str] = Counter()
    frame_times = []
    for t in range(trials):
        rng = random.Random(seed + 1000003 * t + (0 if scope == "segment" else 7919))
        obs = corrupt(clean, k, p_sub, rng, scope=scope, strategy=strategy, run_bias=run_bias)

        t0 = time.perf_counter()
        f_ok, f_reason = fixed_frame_decode(obs, clean, message)
        fixed_ok += int(f_ok)
        fixed_reasons[f_reason] += 1

        t1 = time.perf_counter()
        fres = frame_decode(obs)
        frame_times.append(time.perf_counter() - t1)
        if fres.ok and fres.payload_nt is not None:
            try:
                inner = inner_decode(nt_to_bytes(fres.payload_nt))
            except ValueError:
                inner = None
            if inner == message:
                frame_ok += 1
            elif inner is None:
                frame_reasons["inner_fail"] += 1
            else:
                frame_reasons["false_candidate"] += 1
        else:
            frame_reasons[fres.reason] += 1

    return {
        "scope": scope,
        "strategy": strategy,
        "k": k,
        "p_sub": p_sub,
        "run_bias": run_bias,
        "trials": trials,
        "fixed_ok": fixed_ok,
        "frame_ok": frame_ok,
        "fixed_reasons": fixed_reasons,
        "frame_reasons": frame_reasons,
        "frame_ms": 1000.0 * sum(frame_times) / max(1, len(frame_times)),
    }


def format_row(row: dict) -> str:
    def pct(n: int, d: int) -> str:
        return f"{100.0 * n / d:5.1f}%"

    reasons = ",".join(f"{k}:{v}" for k, v in sorted(row["frame_reasons"].items())) or "-"
    return (f'{row["scope"]:8s} {row["strategy"]:8s} k={row["k"]} '
            f'p={row["p_sub"]:.3f} rb={row["run_bias"]:.1f} '
            f'n={row["trials"]:3d} '
            f'fixed {pct(row["fixed_ok"], row["trials"]):>6s} '
            f'frame {pct(row["frame_ok"], row["trials"]):>6s} '
            f'delta {pct(row["frame_ok"] - row["fixed_ok"], row["trials"]):>6s} '
            f'ms {row["frame_ms"]:6.2f} reasons {reasons}')


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--trials", type=int, default=200)
    ap.add_argument("--seed", type=int, default=12345)
    args = ap.parse_args()

    message = b"DNA-FRAME-WOW-01"
    assert len(message) == DATA_BYTES
    clean = frame_encode(message)
    print(f"message={message!r} data={DATA_BYTES}B inner={INNER_BYTES}B "
          f"payload={PAYLOAD_NT}nt segments={NSEG} frame={FRAME_NT}nt clean_len={len(clean)}")

    configs = [
        # scope, strategy, k, p_sub, run_bias
        ("segment", "distinct", 0, 0.001, 0.0),
        ("segment", "distinct", 0, 0.010, 0.0),
        ("segment", "distinct", 0, 0.050, 0.0),
        ("segment", "distinct", 1, 0.010, 0.0),
        ("segment", "distinct", 2, 0.010, 0.0),
        ("segment", "same", 2, 0.010, 0.0),
        ("segment", "distinct", 2, 0.000, 0.0),
        ("segment", "same", 2, 0.000, 0.0),
        ("any", "random", 1, 0.010, 0.0),
        ("any", "random", 2, 0.010, 0.0),
        ("any", "random", 2, 0.000, 0.0),
        ("any", "random", 2, 0.010, 0.5),
    ]
    for scope, strategy, k, p_sub, run_bias in configs:
        row = run_config(clean, message, scope=scope, strategy=strategy, k=k,
                         p_sub=p_sub, trials=args.trials, seed=args.seed,
                         run_bias=run_bias)
        print(format_row(row))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())