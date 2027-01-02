#!/usr/bin/env python3
"""Extract the exact (icon,label) pairs nmap_gui.classify_device can return, in
rule order, and emit an SVL print_cat(id) match with the exact literals (so emoji
are copied byte-for-byte, not retyped)."""
import ast
import sys

sys.path.insert(0, "/tmp/nmap-gui")
import nmap_gui as g

src = open("/tmp/nmap-gui/nmap_gui.py").read()
tree = ast.parse(src)

# collect string pairs from rules list and VENDOR_HINTS list via AST
pairs = []  # (icon, label) in priority order
for node in ast.walk(tree):
    if isinstance(node, ast.Assign):
        for t in node.targets:
            if isinstance(t, ast.Name) and t.id in ("rules", "VENDOR_HINTS"):
                val = node.value
                if isinstance(val, ast.List):
                    for elt in val.elts:
                        # rules: (lambda, icon, label) or (keys_tuple, icon, label)
                        items = elt.elts if isinstance(elt, ast.Tuple) else [elt]
                        strs = [e.value for e in items if isinstance(e, ast.Constant) and isinstance(e.value, str)]
                        if len(strs) >= 2:
                            pairs.append((strs[-2], strs[-1]))

# dedupe preserving order
seen = set()
uniq = []
for p in pairs:
    if p not in seen:
        seen.add(p)
        uniq.append(p)

# add the fallback pairs not covered
fallbacks = [("💻", "Computer"), ("🖥️", "Server / Host"), ("💻", "Device"), ("📶", "Host (ping only)"), ("❓", "Unknown")]
for p in fallbacks:
    if p not in seen:
        seen.add(p)
        uniq.append(p)

print("TOTAL PAIRS:", len(uniq))
for i, (icon, label) in enumerate(uniq):
    print(f"{i}\t{icon!r}\t{label!r}")

# emit SVL print_cat match
print("\n// ---- SVL print_cat(id) ----")
print("func print_cat(id: int) type int {")
print("  match id {")
for i, (icon, label) in enumerate(uniq):
    print(f"    case {i} => {{ print(\"{icon}\"); print(\" \"); print(\"{label}\") }}")
print("    case _ => { print(\"❓\"); print(\" \"); print(\"Unknown\") }")
print("  }")
print("  return 0")
print("}")