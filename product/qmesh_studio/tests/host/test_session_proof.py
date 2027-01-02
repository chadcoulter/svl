#!/usr/bin/env python3
"""Regression test for tools/verify_session.py (QMinSky session proofs).

Builds a signed bundle from synthetic receipts with a throwaway Ed25519 key,
then asserts the verifier accepts it and rejects every tamper class we care
about, naming where the break is.  No server, no browser, no OS code.

Run:
    python3 tests/host/test_session_proof.py
"""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PRODUCT = HERE.parent.parent
VERIFIER = PRODUCT / "tools" / "verify_session.py"
GENESIS = "0" * 64

try:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
except ImportError:  # pragma: no cover
    print("SKIP: cryptography not installed")
    sys.exit(0)


def canonical(v) -> str:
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
    raise TypeError(type(v))


def sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def make_receipts(actions=("cmd.echo", "audit.bind", "hash.sha256")) -> list[dict]:
    out, prev = [], GENESIS
    for i, action in enumerate(actions, 1):
        body = {"v": 1, "seq": i, "ts": "2026-12-13T00:00:0%d.000Z" % i, "action": action,
                "actor": "terminal", "process": action.split(".")[0],
                "inputs": [], "outputs": [], "meta": {"n": i}, "prev": prev}
        body["hash"] = sha("QMS1\n" + canonical(body))
        prev = body["hash"]
        out.append(body)
    return out


def build(tmp: Path):
    key = Ed25519PrivateKey.generate()
    raw = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    pem = key.public_key().public_bytes(serialization.Encoding.PEM,
                                        serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    receipts = make_receipts()
    entries = [{"path": "/qminsky_os.js", "bytes": 10, "sha256": sha("a")},
               {"path": "/audit_core.js", "bytes": 20, "sha256": sha("b")}]
    created = "2026-12-13T00:00:00.000Z"
    site = "http://127.0.0.1:9999"
    stmt = {"format": "QMS-ATTEST/1", "site": site, "created": created,
            "audit_count": len(receipts), "audit_head": receipts[-1]["hash"],
            "receipts_digest": sha(canonical(receipts)),
            "artifacts_digest": sha(canonical(entries))}
    payload = {"alg": "ed25519", "at": created, "prev": GENESIS, "seq": 1, "statement": stmt}
    sig = base64.b64encode(key.sign(canonical(payload).encode())).decode()
    pub = base64.b64encode(raw).decode()
    bundle = {
        "format": "QMS-SESSION-PROOF/1", "created": created,
        "site": {"origin": site, "href": site + "/qminsky_os.html", "user_agent": "test"},
        "audit": {"key": "qminsky_audit_receipts_v1", "genesis": GENESIS,
                  "count": len(receipts), "head": receipts[-1]["hash"], "receipts": receipts},
        "artifacts": {"format": "QMS-MANIFEST/1", "source": "/manifest", "count": len(entries),
                      "root": sha(canonical(entries)), "entries": entries, "client_checked": []},
        "witness": {"alg": "ed25519", "at": created, "prev": GENESIS, "seq": 1,
                    "statement": stmt, "pubkey": pub,
                    "pubkey_pem": pem, "key_fp": hashlib.sha256(raw).hexdigest()[:16],
                    "sig": sig},
    }
    other = Ed25519PrivateKey.generate()
    other_pem = other.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return bundle, other_pem


def args_flat(extra):
    return list(extra)


def run(bundle: dict, tmp: Path, *extra, name="bundle.qmp"):
    p = tmp / name
    p.write_text(json.dumps(bundle, indent=1))
    r = subprocess.run([sys.executable, str(VERIFIER), str(p), *args_flat(extra)],
                       capture_output=True, text=True)
    return r.returncode, r.stdout + r.stderr


def main() -> int:
    failures = []

    def check(name, cond, detail=""):
        print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
        if not cond:
            failures.append(name)

    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td)
        bundle, other_pem = build(tmp)

        code, out = run(bundle, tmp)
        check("valid bundle verifies", code == 0 and "result: PROVEN" in out, out[-300:])
        code, out = run(bundle, tmp, "--json")
        check("--json reports ok", code == 0 and '"ok": true' in out, out[-300:])

        # tamper 1: edit a receipt action -> chain names receipt 2
        x = copy.deepcopy(bundle)
        x["audit"]["receipts"][1]["action"] = "evil.edit"
        code, out = run(x, tmp, name="t1.qmp")
        check("edited receipt rejected at receipt 2",
              code == 1 and "receipt 2" in out and "hash-mismatch" in out, out[-400:])

        # tamper 2: drop the last receipt
        x = copy.deepcopy(bundle)
        x["audit"]["receipts"] = x["audit"]["receipts"][:-1]
        x["audit"]["count"] -= 1
        code, out = run(x, tmp, name="t2.qmp")
        check("truncated tail rejected", code == 1 and "bundle head" in out and "FAIL" in out, out[-400:])

        # tamper 3: replay a receipt
        x = copy.deepcopy(bundle)
        x["audit"]["receipts"][2] = copy.deepcopy(x["audit"]["receipts"][1])
        code, out = run(x, tmp, name="t3.qmp")
        check("replayed receipt rejected", code == 1 and "seq" in out, out[-400:])

        # tamper 4: swap an asset hash
        x = copy.deepcopy(bundle)
        x["artifacts"]["entries"][0]["sha256"] = "f" * 64
        code, out = run(x, tmp, name="t4.qmp")
        check("edited asset rejected", code == 1 and "artifacts digest" in out and "InvalidSignature" in out, out[-400:])

        # tamper 5: claim another site
        x = copy.deepcopy(bundle)
        x["site"]["origin"] = "http://evil.example"
        code, out = run(x, tmp, name="t5.qmp")
        check("site swap rejected", code == 1 and "site binding" in out, out[-400:])

        # tamper 6: flip signature bits
        x = copy.deepcopy(bundle)
        sig = bytearray(base64.b64decode(x["witness"]["sig"]))
        sig[0] ^= 0x01
        x["witness"]["sig"] = base64.b64encode(bytes(sig)).decode()
        code, out = run(x, tmp, name="t6.qmp")
        check("bad signature rejected", code == 1 and "witness signature" in out, out[-400:])

        # tamper 7: verify against the wrong public key
        pub = tmp / "other.pem"
        pub.write_text(other_pem)
        code, out = run(bundle, tmp, "--pubkey", str(pub), name="t7.qmp")
        check("wrong trust anchor rejected", code == 1 and "witness signature" in out, out[-400:])

    print()
    print(f"{len(failures)} failure(s)" if failures else "all session-proof checks pass")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
