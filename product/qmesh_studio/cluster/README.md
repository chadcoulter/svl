# qdozer cluster — multi-process retrosynthesis workhorse

The OS window (`site/retro_app.js`, "Retro Cluster") is only a control plane.
The compute lives here: the parent loads the qdozer template library once
(350,373 templates, ~40 s, ~1 GB RSS), then forks N worker processes so the
template pages are shared copy-on-write instead of duplicated per node.

## Run

```bash
cd product/qmesh_studio
make qdozer          # ~/.hermes/qdozer-env/bin/python cluster/qdozer_cluster.py --port 8791 --nodes 4
make serve           # proxy on :8000 forwards /qdz/* to :8791
```

The app uses `/qdz/*` (same origin, through the proxy) and falls back to
`http://127.0.0.1:8791` directly if the proxy route is missing. Without the
service the window says "cluster offline" and keeps polling; nothing is
faked in the browser.

The service needs a Python with `qdozer-retrosynthesis` + `rdkit` installed:

```bash
python3 -m venv ~/.hermes/qdozer-env
~/.hermes/qdozer-env/bin/pip install \
  ~/.hermes/qdozer-2.1.0-dist/qdozer-2.1.0-dist/qdozer_retrosynthesis-2.1.0-py3-none-any.whl rdkit
```

## Endpoints

| Method | Path      | Body / notes |
|--------|-----------|--------------|
| GET    | `/health` | liveness, no qdozer import |
| GET    | `/status` | state, templates, load_s, nodes (pid/jobs/routes/last_ms), queue, rss_mb, cores |
| POST   | `/solve`  | `{smiles, time_budget_s, verify}` — one search; `verify` re-runs on another node with seed+97 and compares the precursor multiset |
| POST   | `/batch`  | `{smiles: [{name, smiles}], budget_s, verify}` — one job per molecule, fanned across the pool |
| POST   | `/bench`  | `{n, budget, smiles}` — n searches serial on one worker vs n across the pool |
| GET    | `/demo`   | demo molecule set |

## Measured on this box (4 nodes, 8 cores, 8 GB RAM)

- library load 39.1 s, RSS 993 MB (fork pool shares the pages)
- aspirin `CC(=O)Oc1ccccc1C(=O)O`: 2 steps, `transesterification_reverse →
  building_block`, precursors `[H]OC(C)=O` + `O=C(O)c1ccccc1O`, value 0.942,
  ~0.4 s, verify PASS on a second node
- batch of 6 molecules: 6/6 solved, 1607 ms wall across the pool
- bench (same molecule, 4 jobs): serial 1.37 s, parallel 0.57 s → **2.4×**.
  Not 4×: each MCTS run finishes its 200 rollouts in ~0.3 s, so dispatch and
  Python overhead dominate. Report this number honestly; a bigger budget makes
  the speedup approach the node count.

Every solve/batch/bench drops a receipt into the OS audit ledger
(`qdozer.solve`, `qdozer.batch`, `qdozer.bench`), so a route found here can be
audited later.

## Limits

- The MCTS is per-molecule; the pool parallelises molecules (and the optional
  verification re-run), not a single search tree. Splitting one target across
  nodes is not implemented.
- 350k templates cost ~1 GB and ~40 s at startup; the service is long-lived on
  purpose. Restarting it repeats the load.
- RDKit is required for real reactions; without it the library loads but the
  chemistry adapter degrades.
