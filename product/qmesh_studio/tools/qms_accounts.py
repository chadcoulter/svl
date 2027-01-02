#!/usr/bin/env python3
"""Manage pilot accounts for the QMinSky host services.

Accounts live in a JSON file (default ~/.qms/accounts.json, or
QMS_ACCOUNTS_FILE). Tokens are generated here and only their SHA-256 is stored,
so a leaked accounts file cannot be replayed. The plaintext token is printed
once and the operator hands it to the user (or opens the page once as
/qminsky_os.html?token=<token> to set the cookie).

Passwords are optional and stored as salted scrypt hashes, never plaintext.
When an account has a password hash, the host proxy accepts /login with the
account label as the username and sets an HttpOnly session cookie. Accounts
without a password hash stay token-only.

Usage:
    python3 tools/qms_accounts.py init
    python3 tools/qms_accounts.py add --label alice --requests-per-min 60 \
        --scans-per-hour 2 --anchors-per-hour 5 --proxy-mb-per-day 50
    python3 tools/qms_accounts.py set-password --label alice
    python3 tools/qms_accounts.py list
    python3 tools/qms_accounts.py disable --label alice
    python3 tools/qms_accounts.py enable --label alice
    python3 tools/qms_accounts.py rotate --label alice
    python3 tools/qms_accounts.py rm --label alice
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import json
import os
import secrets
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from qms_password import hash_password, password_policy_error  # noqa: E402

DEFAULT_FILE = os.environ.get("QMS_ACCOUNTS_FILE", os.path.expanduser("~/.qms/accounts.json"))
DEFAULT_QUOTAS = {
    "requests_per_min": 120,
    "proxy_mb_per_day": 100,
    "scans_per_hour": 6,
    "anchors_per_hour": 10,
    "collab_per_min": 900,
}


def token_hash(tok: str) -> str:
    return hashlib.sha256(tok.encode("utf-8")).hexdigest()


def load(path: Path) -> dict:
    if not path.exists():
        return {"version": 1, "accounts": []}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data.get("accounts"), list):
        raise SystemExit(f"{path}: accounts must be a list")
    return data


def save(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".accounts-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass


def find(data: dict, label: str) -> dict:
    for a in data["accounts"]:
        if a.get("label") == label:
            return a
    raise SystemExit(f"no account labelled {label!r}")


def cmd_init(path: Path, args) -> int:
    if path.exists():
        print(f"{path} already exists", file=sys.stderr)
        return 1
    save(path, {"version": 1, "accounts": []})
    print(f"created {path}")
    return 0


def cmd_add(path: Path, args) -> int:
    data = load(path)
    if any(a.get("label") == args.label for a in data["accounts"]):
        print(f"account {args.label!r} already exists", file=sys.stderr)
        return 1
    password = None
    if args.password_stdin:
        password = sys.stdin.readline().rstrip("\n")
    elif args.password is not None:
        password = args.password
    if password is not None:
        err = password_policy_error(password)
        if err:
            print(err, file=sys.stderr)
            return 1
    tok = args.token or secrets.token_urlsafe(32)
    quotas = dict(DEFAULT_QUOTAS)
    for key in DEFAULT_QUOTAS:
        val = getattr(args, key)
        if val is not None:
            if val < 0:
                print(f"--{key.replace('_', '-')} must be >= 0", file=sys.stderr)
                return 1
            quotas[key] = val
    account = {
        "id": "u_" + secrets.token_hex(4),
        "label": args.label,
        "token_sha256": token_hash(tok),
        "enabled": True,
        "quotas": quotas,
        "created": args.created or "",
    }
    if password is not None:
        account["password_hash"] = hash_password(password)
    data["accounts"].append(account)
    save(path, data)
    print(f"added {account['label']} ({account['id']})")
    print(f"token: {tok}")
    print("store this token now; only its SHA-256 is kept on disk")
    print("password: set (scrypt hash only)" if password is not None
          else "password: not set (token-only account; use set-password to add one)")
    print("quotas: " + json.dumps(quotas))
    return 0


def cmd_set_password(path: Path, args) -> int:
    data = load(path)
    a = find(data, args.label)
    if args.password_stdin:
        password = sys.stdin.readline().rstrip("\n")
    elif args.password is not None:
        password = args.password
    else:
        try:
            password = getpass.getpass(f"new password for {args.label}: ")
            again = getpass.getpass("repeat password: ")
        except (EOFError, KeyboardInterrupt):
            print("\ncancelled", file=sys.stderr)
            return 1
        if password != again:
            print("passwords do not match", file=sys.stderr)
            return 1
    err = password_policy_error(password)
    if err:
        print(err, file=sys.stderr)
        return 1
    a["password_hash"] = hash_password(password)
    save(path, data)
    print(f"password updated for {a['label']} (scrypt hash only)")
    return 0


def cmd_list(path: Path, args) -> int:
    data = load(path)
    if not data["accounts"]:
        print("(no accounts)")
        return 0
    print(f"{'label':<16} {'id':<12} {'enabled':<8} {'req/min':>8} {'scan/h':>7} {'anchor/h':>9} {'collab/min':>10} {'MB/day':>7} {'password':<9}")
    for a in data["accounts"]:
        q = {**DEFAULT_QUOTAS, **(a.get("quotas") or {})}
        print(f"{a['label']:<16} {a['id']:<12} {str(a.get('enabled', True)):<8} "
              f"{q['requests_per_min']:>8} {q['scans_per_hour']:>7} {q['anchors_per_hour']:>9} {q['collab_per_min']:>10} {q['proxy_mb_per_day']:>7} "
              f"{'yes' if a.get('password_hash') else 'no':<9}")
    return 0


def cmd_toggle(path: Path, args, enabled: bool) -> int:
    data = load(path)
    a = find(data, args.label)
    a["enabled"] = enabled
    save(path, data)
    print(f"{a['label']}: enabled={enabled}")
    return 0


def cmd_rotate(path: Path, args) -> int:
    data = load(path)
    a = find(data, args.label)
    tok = secrets.token_urlsafe(32)
    a["token_sha256"] = token_hash(tok)
    save(path, data)
    print(f"rotated {a['label']}; previous token is now invalid")
    print(f"token: {tok}")
    return 0


def cmd_rm(path: Path, args) -> int:
    data = load(path)
    a = find(data, args.label)
    data["accounts"] = [x for x in data["accounts"] if x is not a]
    save(path, data)
    print(f"removed {a['label']}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="Manage QMinSky pilot accounts")
    ap.add_argument("--file", default=DEFAULT_FILE, type=Path)
    sub = ap.add_subparsers(dest="cmd", required=True)

    sub.add_parser("init")
    add = sub.add_parser("add")
    add.add_argument("--label", required=True)
    add.add_argument("--token", default="", help="use this token instead of generating one")
    add.add_argument("--password", default=None,
                     help="password for this account (min 8; prefer --password-stdin or set-password)")
    add.add_argument("--password-stdin", action="store_true",
                     help="read the password from stdin (one line)")
    add.add_argument("--requests-per-min", type=int, default=None)
    add.add_argument("--proxy-mb-per-day", type=int, default=None)
    add.add_argument("--scans-per-hour", type=int, default=None)
    add.add_argument("--anchors-per-hour", type=int, default=None)
    add.add_argument("--collab-per-min", type=int, default=None)
    add.add_argument("--created", default="")
    sub.add_parser("list")
    setp = sub.add_parser("set-password")
    setp.add_argument("--label", required=True)
    setp.add_argument("--password", default=None,
                     help="new password (min 8; prefer --password-stdin or interactive prompt)")
    setp.add_argument("--password-stdin", action="store_true",
                     help="read the new password from stdin (one line)")
    for name in ("disable", "enable", "rotate", "rm"):
        p = sub.add_parser(name)
        p.add_argument("--label", required=True)

    args = ap.parse_args()
    if args.cmd == "init":
        return cmd_init(args.file, args)
    if args.cmd == "add":
        return cmd_add(args.file, args)
    if args.cmd == "set-password":
        return cmd_set_password(args.file, args)
    if args.cmd == "list":
        return cmd_list(args.file, args)
    if args.cmd == "disable":
        return cmd_toggle(args.file, args, False)
    if args.cmd == "enable":
        return cmd_toggle(args.file, args, True)
    if args.cmd == "rotate":
        return cmd_rotate(args.file, args)
    if args.cmd == "rm":
        return cmd_rm(args.file, args)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())