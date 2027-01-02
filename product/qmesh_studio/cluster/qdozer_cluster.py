#!/usr/bin/env python3
"""qdozer cluster — a multi-process retrosynthesis workhorse for QMinSky OS.

The parent loads the qdozer template library once (~350k templates), then
forks N worker processes.  Fork gives every worker the same template pages
copy-on-write, so N nodes cost roughly one library in RAM instead of N.

  parent  : loads templates, forks workers, serves HTTP (/status /solve /batch)
  workers : each owns a RetrosynthesisAdapter + MCTS and consumes jobs

Endpoints (JSON):
  GET  /status              nodes, queue depth, totals, library state
  GET  /health              liveness only (fast, no qdozer import)
  POST /solve   {smiles, time_budget_s, verify}
  POST /batch   {smiles: [...], budget_s, verify}
  POST /bench   {n, budget}  serial vs parallel on one molecule
  POST /viz     {molecules:[{name,smiles}]} -> RDKit 3D conformers for the viewer
  GET  /demo    demo molecule set

Run:
  ~/.hermes/qdozer-env/bin/python cluster/qdozer_cluster.py --port 8791 --nodes 4
"""
import argparse
import json
import multiprocessing as mp
import os
import resource
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

LIB = None
STATE = {
    "state": "starting",
    "templates": 0,
    "load_s": 0.0,
    "nodes": [],
    "started": time.time(),
    "jobs_done": 0,
    "jobs_failed": 0,
    "queue": 0,
}
NODES = []
TASKS = None
RESULTS = None
PENDING = {}
PENDING_LOCK = threading.Lock()
RING = []  # recent job records


def _rss_mb():
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024)


def load_library():
    global LIB
    from qdozer.chemistry import TemplateLibrary

    t0 = time.time()
    LIB = TemplateLibrary()
    STATE["templates"] = len(LIB.templates)
    STATE["load_s"] = round(time.time() - t0, 1)
    STATE["state"] = "ready"
    STATE["rss_mb"] = _rss_mb()
    return LIB


def worker_main(idx, seed, tasks, results):
    from qdozer.chemistry import RetrosynthesisAdapter
    from qdozer.mcts import RetrosynthesisMCTS

    lib = LIB
    adapter = RetrosynthesisAdapter(lib)
    node = {"idx": idx, "pid": os.getpid(), "jobs": 0, "busy": False, "last_ms": 0,
            "routes": 0, "state": "idle"}
    while True:
        job = tasks.get()
        if job is None:
            break
        node["busy"] = True
        payload = {"node": idx, "pid": node["pid"]}
        t0 = time.time()
        try:
            mcts = RetrosynthesisMCTS(adapter, rng_seed=int(seed + job.get("seed", 0)))
            res = mcts.search(job["smiles"], time_budget_s=job.get("budget", 8.0))
            payload.update({"ok": bool(res.get("ok")), "result": res})
        except Exception as e:  # a bad SMILES must not kill the node
            payload.update({"ok": False, "error": f"{type(e).__name__}: {e}"})
        payload["ms"] = round((time.time() - t0) * 1000)
        payload["job"] = job["id"]
        node["jobs"] += 1
        node["last_ms"] = payload["ms"]
        if payload.get("ok"):
            node["routes"] += (payload["result"].get("routes_found") or 0)
        node["busy"] = False
        results.put(payload)


def dispatcher(results):
    while True:
        payload = results.get()
        with PENDING_LOCK:
            ev = PENDING.get(payload.get("job"))
            node = STATE["nodes"][payload["node"]] if payload["node"] < len(STATE["nodes"]) else None
            if node:
                node.update({"jobs": node["jobs"] + 1, "busy": False,
                             "last_ms": payload["ms"]})
                if payload.get("ok"):
                    node["routes"] += (payload.get("result", {}).get("routes_found") or 0)
            STATE["jobs_done"] += 1
            if not payload.get("ok"):
                STATE["jobs_failed"] += 1
            RING.append({"job": payload.get("job"), "node": payload["node"],
                         "ms": payload["ms"], "ok": payload.get("ok"),
                         "at": round(time.time(), 2)})
            del RING[:-40]
        if ev:
            ev[0] = payload
            ev[1].set()


def submit(job, wait_s=180):
    ev = [{}, threading.Event()]
    with PENDING_LOCK:
        PENDING[job["id"]] = ev
    STATE["queue"] = STATE.get("queue", 0) + 1
    TASKS.put(job)
    ev[1].wait(wait_s)
    with PENDING_LOCK:
        PENDING.pop(job["id"], None)
    STATE["queue"] = max(0, STATE.get("queue", 0) - 1)
    return ev[0] or {"ok": False, "error": "timeout", "ms": int(wait_s * 1000)}


def route_key(res):
    route = (res or {}).get("best_route") or {}
    return tuple(sorted(route.get("precursors") or []))


def mol3d(smiles, seed=0xC0FFEE):
    """Return heavy-atom 3D coordinates for a SMILES, or None.

    RDKit builds the conformer on the hydrogen-added molecule, then the
    coordinates for the heavy atoms are read back from the same conformer.
    The layout is a real embedding, not a 2D drawing; the viewer only
    rotates and scales it.
    """
    from rdkit import Chem
    from rdkit.Chem import AllChem

    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return None
    mh = Chem.AddHs(mol)
    params = AllChem.ETKDGv3()
    params.randomSeed = int(seed) & 0x7FFFFFFF
    if AllChem.EmbedMolecule(mh, params) != 0:
        params.useRandomCoords = True
        if AllChem.EmbedMolecule(mh, params) != 0:
            return None
    try:
        AllChem.MMFFOptimizeMolecule(mh, maxIters=200)
    except Exception:
        pass
    conf = mh.GetConformer()
    atoms = []
    for i in range(mol.GetNumAtoms()):
        atom = mol.GetAtomWithIdx(i)
        p = conf.GetAtomPosition(i)
        atoms.append({"element": atom.GetSymbol(), "x": round(p.x, 4),
                      "y": round(p.y, 4), "z": round(p.z, 4)})
    bonds = []
    for b in mol.GetBonds():
        bonds.append({"a": b.GetBeginAtomIdx(), "b": b.GetEndAtomIdx(),
                      "order": float(b.GetBondTypeAsDouble())})
    return {"atoms": atoms, "bonds": bonds}


def solve(smiles, budget=8.0, verify=False, seed=0):
    t0 = time.time()
    out = submit({"id": f"j{time.time_ns()}", "smiles": smiles, "budget": budget, "seed": seed})
    merged = {"smiles": smiles, "ok": bool(out.get("ok")), "ms": out.get("ms"),
              "node": out.get("node"), "error": out.get("error")}
    if out.get("ok"):
        merged["result"] = out["result"]
    if verify and out.get("ok"):
        # independent re-run on a fresh seed; compare the precursor multiset
        chk = submit({"id": f"v{time.time_ns()}", "smiles": smiles, "budget": budget, "seed": seed + 97})
        same = chk.get("ok") and route_key(chk.get("result")) == route_key(out.get("result"))
        merged["verify"] = {"ok": bool(same), "node": chk.get("node"),
                            "seed": seed + 97, "ms": chk.get("ms")}
    merged["wall_ms"] = round((time.time() - t0) * 1000)
    return merged


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *a):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        p = urlparse(self.path).path
        if p == "/health":
            return self._send(200, {"ok": True, "state": STATE["state"]})
        if p == "/status":
            with PENDING_LOCK:
                nodes = [dict(n) for n in STATE["nodes"]]
            return self._send(200, {**STATE, "nodes": nodes, "rss_mb": _rss_mb(),
                                    "uptime_s": round(time.time() - STATE["started"], 1),
                                    "cores": os.cpu_count()})
        if p == "/demo":
            return self._send(200, {"molecules": [
                {"name": "aspirin", "smiles": "CC(=O)Oc1ccccc1C(=O)O"},
                {"name": "benzamide", "smiles": "NC(=O)c1ccccc1"},
                {"name": "methyl acetate", "smiles": "CC(=O)OC"},
                {"name": "phenol", "smiles": "Oc1ccccc1"},
                {"name": "ethyl benzoate", "smiles": "CCOC(=O)c1ccccc1"},
                {"smiles": "CC(=O)c1ccccc1", "name": "acetophenone"},
                {"name": "salicylic acid", "smiles": "O=C(O)c1ccccc1O"},
                {"name": "benzyl alcohol", "smiles": "OCc1ccccc1"},
            ]})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        p = urlparse(self.path)
        n = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return self._send(400, {"error": "bad json"})
        if STATE["state"] != "ready":
            return self._send(503, {"ok": False, "error": "library is still loading",
                                    "state": STATE["state"], "load_s": STATE.get("load_s")})
        if p.path == "/solve":
            smiles = (body.get("smiles") or "").strip()
            if not smiles:
                return self._send(400, {"ok": False, "error": "smiles required"})
            return self._send(200, solve(smiles, float(body.get("time_budget_s") or 8.0),
                                         bool(body.get("verify")), int(body.get("seed") or 0)))
        if p.path == "/batch":
            items = body.get("smiles") or []
            budget = float(body.get("budget_s") or 8.0)
            verify = bool(body.get("verify"))
            t0 = time.time()
            results = []
            lock = threading.Lock()

            def run_one(it):
                smiles = it.get("smiles") if isinstance(it, dict) else it
                name = (it.get("name") if isinstance(it, dict) else None) or smiles
                r = solve(smiles, budget, verify)
                r["name"] = name
                with lock:
                    results.append(r)

            threads = [threading.Thread(target=run_one, args=(it,)) for it in items]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            return self._send(200, {"ok": all(r.get("ok") for r in results), "n": len(results),
                                    "wall_ms": round((time.time() - t0) * 1000),
                                    "results": results})
        if p.path == "/bench":
            n = int(body.get("n") or 4)
            budget = float(body.get("budget") or 4.0)
            smiles = body.get("smiles") or "CC(=O)Oc1ccccc1C(=O)O"
            t0 = time.time()
            serial = [solve(smiles, budget) for _ in range(n)]
            serial_s = time.time() - t0
            t1 = time.time()
            threads = [threading.Thread(target=solve, args=(smiles, budget)) for _ in range(n)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            par_s = time.time() - t1
            return self._send(200, {
                "n": n, "budget_s": budget,
                "serial_s": round(serial_s, 2), "parallel_s": round(par_s, 2),
                "speedup": round(serial_s / par_s, 2) if par_s else None,
                "nodes": len(NODES), "ok_serial": sum(1 for r in serial if r.get("ok")),
            })
        if p.path == "/viz":
            raw = body.get("smiles")
            items = body.get("molecules")
            if items is None:
                if isinstance(raw, str):
                    items = [{"smiles": raw}] if raw else []
                elif isinstance(raw, list):
                    items = [{"smiles": s} if isinstance(s, str) else s for s in raw]
            if not isinstance(items, list):
                return self._send(400, {"ok": False, "error": "smiles or molecules list required"})
            out = []
            for it in items[:32]:
                if isinstance(it, str):
                    it = {"smiles": it}
                if not isinstance(it, dict):
                    continue
                smi = str(it.get("smiles") or "")
                if not smi:
                    out.append({"name": it.get("name"), "smiles": "", "ok": False,
                                "error": "smiles required", "viz": None})
                    continue
                try:
                    viz = mol3d(smi)
                    err = None
                except Exception as e:
                    viz = None
                    err = f"{type(e).__name__}: {e}"
                out.append({"name": it.get("name") or smi, "smiles": smi,
                            "ok": viz is not None, "error": err,
                            "viz": viz})
            return self._send(200, {"ok": all(m.get("ok") for m in out), "molecules": out})
        self._send(404, {"error": "not found"})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8791)
    ap.add_argument("--nodes", type=int, default=0)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()

    global TASKS, RESULTS
    ctx = mp.get_context("fork")
    TASKS = ctx.Queue()
    RESULTS = ctx.Queue()

    load_library()

    n = args.nodes or max(1, min(4, (os.cpu_count() or 2) - 1))
    for i in range(n):
        p = ctx.Process(target=worker_main, args=(i, 42 + i * 1000, TASKS, RESULTS), daemon=True)
        p.start()
        NODES.append(p)
        STATE["nodes"].append({"idx": i, "pid": p.pid, "jobs": 0, "busy": False,
                               "last_ms": 0, "routes": 0})
    threading.Thread(target=dispatcher, args=(RESULTS,), daemon=True).start()

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    STATE["port"] = args.port
    print(json.dumps({"ready": True, "port": args.port, "nodes": n,
                      "templates": STATE["templates"], "load_s": STATE["load_s"],
                      "rss_mb": _rss_mb()}), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        for _ in NODES:
            TASKS.put(None)


if __name__ == "__main__":
    main()
