#!/usr/bin/env python3
"""Build the QMinSky OS investor report: Markdown -> styled HTML -> PDF."""
import re
import subprocess
import sys
from pathlib import Path

import markdown

REPORTS = Path(__file__).resolve().parent
MD = REPORTS / "qminsky_os_investor_report.md"
HTML = REPORTS / "qminsky_os_investor_report.html"
PDF = REPORTS / "qminsky_os_investor_report.pdf"
SHELL_SRC = REPORTS / "ai_scientist_investor_report.html"

src = SHELL_SRC.read_text()
style = re.search(r"<style>.*?</style>", src, re.S).group(0)
style = style.replace('content: "AI Scientist — Investor Technical Report — "',
                      'content: "QMinSky OS — Investor Technical Report — "')

body_md = MD.read_text()

memo = re.match(r'^<div class="memo">\n(.*?)\n</div>\n\n<div class="page-break">', body_md, re.S)
if memo:
    memo_html = markdown.markdown(memo.group(1), extensions=["tables", "sane_lists"], output_format="html")
    rest_md = body_md[memo.end():]
    html_body = '<div class="memo">\n' + memo_html + '\n</div>\n<div class="page-break"></div>\n' + \
        markdown.markdown(rest_md, extensions=["tables", "fenced_code", "sane_lists"], output_format="html")
else:
    html_body = markdown.markdown(
        body_md,
        extensions=["tables", "fenced_code", "sane_lists"],
        output_format="html",
    )

COVER = """
<div class="cover">
  <div>
    <div class="cover-kicker">Investor Technical Report</div>
    <h1>QMinSky OS 1.0</h1>
    <div class="cover-sub">A browser desktop of 28 apps with identity, workgroups, session proofs, a sandbox, and failure paths a buyer can run</div>
    <div class="cover-meta">14 December 2026 &nbsp;·&nbsp; Investor technical report &nbsp;·&nbsp; working tree, not a tagged release</div>
    <div class="cover-thesis">
      <div class="cover-thesis-label">Thesis</div>
      <p>QMinSky OS is a verification-first computing environment that runs in a browser tab. Its operating-system layer accounts for 9,092 bytes of emulated memory; its 28 apps are real processes sharing one filesystem, one scheduler, one audit chain and one identity model, with a workgroup service, signed session proofs and a capability sandbox alongside the vault. The near-term product is self-healing encrypted storage &mdash; decode-free repair certificates, four-node reconstruction over durable IndexedDB shards, and key rotation proven by a negative test. The quantum workbench is the showcase. The honest limits are stated in the document: the quantum layer is simulation, the relay is a single host process, and there is no paid customer yet.</p>
    </div>
  </div>
  <div class="cover-foot">
    <div><strong>28</strong> desktop apps &nbsp;·&nbsp; 38 registered definitions</div>
    <div><strong>9,092 B</strong> minimal OS layer in a 10 KiB envelope</div>
    <div><strong>28</strong> e2e scenarios &nbsp;·&nbsp; 158 host checks</div>
    <div><strong>243 ms</strong> warm boot &nbsp;·&nbsp; 16 MiB simulated machine</div>
  </div>
</div>
<div class="page-break"></div>
"""

CONTENTS = [
    ("00", "Investor memo at a glance"),
    ("01", "Executive summary"),
    ("02", "The product on one page"),
    ("03", "How the OS works"),
    ("04", "The feature catalogue"),
    ("05", "Measured evidence"),
    ("06", "Real, simulated, not proven"),
    ("07", "Comparable systems"),
    ("08", "Market and business model"),
    ("09", "Roadmap and milestones"),
    ("10", "Investment case and diligence"),
    ("11", "What we will measure next"),
    ("A", "Reproduce the demo"),
    ("B", "Snapshot manifest"),
    ("C", "File inventory"),
    ("D", "Glossary"),
    ("E", "Measurement method"),
    ("F", "Sources and market data"),
]

grid = "\n".join(
    f'      <div><span>{num}</span> {title}</div>' for num, title in CONTENTS
)

CONTENTS_HTML = f"""
<div class="contents">
  <div class="contents-title">Contents</div>
  <div class="contents-grid">
{grid}
  </div>
  <div class="contents-read">
    <strong>How to read this report.</strong> Page 3 is the one-page investor memo. Section 1 is the summary; section 3 explains how the platform works; section 4 is the feature catalogue, where every app is described by what it does, how it works, and the problem it solves; section 5 is the measurement evidence; section 6 separates real code from simulation and lists what is not proven; section 7 compares footprints; sections 8&ndash;10 cover the market, roadmap and investment case.
  </div>
  <div class="contents-note">Measurements are labelled <em>live</em> (run for this report), <em>recorded</em> (earlier run, reproducible via the gate) or <em>simulated</em> (a model, not hardware).</div>
</div>
<div class="page-break"></div>
"""

html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>QMinSky OS 1.0 — Investor Technical Report</title>
{style}
</head>
<body>
{COVER}
{CONTENTS_HTML}
{html_body}
</body>
</html>
"""

HTML.write_text(html)
print(f"wrote {HTML} ({len(html)} chars)")

weasy = Path(sys.executable).with_name("weasyprint")
if not weasy.exists():
    weasy = Path("/home/sudosudo/.hermes/installs/d4e51c5333c1ac0c/environments/66277f39653242478055de8cf53fd36e/venv/bin/weasyprint")
subprocess.run([str(weasy), str(HTML), str(PDF)], check=True)
print(f"wrote {PDF} ({PDF.stat().st_size} bytes)")
