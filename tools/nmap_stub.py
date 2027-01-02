#!/usr/bin/env python3
"""Stub nmap: emit realistic nmap text output for requested targets.

No real nmap exists in this environment, so the /scan bridge runs this stub
instead.  It reproduces the nmap text format the SVL core parses (scan report
blocks with HOST/MAC/Device type/Running/PORT lines) so the whole
stub-nmap -> SVL-core(wasm) -> devices-JSON pipeline is exercised end to end.

Usage:
  python3 tools/nmap_stub.py 192.168.1.1,192.168.1.50 [--ports 22,80,443]
"""
import argparse
import hashlib
import sys

# A few hosts with known, realistic profiles (mirrors tools/nmap_cases).
CANNED = {
    "192.168.1.1": """Nmap scan report for 192.168.1.1
Host is up (0.0012s latency).
MAC Address: 00:11:22:33:44:55 (Router Vendor)
Device type: router
Running: Linux 5.x
Not shown: 998 closed tcp ports (reset)
PORT   STATE SERVICE     VERSION
22/tcp open  ssh         OpenSSH 8.0
80/tcp open  http        nginx
443/tcp open  https      nginx
""",
    "192.168.1.50": """Nmap scan report for myrouter.lan (192.168.1.50)
Host is up (0.0008s latency).
MAC Address: AA:BB:CC:DD:EE:FF (Apple)
Device type: printer
Not shown: 998 closed tcp ports (reset)
PORT   STATE SERVICE     VERSION
9100/tcp open  dell-printer
631/tcp open  ipp
""",
    "192.168.1.77": """Nmap scan report for 192.168.1.77
Host is up (0.0003s latency).
Not shown: 999 closed tcp ports (reset)
PORT   STATE SERVICE     VERSION
22/tcp open  ssh         OpenSSH 9.0
""",
}


def _generic_host(ip, ports):
    mac = ":".join(f"{int(hashlib.md5(ip.encode()).hexdigest()[i:i+2], 16):02x}" for i in (0, 2, 4, 6, 8, 10))
    vendor = "Unknown Vendor" if ip.endswith(".1") else "Generic Corp"
    dtype = "router" if ip.endswith(".1") else "computer"
    osname = "Linux 5.x" if ip.endswith(".1") else ""
    lines = [f"Nmap scan report for {ip}",
             "Host is up (0.0005s latency).",
             f"MAC Address: {mac.upper()} ({vendor})",
             f"Device type: {dtype}"]
    if osname:
        lines.append(f"Running: {osname}")
    lines.append("Not shown: 998 closed tcp ports (reset)")
    lines.append("PORT   STATE SERVICE     VERSION")
    svc = {22: ("ssh", "OpenSSH 8.0"), 80: ("http", "nginx"), 443: ("https", "nginx")}
    for p in ports:
        s, v = svc.get(p, ("unknown", ""))
        lines.append(f"{p}/tcp open  {s}" + (f" {v}" if v else ""))
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("targets", help="comma-separated targets")
    ap.add_argument("--ports", default="22,80,443")
    args = ap.parse_args()
    ports = [int(x) for x in args.ports.split(",") if x.strip()]
    out = []
    for t in args.targets.split(","):
        t = t.strip()
        if not t:
            continue
        out.append(CANNED.get(t, _generic_host(t, ports)))
    sys.stdout.write("\n".join(out))


if __name__ == "__main__":
    main()