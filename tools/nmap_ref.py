#!/usr/bin/env python3
"""Python reference for the nmap-gui device engine.

Reproduces nmap_gui's parse_block / classify_device / ip_sort_key and prints a
canonical line format that the SVL core must match exactly (used by the
differential harness).  This is the oracle, not the deliverable.
"""
import sys

sys.path.insert(0, "/tmp/nmap-gui")
import nmap_gui as g


def blocks(text):
    lines = text.splitlines()
    out, cur = [], None
    for ln in lines:
        if ln.startswith("Nmap scan report for"):
            if cur is not None:
                out.append(cur)
            cur = [ln]
        elif cur is not None:
            cur.append(ln)
    if cur is not None:
        out.append(cur)
    return out


def render(dev):
    icon, label = g.classify_device(dev)
    print("DEVICE ip=%s host=%s mac=%s vendor=%s type=%s os=%s status=%s ports=%d icon=%s label=%s" % (
        dev.ip, dev.hostname, dev.mac, dev.vendor, dev.device_type, dev.os_guess,
        dev.status, len(dev.ports), icon, label))
    for p in dev.ports:
        print("P %d/%s %s %s %s" % (p.number, p.proto, p.state, p.service, p.version))


def main():
    text = sys.stdin.read()
    # GUI keeps a dict ip -> Device (last block wins) and displays sorted by ip.
    by_ip = {}
    for b in blocks(text):
        d = g.parse_block(b)
        if d is not None:
            by_ip[d.ip] = d
    devs = sorted(by_ip.values(), key=lambda d: g.ip_sort_key(d.ip))
    for d in devs:
        render(d)
    print("SUMMARY n=%d" % len(devs))


if __name__ == "__main__":
    main()