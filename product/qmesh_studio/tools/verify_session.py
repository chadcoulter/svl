#!/usr/bin/env python3
"""Verify a QMinSky session proof (.qmp) without any QMinSky code.

The bundle is signed by the host witness key over a statement that binds

    receipts_digest  = SHA-256 of the canonical audit ledger
    artifacts_digest = sha256(canonical(asset manifest))
    audit_count / audit_head / site / created

This script re-derives every digest from the bytes in the file, re-links the
audit chain receipt by receipt, checks the Ed25519 witness signature, and
optionally compares the attested asset set with what a live server serves
and with the host's own append-only witness log.

Usage:
    python3 verify_session.py session.qmp
    python3 verify_session.py session.qmp --site http://127.0.0.1:8771
    python3 verify_session.py session.qmp --anchor-log ~/.qms/attest.jsonl
    python3 verify_session.py session.qmp --pubkey witness_ed25519.pub.pem
    python3 verify_session.py session.qmp --json

Exit code 0 only when every requested check passes.  Nothing here imports
the OS, the server, or the signing code.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

GENESIS = "0" * 64
REQUIRED_STATEMENT_KEYS = {"format", "site", "created", "audit_count", "audit_head",
                           "receipts_digest", "artifacts_digest"}


def canonical(v) -> str:
    """Byte-identical to QMSAudit.canonical(): sorted keys, compact, raw UTF-8."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, (int, float)):
        return json.dumps(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(canonical(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical(v[k])
                              for k in sorted(v)) + "}"
    raise TypeError(f"not canonical-json: {type(v).__name__}")


def sha256_text(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def entry_hash(entry: dict) -> str:
    body = {k: v for k, v in entry.items() if k != "hash"}
    return sha256_text("QMS1\n" + canonical(body))


def short(h, n=16):
    return (h[:n] + "…") if h and len(h) > n else (h or "—")


class Report:
    def __init__(self) -> None:
        self.rows: list[dict] = []

    def add(self, ok: bool, name: str, detail: str = "") -> bool:
        self.rows.append({"ok": bool(ok), "check": name, "detail": detail})
        return ok

    @property
    def ok(self) -> bool:
        return all(r["ok"] for r in self.rows)


def verify_chain(receipts: list, rep: Report) -> None:
    prev = GENESIS
    seen = set()
    if not receipts:
        rep.add(True, "receipt chain", "0 receipts (head = GENESIS)")
        return
    for i, e in enumerate(receipts, 1):
        if not isinstance(e, dict):
            rep.add(False, "receipt chain", f"receipt {i} is not an object")
            return
        if e.get("seq") != i:
            rep.add(False, "receipt chain", f"receipt {i} has seq {e.get('seq')!r} (expected {i})")
            return
        if e.get("prev") != prev:
            rep.add(False, "receipt chain", f"receipt {i} ({e.get('action')}) prev does not link")
            return
        got = entry_hash(e)
        if got != e.get("hash"):
            rep.add(False, "receipt chain",
                    f"receipt {i} ({e.get('action')}) hash-mismatch: stored {short(e.get('hash'))} "
                    f"recomputed {short(got)}")
            return
        if e["hash"] in seen:
            rep.add(False, "receipt chain", f"receipt {i} duplicates an earlier hash")
            return
        seen.add(e["hash"])
        prev = e["hash"]
    rep.add(True, "receipt chain", f"{len(receipts)}/{len(receipts)} linked, head {short(receipts[-1]['hash'])}")


def witness_payload(w: dict) -> str:
    return canonical({"alg": w.get("alg"), "at": w.get("at"), "prev": w.get("prev"),
                      "seq": w.get("seq"), "statement": w.get("statement")})


def have_cryptography() -> bool:
    try:
        import cryptography.hazmat.primitives.asymmetric.ed25519  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        return False


def verify_sig_cryptography(pub_raw: bytes, msg: bytes, sig: bytes) -> None:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    Ed25519PublicKey.from_public_bytes(pub_raw).verify(sig, msg)


def verify_sig_openssl(pub_pem: str, msg: bytes, sig: bytes) -> None:
    with tempfile.TemporaryDirectory() as td:
        key = Path(td) / "pub.pem"
        m = Path(td) / "msg.bin"
        s = Path(td) / "sig.bin"
        key.write_text(pub_pem)
        m.write_bytes(msg)
        s.write_bytes(sig)
        r = subprocess.run(["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", str(key),
                            "-rawin", "-in", str(m), "-sigfile", str(s)],
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise ValueError((r.stdout + r.stderr).strip() or "openssl verify failed")


def load_pubkey(args, bundle: dict) -> tuple[bytes, str, str]:
    """Return (raw32, pem, source)."""
    w = bundle.get("witness") or {}
    if args.pubkey:
        pem = Path(args.pubkey).read_text()
        source = str(args.pubkey)
        raw = None
        try:
            from cryptography.hazmat.primitives import serialization
            from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
            pub = serialization.load_pem_public_key(pem.encode())
            raw = pub.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        except Exception:  # noqa: BLE001
            pass
        if raw is None:
            raw = b""
        return raw, pem, source
    pem = w.get("pubkey_pem") or ""
    raw = base64.b64decode(w.get("pubkey") or "")
    return raw, pem, "bundle"


def verify_witness(bundle: dict, derived: dict, args, rep: Report) -> None:
    w = bundle.get("witness") or {}
    stmt = w.get("statement") or {}
    missing = REQUIRED_STATEMENT_KEYS - set(stmt)
    if missing:
        rep.add(False, "witness statement", f"missing keys {sorted(missing)}")
        return
    rep.add(canonical(stmt) == canonical(derived), "statement binding",
            "witness statement equals the values re-derived from this file")
    raw, pem, source = load_pubkey(args, bundle)
    try:
        sig = base64.b64decode(w.get("sig") or "", validate=True)
    except Exception:  # noqa: BLE001
        rep.add(False, "witness signature", "signature is not valid base64")
        return
    # Sign over the *derived* statement, not the stored one: any edit to the
    # receipts or the asset set then breaks the signature itself.
    payload = canonical({"alg": w.get("alg"), "at": w.get("at"), "prev": w.get("prev"),
                         "seq": w.get("seq"), "statement": derived}).encode()
    try:
        if have_cryptography() and raw:
            verify_sig_cryptography(raw, payload, sig)
        elif pem:
            verify_sig_openssl(pem, payload, sig)
        else:
            rep.add(False, "witness signature", "no usable public key in bundle (use --pubkey)")
            return
    except Exception as exc:  # noqa: BLE001
        why = (str(exc).strip().splitlines() or [type(exc).__name__])[0]
        rep.add(False, "witness signature", f"INVALID: {why}")
        return
    fp = hashlib.sha256(raw).hexdigest()[:16] if raw else "pem"
    rep.add(True, "witness signature",
            f"seq {w.get('seq')}, prev {short(w.get('prev'))}, ed25519 key {fp} (from {source})")


def verify_anchor_log(path: str, bundle: dict, rep: Report) -> None:
    w = bundle.get("witness") or {}
    try:
        lines = [ln for ln in Path(path).read_text(encoding="utf-8").splitlines() if ln.strip()]
    except OSError as exc:
        rep.add(False, "host witness log", f"cannot read {path}: {exc}")
        return
    prev, found = GENESIS, None
    for i, ln in enumerate(lines, 1):
        try:
            rec = json.loads(ln)
        except Exception:  # noqa: BLE001
            rep.add(False, "host witness log", f"line {i} is not JSON")
            return
        if rec.get("seq") != i:
            rep.add(False, "host witness log", f"line {i} has seq {rec.get('seq')!r}")
            return
        if rec.get("prev") != prev:
            rep.add(False, "host witness log", f"line {i} prev does not link (log was rewritten)")
            return
        msg = witness_payload(rec).encode()
        try:
            raw = base64.b64decode(rec.get("pub") or "")
            verify_sig_cryptography(raw, msg, base64.b64decode(rec.get("sig") or ""))
        except Exception as exc:  # noqa: BLE001
            why = (str(exc).strip().splitlines() or [type(exc).__name__])[0]
            rep.add(False, "host witness log", f"line {i} signature invalid: {why}")
            return
        if rec.get("seq") == w.get("seq"):
            found = rec
        prev = hashlib.sha256(ln.encode()).hexdigest()
    if found is None:
        rep.add(False, "host witness log", f"witness seq {w.get('seq')} is not in {path}")
        return
    if canonical(found.get("statement")) != canonical(w.get("statement")) or found.get("sig") != w.get("sig"):
        rep.add(False, "host witness log", f"seq {w.get('seq')} in the log does not match the bundle")
        return
    rep.add(True, "host witness log", f"{len(lines)} signed record(s), bundle is record #{found['seq']}")


def verify_site(url: str, bundle: dict, rep: Report, timeout: float) -> None:
    base = url.rstrip("/")
    try:
        with urllib.request.urlopen(base + "/manifest", timeout=timeout) as r:
            live = json.loads(r.read().decode())
    except Exception as exc:  # noqa: BLE001
        rep.add(False, "live site manifest", f"cannot fetch /manifest from {base}: {exc}")
        return
    files = live.get("files") or []
    entries = (bundle.get("artifacts") or {}).get("entries") or []
    live_map = {f["path"]: f for f in files}
    att_map = {f["path"]: f for f in entries}
    if live_map != att_map:
        added = sorted(set(live_map) - set(att_map))
        removed = sorted(set(att_map) - set(live_map))
        changed = sorted(p for p in set(live_map) & set(att_map) if live_map[p] != att_map[p])
        detail = []
        if added:
            detail.append(f"{len(added)} new ({', '.join(added[:3])})")
        if removed:
            detail.append(f"{len(removed)} gone ({', '.join(removed[:3])})")
        if changed:
            detail.append(f"{len(changed)} changed ({', '.join(changed[:3])})")
        rep.add(False, "live site manifest", "served assets differ from the attested set: " + "; ".join(detail))
        return
    root = sha256_text(canonical(entries))
    rep.add(root == (bundle.get("artifacts") or {}).get("root"), "live site manifest",
            f"{len(files)} files match the attested set (root {short(root)})")


def main() -> int:
    ap = argparse.ArgumentParser(description="Verify a QMinSky session proof (.qmp)")
    ap.add_argument("bundle")
    ap.add_argument("--site", default="", help="verify the attested asset set against a live server")
    ap.add_argument("--anchor-log", default="", help="host witness log (append-only JSONL)")
    ap.add_argument("--pubkey", default="", help="PEM public key to trust instead of the bundle's")
    ap.add_argument("--json", action="store_true", help="machine-readable result")
    ap.add_argument("--timeout", type=float, default=20.0)
    args = ap.parse_args()

    def die(msg: str) -> int:
        if args.json:
            print(json.dumps({"ok": False, "error": msg}, indent=2))
        else:
            print(f"cannot read bundle: {msg}", file=sys.stderr)
        return 2

    try:
        raw = Path(args.bundle).read_bytes()
        bundle = json.loads(raw.decode("utf-8"))
    except Exception as exc:  # noqa: BLE001
        return die(str(exc))
    if bundle.get("format") != "QMS-SESSION-PROOF/1":
        return die(f"unexpected format {bundle.get('format')!r}")

    rep = Report()
    audit = bundle.get("audit") or {}
    receipts = audit.get("receipts") or []
    stmt = (bundle.get("witness") or {}).get("statement") or {}
    entries = (bundle.get("artifacts") or {}).get("entries") or []

    verify_chain(receipts, rep)
    head = receipts[-1]["hash"] if receipts else GENESIS
    rep.add(head == audit.get("head"), "bundle head", f"head matches last receipt {short(head)}")
    rep.add(len(receipts) == audit.get("count") and stmt.get("audit_count") == len(receipts),
            "receipt count", f"{len(receipts)} receipts (audit.count and statement agree)")
    rdig = sha256_text(canonical(receipts))
    rep.add(stmt.get("receipts_digest") == rdig, "receipts digest", f"{short(rdig)} == witness statement")
    adig = sha256_text(canonical(entries))
    rep.add(stmt.get("artifacts_digest") == adig and (bundle.get("artifacts") or {}).get("root") == adig,
            "artifacts digest", f"{short(adig)} == witness statement")
    origin = (bundle.get("site") or {}).get("origin")
    rep.add(stmt.get("site") == origin, "site binding", f"{origin!r} == witness statement")
    # Everything re-derived from the bytes; the signature is checked against
    # this, so a tampered receipt or asset entry fails the signature itself.
    derived = {"format": stmt.get("format"), "site": origin, "created": bundle.get("created"),
               "audit_count": len(receipts), "audit_head": head,
               "receipts_digest": rdig, "artifacts_digest": adig}
    verify_witness(bundle, derived, args, rep)
    if args.anchor_log:
        verify_anchor_log(args.anchor_log, bundle, rep)
    if args.site:
        verify_site(args.site, bundle, rep, args.timeout)

    site = bundle.get("site") or {}
    w = bundle.get("witness") or {}
    if args.json:
        print(json.dumps({"ok": rep.ok, "bundle": str(args.bundle), "rows": rep.rows,
                          "site": site.get("origin"), "receipts": len(receipts),
                          "artifacts": len(entries), "witness_seq": w.get("seq")}, indent=2))
    else:
        print(f"QMS session proof  {Path(args.bundle).name}")
        print(f"  created    {bundle.get('created')}")
        print(f"  site       {site.get('origin')}")
        print(f"  receipts   {len(receipts)} (head {short(audit.get('head'))})")
        print(f"  assets     {len(entries)} (root {short((bundle.get('artifacts') or {}).get('root'))})")
        print(f"  witness    seq {w.get('seq')} · {w.get('alg')} · key {w.get('key_fp')}")
        print()
        for r in rep.rows:
            mark = "ok  " if r["ok"] else "FAIL"
            print(f"[{mark}] {r['check']:<20} {r['detail']}")
        print()
        print("result: PROVEN" if rep.ok else "result: TAMPERED / UNVERIFIED")
    return 0 if rep.ok else 1


if __name__ == "__main__":
    sys.exit(main())
