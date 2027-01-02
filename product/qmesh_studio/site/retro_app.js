/* QMinSky Retro Cluster — production control plane for the qdozer fork pool.
 *
 * The heavy lifting stays on the host (cluster/qdozer_cluster.py): one process
 * loads the 350k-template library, forks N workers, and serves /status /solve
 * /bench. This window is the UI: worker telemetry with sparklines, a single
 * solve with an independent verify re-run, a concurrent portfolio with live
 * per-molecule rows, a serial-vs-parallel bench, recent runs, copy/export.
 *
 * Nothing here computes retrosynthesis in the browser; if the cluster is down
 * the app says so and keeps polling instead of inventing routes.
 */
(function (root) {
  if (root.makeRetroApp) return;

  var POLL_MS = 2000;
  var HISTORY_KEY = 'qminsky:retro:history';
  var MAX_HISTORY = 8;
  var MAX_LOG = 200;
  var STALE_LOG_MS = 30000;

  /* ------------------------------------------------------------------ */
  /* small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtDuration(s) {
    s = Math.max(0, Math.round(s));
    if (s < 60) return s + 's';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + (s % 60) + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }

  function fmtAgo(ms) {
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return s + 's ago';
    return Math.floor(s / 60) + 'm ago';
  }

  function fmtMs(ms) {
    if (ms == null) return '—';
    if (ms < 1000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }

  function friendly(err) {
    if (!err) return 'unknown error';
    if (err.name === 'AbortError') return 'request timed out';
    if (err.name === 'TypeError') return 'network unreachable — is the cluster running?';
    return String(err.message || err);
  }

  // Client-side syntax lint only: the cluster's chemistry engine is the real
  // validator. This catches typos before spending a worker slot.
  function lintSmiles(s) {
    if (!s) return { ok: false, msg: 'SMILES is empty' };
    if (s.length > 512) return { ok: false, msg: 'SMILES too long (> 512 characters)' };
    if (!/^[A-Za-z0-9@+\-\[\]\(\)=#\\/:.%]+$/.test(s)) {
      return { ok: false, msg: 'contains characters that cannot appear in a SMILES string' };
    }
    var depthParen = 0, depthBracket = 0, ring = {};
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c === '(') depthParen++;
      else if (c === ')') depthParen--;
      else if (c === '[') depthBracket++;
      else if (c === ']') depthBracket--;
      else if (/[0-9]/.test(c)) ring[c] = (ring[c] || 0) + 1;
      if (depthParen < 0 || depthBracket < 0) return { ok: false, msg: 'unbalanced parentheses or brackets' };
    }
    if (depthParen !== 0 || depthBracket !== 0) return { ok: false, msg: 'unbalanced parentheses or brackets' };
    var odd = Object.keys(ring).filter(function (k) { return ring[k] % 2 !== 0; });
    if (odd.length) return { ok: false, msg: 'unclosed ring closure: ' + odd.map(function (k) { return '#' + k; }).join(', ') };
    return { ok: true };
  }

  function sparkSVG(values) {
    var w = 88, h = 20;
    if (!values || values.length < 2) {
      return '<svg class="retro-spark" viewBox="0 0 88 20" preserveAspectRatio="none" aria-hidden="true">' +
        '<line x1="0" y1="10" x2="88" y2="10" stroke="rgba(255,255,255,0.10)" stroke-width="1" stroke-dasharray="2 2"/></svg>';
    }
    var max = 1;
    for (var i = 0; i < values.length; i++) if (values[i] > max) max = values[i];
    var pts = [];
    for (var j = 0; j < values.length; j++) {
      pts.push(((j / (values.length - 1)) * w).toFixed(1) + ',' + (h - 2 - (values[j] / max) * (h - 4)).toFixed(1));
    }
    return '<svg class="retro-spark" viewBox="0 0 88 20" preserveAspectRatio="none" aria-hidden="true">' +
      '<line x1="0" y1="10" x2="88" y2="10" stroke="rgba(255,255,255,0.10)" stroke-width="1" stroke-dasharray="2 2"/>' +
      '<polyline points="' + pts.join(' ') + '" vector-effect="non-scaling-stroke"/></svg>';
  }

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function molColor(el) {
    var c = {
      C: ['#e6edf3', '#9aa9b5', '#4b5b68'],
      N: ['#c4e2ff', '#6f9fd8', '#2b4f78'],
      O: ['#ffd0cc', '#e08a84', '#7d2f2b'],
      S: ['#fff0b8', '#e0bf62', '#7d641f'],
      P: ['#ffd7b0', '#e0a062', '#7d4a1f'],
      F: ['#d8ffcf', '#8ad894', '#2f6b35'],
      Cl: ['#d8ffcf', '#8ad894', '#2f6b35'],
      Br: ['#e6ccff', '#b07ae0', '#4b2a6b'],
      I: ['#e6ccff', '#b07ae0', '#4b2a6b']
    };
    return c[String(el || 'C')] || c.C;
  }

  function molRadius(el) {
    var r = { H: 0.24, C: 0.34, N: 0.32, O: 0.33, S: 0.40, P: 0.37, F: 0.34, Cl: 0.35, Br: 0.37, I: 0.38 };
    return r[String(el || 'C')] || 0.33;
  }

  function molGeometry(viz) {
    var atoms = (viz && viz.atoms) || [];
    var min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (var i = 0; i < atoms.length; i++) {
      var p = atoms[i];
      if (!p || !isFinite(p.x)) continue;
      if (p.x < min[0]) min[0] = p.x;
      if (p.y < min[1]) min[1] = p.y;
      if (p.z < min[2]) min[2] = p.z;
      if (p.x > max[0]) max[0] = p.x;
      if (p.y > max[1]) max[1] = p.y;
      if (p.z > max[2]) max[2] = p.z;
    }
    if (!isFinite(min[0])) return { cx: 0, cy: 0, cz: 0, radius: 1, maxDim: 2 };
    return {
      cx: (min[0] + max[0]) / 2, cy: (min[1] + max[1]) / 2, cz: (min[2] + max[2]) / 2,
      radius: Math.max(1, Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2),
      maxDim: Math.max(1, max[0] - min[0], max[1] - min[1], max[2] - min[2])
    };
  }

  // A small self-contained 3D viewer: RDKit supplies x/y/z in Å and bond
  // orders; this draws perspective projection, double/triple bonds, and
  // element-colored spheres. No external 3D library, no network.
  function createMolViewer(canvas, viz, opts) {
    opts = opts || {};
    var host = canvas.parentElement;
    var ctx = canvas.getContext('2d');
    var geom = molGeometry(viz);
    var state = {
      rotY: opts.rotY != null ? opts.rotY : 0.6,
      rotX: opts.rotX != null ? opts.rotX : 0.35,
      zoom: opts.zoom != null ? opts.zoom : 1,
      auto: opts.auto !== false,
      drag: false, lastX: 0, lastY: 0, pinch: 0,
      pointers: new Map(), w: 0, h: 0, dpr: 1, raf: 0, running: true, hits: []
    };
    if (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) state.auto = false;

    function resize() {
      var rect = host.getBoundingClientRect();
      var w = Math.max(1, rect.width), h = Math.max(1, rect.height);
      var dpr = Math.min(2, root.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      state.w = w; state.h = h; state.dpr = dpr;
      draw();
    }

    function project(p) {
      var cy = Math.cos(state.rotY), sy = Math.sin(state.rotY);
      var cx = Math.cos(state.rotX), sx = Math.sin(state.rotX);
      var x1 = (p.x - geom.cx) * cy + (p.z - geom.cz) * sy;
      var z1 = -(p.x - geom.cx) * sy + (p.z - geom.cz) * cy;
      var y1 = p.y - geom.cy;
      var y2 = y1 * cx - z1 * sx;
      var z2 = y1 * sx + z1 * cx;
      var unit = Math.min(state.w, state.h) * 0.36 / geom.maxDim;
      var persp = 900 / (900 + z2 * unit * 2);
      return {
        x: state.w / 2 + x1 * unit * persp * state.zoom,
        y: state.h / 2 - y2 * unit * persp * state.zoom,
        z: z2
      };
    }

    function draw() {
      if (!state.running || state.w <= 0 || state.h <= 0) return;
      ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
      ctx.clearRect(0, 0, state.w, state.h);
      var unit = Math.min(state.w, state.h) * 0.36 / geom.maxDim;
      var atoms = (viz.atoms || []).map(function (a) { return { a: a, p: project(a) }; });
      var bonds = (viz.bonds || []).map(function (b) {
        return { b: b, a: atoms[b.a], b2: atoms[b.b], m: (atoms[b.a] ? atoms[b.a].p.z : 0) + (atoms[b.b] ? atoms[b.b].p.z : 0) };
      });
      bonds.sort(function (x, y) { return y.m - x.m; });

      for (var i = 0; i < bonds.length; i++) {
        var bd = bonds[i];
        if (!bd.a || !bd.b2) continue;
        var x1 = bd.a.p.x, y1 = bd.a.p.y, x2 = bd.b2.p.x, y2 = bd.b2.p.y;
        var dx = x2 - x1, dy = y2 - y1;
        var len = Math.sqrt(dx * dx + dy * dy);
        if (len < 0.5) continue;
        var order = bd.b.order || 1;
        ctx.strokeStyle = 'rgba(160, 195, 215, 0.55)';
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(1, unit * 0.10 * (order >= 3 ? 1.4 : 1));
        var off = (order >= 3 ? 2.4 : order >= 2 ? 1.4 : 0) * Math.max(0.6, Math.min(1.6, unit / 12));
        var ox = -dy / len, oy = dx / len;
        var offs = order >= 3 ? [-off, 0, off] : (order >= 2 ? [-off / 2, off / 2] : [0]);
        for (var k = 0; k < offs.length; k++) {
          ctx.beginPath();
          ctx.moveTo(x1 + ox * offs[k], y1 + oy * offs[k]);
          ctx.lineTo(x2 + ox * offs[k], y2 + oy * offs[k]);
          ctx.stroke();
        }
      }

      atoms.sort(function (x, y) { return x.p.z - y.p.z; });
      for (var j = 0; j < atoms.length; j++) {
        var at = atoms[j];
        var r = Math.max(2.2, molRadius(at.a.element) * unit * 1.05);
        var col = molColor(at.a.element);
        var g = ctx.createRadialGradient(at.p.x - r * 0.35, at.p.y - r * 0.4, r * 0.08, at.p.x, at.p.y, r);
        g.addColorStop(0, col[0]);
        g.addColorStop(0.72, col[1]);
        g.addColorStop(1, col[2]);
        ctx.beginPath();
        ctx.arc(at.p.x, at.p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();
        ctx.lineWidth = Math.max(0.6, unit * 0.02);
        ctx.strokeStyle = 'rgba(2, 8, 12, 0.55)';
        ctx.stroke();
        ctx.font = Math.max(8, Math.min(12, r * 0.62)) + 'px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(226, 238, 248, 0.88)';
        ctx.fillText(String(at.a.element || ''), at.p.x, at.p.y + r + 2);
      }

      state.hits = atoms.map(function (at) {
        return {
          x: at.p.x, y: at.p.y,
          r: Math.max(8, molRadius(at.a.element) * unit * 1.05 + 4),
          element: at.a.element, idx: at.a.idx
        };
      });
    }

    function loop() {
      if (!state.running) return;
      if (state.auto && !state.drag) { state.rotY += 0.004; draw(); }
      state.raf = root.requestAnimationFrame(loop);
    }

    function onDown(e) {
      if (!state.running) return;
      canvas.setPointerCapture(e.pointerId);
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (state.pointers.size === 1) {
        state.drag = true;
        state.lastX = e.clientX; state.lastY = e.clientY;
      } else if (state.pointers.size === 2) {
        var arr = Array.from(state.pointers.values());
        state.pinch = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
        state.drag = false;
      }
      draw();
    }

    function onMove(e) {
      if (!state.pointers.has(e.pointerId)) return;
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (state.pointers.size === 2) {
        var arr = Array.from(state.pointers.values());
        var d = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
        if (state.pinch > 0) state.zoom = clamp(state.zoom * (state.pinch / Math.max(1, d)), 0.35, 3.5);
        state.pinch = d;
        draw();
        return;
      }
      if (state.drag) {
        var dx = e.clientX - state.lastX, dy = e.clientY - state.lastY;
        state.lastX = e.clientX; state.lastY = e.clientY;
        state.rotY += dx * 0.01;
        state.rotX = clamp(state.rotX + dy * 0.01, -1.35, 1.35);
        draw();
      }
    }

    function onUp(e) {
      state.pointers.delete(e.pointerId);
      if (state.pointers.size === 0) { state.drag = false; state.pinch = 0; }
      else if (state.pointers.size === 1) {
        var rem = Array.from(state.pointers.values())[0];
        state.lastX = rem.x; state.lastY = rem.y;
        state.drag = true;
      }
      draw();
    }

    function onWheel(e) {
      e.preventDefault();
      state.zoom = clamp(state.zoom * Math.exp(-e.deltaY * 0.0015), 0.35, 3.5);
      draw();
    }

    function setAuto(auto) { state.auto = !!auto; draw(); }
    function reset() { state.rotY = 0.6; state.rotX = 0.35; state.zoom = 1; draw(); }

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    var ro = root.ResizeObserver ? new root.ResizeObserver(resize) : null;
    if (ro) ro.observe(host);
    root.addEventListener('resize', resize);
    resize();
    state.raf = root.requestAnimationFrame(loop);

    return {
      destroy: function () {
        state.running = false;
        root.cancelAnimationFrame(state.raf);
        if (ro) ro.disconnect();
        root.removeEventListener('resize', resize);
        canvas.removeEventListener('pointerdown', onDown);
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerup', onUp);
        canvas.removeEventListener('pointercancel', onUp);
        canvas.removeEventListener('wheel', onWheel);
      },
      setAuto: setAuto,
      reset: reset,
      redraw: draw
    };
  }

  /* ------------------------------------------------------------------ */
  /* app                                                                 */
  /* ------------------------------------------------------------------ */

  function makeRetroApp() {
    var app = {
      label: 'Retro Cluster',
      icon: '⚗',
      defaultWidth: 1060,
      defaultHeight: 720,
      baseMem: 4096,

      mount(body) {
        body.innerHTML =
          '<div class="retro-app" role="region" aria-label="Retro Cluster">' +
            '<header class="retro-top">' +
              '<div class="retro-brand">' +
                '<div class="retro-logo" aria-hidden="true">⚗</div>' +
                '<div>' +
                  '<div class="retro-title">Retro Cluster</div>' +
                  '<div class="retro-sub">qdozer 2.1.0 · <b data-tpl>—</b> templates · <b data-nnodes>—</b> worker processes</div>' +
                '</div>' +
              '</div>' +
              '<div class="retro-top-right">' +
                '<span class="retro-pill" data-state>connecting…</span>' +
                '<span class="retro-sync" data-sync>waiting for first status</span>' +
                '<button class="retro-btn tiny ghost" type="button" data-map-open>Constellation</button>' +
                '<button class="retro-icon-btn" data-refresh type="button" title="Refresh status" aria-label="Refresh status">⟳</button>' +
              '</div>' +
            '</header>' +

            '<section class="retro-toolbar">' +
              '<div class="retro-field grow">' +
                '<label for="retro-smiles">SMILES</label>' +
                '<input id="retro-smiles" class="retro-input" data-smiles type="text" spellcheck="false" autocomplete="off" ' +
                  'placeholder="e.g. CC(=O)Oc1ccccc1C(=O)O" aria-describedby="retro-hint" />' +
                '<div class="retro-hint" data-hint id="retro-hint">paste a SMILES or pick a molecule below — routes come from the qdozer library on the cluster</div>' +
              '</div>' +
              '<div class="retro-field narrow">' +
                '<label for="retro-budget">Budget</label>' +
                '<select id="retro-budget" class="retro-select" data-budget>' +
                  '<option value="2">2 s</option>' +
                  '<option value="8" selected>8 s</option>' +
                  '<option value="20">20 s</option>' +
                '</select>' +
              '</div>' +
              '<label class="retro-toggle" title="Re-run the route on a second worker and compare the precursors">' +
                '<input type="checkbox" data-verify checked /> <span>verify</span>' +
              '</label>' +
              '<div class="retro-actions">' +
                '<button class="retro-btn primary" data-solve type="button">Solve</button>' +
                '<button class="retro-btn" data-batch type="button">Portfolio</button>' +
                '<button class="retro-btn ghost" data-bench type="button">Bench</button>' +
              '</div>' +
            '</section>' +

            '<div class="retro-catalog" data-catalog hidden>' +
              '<span class="retro-catalog-label">catalog</span>' +
              '<div data-catalog-chips style="display:flex;gap:6px"></div>' +
            '</div>' +

            '<div class="retro-banner" data-banner role="status" hidden>' +
              '<span class="rb-text" data-banner-text>cluster unreachable</span>' +
              '<button class="retro-btn" data-retry type="button">Retry now</button>' +
              '</div>' +

            '<main class="retro-main">' +
              '<section class="retro-card" aria-labelledby="retro-route-h">' +
                '<header class="retro-card-head">' +
                  '<h2 id="retro-route-h">Route</h2>' +
                  '<span class="retro-chip-state" data-route-state>idle</span>' +
                  '<span style="margin-left:auto"></span>' +
                  '<button class="retro-icon-btn" data-copy type="button" title="Copy route JSON" aria-label="Copy route JSON" hidden>⧉</button>' +
                  '<button class="retro-icon-btn" data-export type="button" title="Export route JSON" aria-label="Export route JSON" hidden>⇩</button>' +
                  '<button class="retro-icon-btn" data-detail-open type="button" title="Open detailed result" aria-label="Open detailed result" hidden>⤢</button>' +
                '</header>' +
                '<div class="retro-card-body" data-route></div>' +
              '</section>' +

              '<section class="retro-card" aria-labelledby="retro-workers-h">' +
                '<header class="retro-card-head">' +
                  '<h2 id="retro-workers-h">Workers</h2>' +
                  '<span class="retro-chip-state" data-worker-state>—</span>' +
                  '<span style="margin-left:auto" class="retro-sync" data-sync2></span>' +
                '</header>' +
                '<div class="retro-card-body" data-nodes></div>' +
                '<div class="retro-totals" data-totals></div>' +
                '<div class="retro-log" data-log aria-live="polite" aria-label="Activity log"></div>' +
              '</section>' +
            '</main>' +

            '<footer class="retro-foot">' +
              '<div class="retro-recent" data-recent></div>' +
              '<span class="retro-foot-meta" data-foot-meta></span>' +
            '</footer>' +

            '<div class="retro-map" data-map hidden role="dialog" aria-modal="true" aria-labelledby="retro-map-title">' +
              '<header class="retro-map-head">' +
                '<div class="retro-map-title">' +
                  '<div class="retro-map-logo" aria-hidden="true">◍</div>' +
                  '<div><div class="retro-map-kicker">live cluster topology</div><h2 id="retro-map-title">Constellation</h2></div>' +
                '</div>' +
                '<div class="retro-map-actions">' +
                  '<span class="retro-pill" data-map-state>connecting…</span>' +
                  '<button class="retro-btn tiny" type="button" data-map-auto aria-pressed="true">auto-rotate: on</button>' +
                  '<button class="retro-btn tiny ghost" type="button" data-map-reset>reset view</button>' +
                  '<button class="retro-icon-btn" data-map-close type="button" aria-label="Close constellation">✕</button>' +
                '</div>' +
              '</header>' +
              '<div class="retro-map-body">' +
                '<div class="retro-map-stage">' +
                  '<canvas data-map-canvas aria-label="Cluster constellation"></canvas>' +
                  '<div class="retro-map-hint">drag to rotate · wheel to zoom · click a worker</div>' +
                  '<div class="retro-map-badge" data-map-badge>live /status</div>' +
                '</div>' +
                '<aside class="retro-map-side">' +
                  '<div class="retro-map-side-head"><span>worker</span><span data-map-selected>—</span></div>' +
                  '<div class="retro-map-side-body" data-map-detail><div class="retro-empty"><div class="re-title">Select a worker</div><div class="re-text">Click any node in the constellation to see its jobs, routes and last result.</div></div></div>' +
                '</aside>' +
              '</div>' +
              '<footer class="retro-map-foot">' +
                '<span data-map-foot>positions are a schematic layout; jobs/routes/pids come from /status</span>' +
                '<span class="retro-map-legend"><i class="mk-dot busy"></i>busy <i class="mk-dot idle"></i>idle <i class="mk-dot hub"></i>library</span>' +
              '</footer>' +
            '</div>' +

            '<div class="retro-detail" data-detail hidden role="dialog" aria-modal="true" aria-labelledby="retro-detail-title">' +
              '<div class="retro-detail-backdrop" data-detail-backdrop></div>' +
              '<aside class="retro-detail-panel" role="dialog" aria-modal="true" aria-labelledby="retro-detail-title">' +
                '<header class="retro-detail-head">' +
                  '<div class="retro-detail-titlewrap">' +
                    '<div class="retro-detail-kicker" data-detail-kicker>result</div>' +
                    '<h2 id="retro-detail-title" data-detail-title>—</h2>' +
                  '</div>' +
                  '<div class="retro-detail-actions">' +
                    '<button class="retro-btn tiny ghost" type="button" data-detail-copy title="Copy result JSON" aria-label="Copy result JSON">⧉</button>' +
                    '<button class="retro-btn tiny ghost" type="button" data-detail-export title="Export result JSON" aria-label="Export result JSON">⇩</button>' +
                    '<button class="retro-icon-btn" data-detail-close type="button" aria-label="Close detail">✕</button>' +
                  '</div>' +
                '</header>' +
                '<div class="retro-detail-body" data-detail-body></div>' +
                '<footer class="retro-detail-foot">' +
                  '<span data-detail-foot></span>' +
                  '<button class="retro-btn tiny" type="button" data-detail-export>⇩ Export JSON</button>' +
                '</footer>' +
              '</aside>' +
            '</div>' +

            '<div class="retro-mol-modal" data-mol-modal hidden role="dialog" aria-modal="true" aria-labelledby="retro-mol-title">' +
              '<header class="retro-mol-modal-head">' +
                '<div><div class="retro-detail-kicker">3D conformer</div><h2 id="retro-mol-title" data-mol-modal-title>—</h2></div>' +
                '<div class="retro-mol-modal-actions">' +
                  '<button class="retro-btn tiny" type="button" data-mol-modal-auto aria-pressed="true">auto-rotate: on</button>' +
                  '<button class="retro-btn tiny ghost" type="button" data-mol-modal-reset>reset view</button>' +
                  '<button class="retro-icon-btn" data-mol-modal-close type="button" aria-label="Close 3D viewer">✕</button>' +
                '</div>' +
              '</header>' +
              '<div class="retro-mol-modal-stage"><canvas data-mol-modal-canvas aria-label="3D molecule viewer"></canvas></div>' +
              '<footer class="retro-mol-modal-foot"><span>drag to rotate · wheel or pinch to zoom · real RDKit conformer</span><span data-mol-modal-meta></span></footer>' +
            '</div>' +
          '</div>';

        var root = body.querySelector('.retro-app');
        this.el = {
          root: root,
          state: body.querySelector('[data-state]'),
          sync: body.querySelector('[data-sync]'),
          tpl: body.querySelector('[data-tpl]'),
          nnodes: body.querySelector('[data-nnodes]'),
          smiles: body.querySelector('[data-smiles]'),
          hint: body.querySelector('[data-hint]'),
          budget: body.querySelector('[data-budget]'),
          verify: body.querySelector('[data-verify]'),
          solve: body.querySelector('[data-solve]'),
          batch: body.querySelector('[data-batch]'),
          bench: body.querySelector('[data-bench]'),
          refresh: body.querySelector('[data-refresh]'),
          banner: body.querySelector('[data-banner]'),
          bannerText: body.querySelector('[data-banner-text]'),
          catalog: body.querySelector('[data-catalog]'),
          catalogChips: body.querySelector('[data-catalog-chips]'),
          routeState: body.querySelector('[data-route-state]'),
          route: body.querySelector('[data-route]'),
          copy: body.querySelector('[data-copy]'),
          export: body.querySelector('[data-export]'),
          nodes: body.querySelector('[data-nodes]'),
          totals: body.querySelector('[data-totals]'),
          log: body.querySelector('[data-log]'),
          workerState: body.querySelector('[data-worker-state]'),
          sync2: body.querySelector('[data-sync2]'),
          recent: body.querySelector('[data-recent]'),
          foot: body.querySelector('[data-foot-meta]'),
          detailBtn: body.querySelector('[data-detail-open]'),
          map: body.querySelector('[data-map]'),
          mapCanvas: body.querySelector('[data-map-canvas]'),
          mapState: body.querySelector('[data-map-state]'),
          mapAuto: body.querySelector('[data-map-auto]'),
          mapReset: body.querySelector('[data-map-reset]'),
          mapSelected: body.querySelector('[data-map-selected]'),
          mapDetail: body.querySelector('[data-map-detail]'),
          mapFoot: body.querySelector('[data-map-foot]'),
          mapBadge: body.querySelector('[data-map-badge]'),
          detail: body.querySelector('.retro-detail[data-detail]'),
          detailKicker: body.querySelector('[data-detail-kicker]'),
          detailTitle: body.querySelector('[data-detail-title]'),
          detailBody: body.querySelector('[data-detail-body]'),
          detailFoot: body.querySelector('[data-detail-foot]'),
          detailClose: body.querySelector('[data-detail-close]'),
          detailBackdrop: body.querySelector('[data-detail-backdrop]'),
          detailCopy: body.querySelector('[data-detail-copy]'),
          detailExport: body.querySelector('[data-detail-export]'),
          molModal: body.querySelector('[data-mol-modal]'),
          molModalTitle: body.querySelector('[data-mol-modal-title]'),
          molModalMeta: body.querySelector('[data-mol-modal-meta]'),
          molModalCanvas: body.querySelector('[data-mol-modal-canvas]'),
          molModalAuto: body.querySelector('[data-mol-modal-auto]'),
          molModalReset: body.querySelector('[data-mol-modal-reset]'),
          molModalClose: body.querySelector('[data-mol-modal-close]')
        };

        this.alive = true;
        this.busy = false;
        this.st = null;
        this.lastOk = 0;
        this.lastStaleLog = 0;
        this.elapsedTimer = null;
        this.startTs = 0;
        this.runSeq = 0;
        this.lastPayload = null;
        this.portfolioRows = [];
        this.online = true;
        this.map = {
          open: false, raf: 0, rotY: -0.7, rotX: 0.32, zoom: 1, auto: true,
          dragging: false, lastX: 0, lastY: 0, pinch: 0, pointers: new Map(),
          pulses: [], selected: null, hits: [], w: 0, h: 0, dpr: 1,
          lastStatus: null, lastStatusAt: 0, moved: 0
        };
        this.detail = {
          open: false, payload: null, vizList: null, molIdx: 0, viewer: null,
          modal: false, modalViewer: null, modalViz: null, auto: true
        };
        this.hist = {};            // node idx -> last 24 job counts
        this.catalog = [];
        this.history = this.loadHistory();

        var self = this;

        // ---- wiring ---------------------------------------------------
        this.el.smiles.addEventListener('input', function () {
          self.onSmilesInput();
        });
        this.el.smiles.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') { e.preventDefault(); self.solve(); }
        });
        this.el.solve.addEventListener('click', function () { self.solve(); });
        this.el.batch.addEventListener('click', function () { self.portfolio(); });
        this.el.bench.addEventListener('click', function () { self.bench(); });
        this.el.refresh.addEventListener('click', function () { self.poll(true); });
        this.el.banner.querySelector('[data-retry]').addEventListener('click', function () { self.poll(true); });
        this.el.root.addEventListener('click', function (e) {
          if (e.target.closest('[data-map-open]')) { self.openMap(); return; }
          if (e.target.closest('[data-copy]')) { self.copyResult(); return; }
          if (e.target.closest('[data-export]')) { self.exportResult(); return; }
          if (e.target.closest('[data-retry]')) { self.retry(); return; }
          if (e.target.closest('[data-detail-open]')) { self.openDetail(self.lastPayload); return; }
          if (e.target.closest('[data-detail-close]') || e.target.closest('[data-detail-backdrop]')) { self.closeDetail(); return; }
          if (e.target.closest('[data-detail-copy]')) { self.copyResult(); return; }
          if (e.target.closest('[data-detail-export]')) { self.exportResult(); return; }
          if (e.target.closest('[data-map-close]')) { self.closeMap(); return; }
          if (e.target.closest('[data-map-auto]')) { self.toggleMapAuto(); return; }
          if (e.target.closest('[data-map-reset]')) { self.resetMap(); return; }
          if (e.target.closest('[data-pf-detail]')) {
            var i = Number(e.target.closest('[data-pf-detail]').getAttribute('data-pf-detail'));
            var row = self.portfolioRows[i];
            if (row && row.response) {
              self.openDetail({ kind: 'portfolio-row', request: { smiles: row.smiles, name: row.name, time_budget_s: row.budget, verify: row.verify }, response: row.response, at: row.at || new Date().toISOString() });
            }
            return;
          }
          if (e.target.closest('[data-mol-modal-close]')) { self.closeMolModal(); return; }
          if (e.target.closest('[data-mol-modal-auto]')) { self.toggleMolAuto(); return; }
          if (e.target.closest('[data-mol-modal-reset]')) { self.resetMolModal(); return; }
        });
        this.el.detailBody.addEventListener('click', function (e) {
          var tab = e.target.closest('[data-mol-tab]');
          if (tab) {
            self.detail.molIdx = Number(tab.getAttribute('data-mol-tab'));
            self.renderMolSection();
            return;
          }
          if (e.target.closest('[data-mol-auto]')) {
            self.detail.auto = !self.detail.auto;
            if (self.detail.viewer) self.detail.viewer.setAuto(self.detail.auto);
            var btn = e.target.closest('[data-mol-auto]');
            btn.setAttribute('aria-pressed', String(self.detail.auto));
            btn.textContent = 'auto-rotate: ' + (self.detail.auto ? 'on' : 'off');
            return;
          }
          if (e.target.closest('[data-mol-reset]')) {
            if (self.detail.viewer) self.detail.viewer.reset();
            return;
          }
          if (e.target.closest('[data-mol-expand]')) {
            var m = self.detail.vizList && self.detail.vizList[self.detail.molIdx];
            if (m) self.openMolModal(m.viz, m.name, m.smiles);
            return;
          }
          var chip = e.target.closest('[data-prec-idx]');
          if (chip) {
            var i = Number(chip.getAttribute('data-prec-idx')) + 1;
            if (self.detail.vizList && self.detail.vizList[i]) {
              self.detail.molIdx = i;
              self.renderMolSection();
            }
          }
        });
        document.addEventListener('keydown', function (e) {
          if (e.key !== 'Escape') return;
          if (self.detail.modal) { self.closeMolModal(); return; }
          if (self.detail.open) { self.closeDetail(); return; }
          if (self.map.open) { self.closeMap(); }
        });
        this.el.mapCanvas.addEventListener('pointerdown', function (e) { self.mapDown(e); });
        this.el.mapCanvas.addEventListener('pointermove', function (e) { self.mapMove(e); });
        this.el.mapCanvas.addEventListener('pointerup', function (e) { self.mapUp(e); });
        this.el.mapCanvas.addEventListener('pointercancel', function (e) { self.mapUp(e); });
        this.el.mapCanvas.addEventListener('wheel', function (e) { self.mapZoom(e); }, { passive: false });
        this.el.mapCanvas.addEventListener('click', function (e) {
          if (self.map.moved > 4) { self.map.moved = 0; return; }
          var p = self.mapPoint(e);
          var hit = self.mapHit(p);
          if (hit) { self.map.selected = hit; self.renderMapDetail(); }
        });
        this.el.recent.addEventListener('click', function (e) {
          var item = e.target.closest('[data-recent-idx]');
          if (!item) return;
          var h = self.history[Number(item.getAttribute('data-recent-idx'))];
          if (!h) return;
          if (h.response) {
            self.openDetail({ kind: 'solve', request: { smiles: h.smiles }, response: h.response, at: new Date(h.at || Date.now()).toISOString() });
            return;
          }
          if (h.smiles) self.el.smiles.value = h.smiles;
          self.onSmilesInput();
          self.el.smiles.focus();
        });
        document.addEventListener('visibilitychange', function () {
          if (self.alive && !document.hidden) self.poll(false);
        });

        // ---- boot -----------------------------------------------------
        this.log('waiting for the qdozer cluster…', 'dim');
        this.renderIdle();
        this.loadCatalog();
        this.renderRecent();
        this.poll(true);
        this.timer = setInterval(function () { self.poll(false); }, POLL_MS);
      },

      /* ---------------- api ---------------- */

      api(path, opts) {
        var self = this;
        opts = opts || {};
        // GET is polled: a service worker or HTTP cache must never freeze
        // telemetry, so every GET carries a unique marker.
        if (!opts.method || opts.method === 'GET') {
          path += (path.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now();
        }
        var bases = this.BASE ? [this.BASE] : ['/qdz', 'http://127.0.0.1:8791'];
        function tryAt(i) {
          var url = bases[i] + path;
          return fetch(url, Object.assign({ cache: 'no-store' }, opts)).then(function (r) {
            // 5xx from the proxy means the upstream is down: retrying the
            // direct origin would only add latency, so fail fast and offline.
            if (!r.ok && r.status >= 500) throw new Error('cluster offline: http ' + r.status);
            if (!r.ok && i + 1 < bases.length) throw new Error('http ' + r.status);
            return r.json().then(function (j) {
            // A proxy/cluster that answers "offline" must not be mistaken for
            // a live status payload: fail loudly so the UI shows offline.
            // Per-request ok:false payloads (e.g. /solve rejecting a SMILES)
            // are results, not outages; the caller renders them.
            if (!opts.allowOkFalse && j && j.ok === false) throw new Error('cluster offline: ' + (j.error || 'unavailable'));
            if (path.indexOf('/status') === 0 && (!j || !Array.isArray(j.nodes))) {
              throw new Error('cluster offline: unexpected status payload');
            }
            self.BASE = bases[i];
            return j;
          });
          }).catch(function (err) {
            if (i + 1 < bases.length) return tryAt(i + 1);
            throw err;
          });
        }
        return tryAt(0);
      },

      /* ---------------- log / small bits ---------------- */

      log(text, cls) {
        var el = this.el.log;
        if (!el) return;
        var near = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        var row = document.createElement('div');
        row.className = 'retro-log-row' + (cls ? ' ' + cls : '');
        var t = document.createElement('span');
        t.className = 't';
        t.textContent = new Date().toLocaleTimeString();
        row.appendChild(t);
        row.appendChild(document.createTextNode('  ' + text));
        el.appendChild(row);
        while (el.children.length > MAX_LOG) el.removeChild(el.firstChild);
        if (near) el.scrollTop = el.scrollHeight;
      },

      setHint(text, cls) {
        this.el.hint.textContent = text;
        this.el.hint.className = 'retro-hint' + (cls ? ' ' + cls : '');
      },

      onSmilesInput() {
        var v = this.el.smiles.value.trim();
        this.el.smiles.classList.remove('invalid');
        if (!v) { this.setHint('paste a SMILES or pick a molecule below — routes come from the qdozer library on the cluster'); return; }
        var r = lintSmiles(v);
        if (r.ok) this.setHint('syntax ok — the cluster will validate and search', 'ok');
        else { this.setHint(r.msg, 'err'); this.el.smiles.classList.add('invalid'); }
      },

      loadHistory() {
        try {
          var raw = root.localStorage.getItem(HISTORY_KEY);
          var arr = raw ? JSON.parse(raw) : [];
          return Array.isArray(arr) ? arr.slice(0, MAX_HISTORY) : [];
        } catch (e) { return []; }
      },

      saveHistory() {
        try { root.localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history.slice(0, MAX_HISTORY))); } catch (e) { /* private mode */ }
      },

      pushHistory(entry) {
        this.history.unshift(Object.assign({ at: Date.now() }, entry));
        this.history = this.history.slice(0, MAX_HISTORY);
        this.saveHistory();
        this.renderRecent();
      },

      renderRecent() {
        var el = this.el.recent;
        if (!el) return;
        var html = '<span class="retro-recent-label">recent</span>';
        if (!this.history.length) {
          el.innerHTML = html + '<span class="retro-recent-item" style="cursor:default">nothing yet</span>';
          return;
        }
        this.history.forEach(function (h, i) {
          var label = (h.type || 'solve') + ' · ' + String(h.smiles || '').slice(0, 28);
          var view = h.response ? '<span class="st ok">view</span>' : '';
          html += '<button class="retro-recent-item" type="button" data-recent-idx="' + i + '" title="' + (h.response ? 'Open result detail' : 'Load this input') + '">' +
            esc(label) + '<span class="st ' + (h.ok ? 'ok' : 'bad') + '">' + (h.ok ? 'ok' : 'fail') + '</span>' + view + '</button>';
        });
        el.innerHTML = html;
      },

      /* ---------------- catalog ---------------- */

      loadCatalog() {
        var self = this;
        this.api('/demo').then(function (d) {
          var list = (d && d.molecules) ? d.molecules.filter(function (m) { return m && m.smiles; }) : [];
          if (!list.length) return;
          self.catalog = list;
          self.el.catalogChips.innerHTML = list.map(function (m, i) {
            return '<button class="retro-chip" type="button" data-catalog-idx="' + i + '" title="' + esc(m.smiles) + '">' +
              esc(m.name || ('molecule ' + (i + 1))) + ' <span class="sm">' + esc(m.smiles) + '</span></button>';
          }).join('');
          self.el.catalog.hidden = false;
        }).catch(function () {
          self.el.catalog.hidden = true;
        });
      },

      /* ---------------- status ---------------- */

      poll(force) {
        if (!this.alive) return;
        var self = this;
        this.api('/status').then(function (st) {
          self.st = st;
          self.lastOk = Date.now();
          self.online = true;
          self.el.banner.hidden = true;
          self.renderStatus(st);
          self.renderNodes(st);
          self.renderTotals(st);
          if (this.map.open) this.renderMapDetail();
        }).catch(function (err) {
          if (err && /offline|http 5\d\d/.test(err.message || '')) { self.renderOffline(err); return; }
          if (!self.st || Date.now() - self.lastOk > 15000) {
            // Sustained failure: stop showing a panel that looks live.
            self.renderOffline(err);
            return;
          }
          var age = Date.now() - self.lastOk;
          self.el.sync.textContent = 'stale · ' + fmtAgo(age);
          self.el.sync.classList.add('stale');
          self.el.sync2.textContent = 'stale · ' + fmtAgo(age);
          if (Date.now() - self.lastStaleLog > STALE_LOG_MS) {
            self.lastStaleLog = Date.now();
            self.log('cluster not responding for ' + fmtAgo(age) + ' — keeping last known workers', 'warn');
          }
        });
      },

      renderStatus(st) {
        var ready = st.state === 'ready';
        var n = (st.nodes || []).length;
        this.el.tpl.textContent = (st.templates || 0).toLocaleString();
        this.el.nnodes.textContent = String(n);
        this.el.state.className = 'retro-pill ' + (ready ? 'ok' : 'warn');
        this.el.state.textContent = ready
          ? ('ready · ' + (st.templates || 0).toLocaleString() + ' templates')
          : (st.state || 'starting') + (st.load_s ? ' · ' + Math.round(st.load_s) + 's' : '');
        this.el.workerState.className = 'retro-chip-state ' + (ready ? 'ok' : 'warn');
        this.el.workerState.textContent = ready ? (n + ' workers') : 'starting';
        this.el.sync.textContent = 'updated ' + fmtAgo(Date.now() - this.lastOk);
        this.el.sync.classList.remove('stale');
        this.el.sync2.textContent = 'updated ' + fmtAgo(Date.now() - this.lastOk);
        this.el.foot.textContent = 'qdozer 2.1.0 · up ' + fmtDuration(st.uptime_s || 0) +
          (st.cores ? ' · ' + st.cores + ' cores' : '') +
          (st.templates ? ' · ' + st.templates.toLocaleString() + ' templates' : '');
      },

      renderNodes(st) {
        var nodes = st.nodes || [];
        if (!nodes.length) {
          this.el.nodes.innerHTML = '<div class="retro-empty"><div class="re-title">No workers reported</div>' +
            '<div class="re-text">The cluster is reachable but has not spawned workers yet.</div></div>';
          return;
        }
        var rows = nodes.map(function (n) {
          var hist = this.hist[n.idx] || [];
          if (hist.length < 24) hist.push(n.jobs || 0); else hist.shift(), hist.push(n.jobs || 0);
          this.hist[n.idx] = hist;
          return '<tr class="' + (n.busy ? 'busy' : '') + '">' +
            '<td>' + n.idx + '</td>' +
            '<td>' + n.pid + '</td>' +
            '<td><b>' + (n.jobs || 0) + '</b></td>' +
            '<td>' + (n.routes || 0) + '</td>' +
            '<td>' + (n.last_ms ? Math.round(n.last_ms) + ' ms' : '—') + '</td>' +
            '<td><span class="retro-dot ' + (n.busy ? 'busy' : 'idle') + '"></span>' + (n.busy ? 'busy' : 'idle') + '</td>' +
            '<td>' + sparkSVG(hist) + '</td>' +
          '</tr>';
        }, this);
        this.el.nodes.innerHTML =
          '<table class="retro-table"><thead><tr>' +
          '<th>#</th><th>pid</th><th>jobs</th><th>routes</th><th>last</th><th>state</th>' +
          '<th title="job count, last 24 samples">load</th>' +
          '</tr></thead><tbody>' + rows.join('') + '</tbody></table>';
      },

      renderTotals(st) {
        this.el.totals.innerHTML =
          '<span>queue <b>' + (st.queue || 0) + '</b></span>' +
          '<span>done <b>' + (st.jobs_done || 0) + '</b></span>' +
          (st.jobs_failed ? '<span class="bad">failed <b>' + st.jobs_failed + '</b></span>' : '') +
          '<span>rss <b>' + (st.rss_mb ? Math.round(st.rss_mb) + ' MB' : '—') + '</b></span>' +
          '<span>cores <b>' + (st.cores || '—') + '</b></span>' +
          (st.uptime_s ? '<span>up <b>' + fmtDuration(st.uptime_s) + '</b></span>' : '');
      },

      renderOffline(err) {
        this.online = false;
        if (this.map.open) this.renderMapDetail();
        this.el.state.className = 'retro-pill bad';
        this.el.state.textContent = 'offline';
        this.el.sync.textContent = '';
        this.el.sync2.textContent = '';
        // Static markup only: the command names below are literals, no input
        // is interpolated, so innerHTML here cannot carry user data.
        this.el.bannerText.innerHTML = 'cluster unreachable — start it with <code>make qdozer</code> ' +
          '(or <code>python cluster/qdozer_cluster.py</code>) and press retry. ' +
          'This app does not compute routes locally, so nothing is guessed while the cluster is down.';
        this.el.banner.hidden = false;
        this.el.nodes.innerHTML = '<div class="retro-empty"><div class="re-title">Cluster offline</div>' +
          '<div class="re-text">No telemetry, no routes. Start the cluster and press Retry now — ' +
          'or hit Refresh — to reconnect.</div></div>';
        this.el.totals.innerHTML = '';
        this.log('cluster unreachable: ' + friendly(err), 'err');
      },

      /* ---------------- result card states ---------------- */

      renderIdle() {
        var self = this;
        this.el.routeState.className = 'retro-chip-state';
        this.el.routeState.textContent = 'idle';
        this.el.copy.hidden = true;
        this.el.export.hidden = true;
        if (this.el.detailBtn) this.el.detailBtn.hidden = true;
        this.el.route.innerHTML =
          '<div class="retro-empty">' +
            '<div class="re-title">No route yet</div>' +
            '<div class="re-text">Paste a SMILES, pick a molecule from the catalog, or press <b>Solve</b>. ' +
            'Routes are searched on the cluster with the qdozer 2.1.0 template library; ' +
            'this window only shows what comes back.</div>' +
            '<div class="re-chips">' +
              '<button class="retro-chip" type="button" data-placeholder>aspirin</button>' +
              '<button class="retro-chip" type="button" data-placeholder>phenol</button>' +
              '<button class="retro-chip" type="button" data-placeholder>benzamide</button>' +
            '</div>' +
          '</div>';
        this.el.route.querySelector('[data-placeholder]').addEventListener('click', function (e) {
          var map = { aspirin: 'CC(=O)Oc1ccccc1C(=O)O', phenol: 'Oc1ccccc1', benzamide: 'NC(=O)c1ccccc1' };
          self.el.smiles.value = map[e.currentTarget.textContent];
          self.onSmilesInput();
          self.el.smiles.focus();
        });
      },

      startRun(label) {
        this.busy = true;
        if (this.detail && this.detail.open) this.closeDetail();
        if (this.el.detailBtn) this.el.detailBtn.hidden = true;
        this.startTs = Date.now();
        this.el.root.classList.add('is-busy');
        this.el.solve.disabled = true;
        this.el.batch.disabled = true;
        this.el.bench.disabled = true;
        this.el.copy.hidden = true;
        this.el.export.hidden = true;
        this.lastPayload = null;
        this.el.routeState.className = 'retro-chip-state warn';
        this.el.routeState.textContent = 'running';
        this.el.route.innerHTML =
          '<div class="retro-running">' +
            '<div class="rr-lbl"><span>' + esc(label) + '</span><span><span data-elapsed>0.0</span> s elapsed</span></div>' +
            '<div class="retro-progress"></div>' +
            '<div class="rr-line"></div>' +
            '<div class="rr-line" style="max-width:82%"></div>' +
            '<div class="rr-line" style="max-width:62%"></div>' +
          '</div>';
        var self = this;
        this.elapsedTimer = setInterval(function () {
          var s = ((Date.now() - self.startTs) / 1000).toFixed(1);
          var a = self.el.route.querySelector('[data-elapsed]');
          if (a) a.textContent = s;
          if (self.el.routeState.textContent.indexOf('running') === 0) {
            self.el.routeState.textContent = 'running · ' + s + 's';
          }
        }, 200);
      },

      finishRun() {
        this.busy = false;
        this.el.root.classList.remove('is-busy');
        this.el.solve.disabled = false;
        this.el.batch.disabled = false;
        this.el.bench.disabled = false;
        if (this.elapsedTimer) { clearInterval(this.elapsedTimer); this.elapsedTimer = null; }
      },

      showError(msg) {
        this.finishRun();
        if (this.detail && this.detail.open) this.closeDetail();
        if (this.el.detailBtn) this.el.detailBtn.hidden = true;
        this.el.routeState.className = 'retro-chip-state bad';
        this.el.routeState.textContent = 'error';
        this.el.copy.hidden = true;
        this.el.export.hidden = true;
        this.el.route.innerHTML =
          '<div class="retro-error">' +
            '<div class="re-title">Request failed</div>' +
            '<div class="re-msg">' + esc(msg) + '</div>' +
            '<div class="re-act"><button class="retro-btn" type="button" data-retry>Try again</button></div>' +
          '</div>';
        this.log('error: ' + msg, 'err');
      },

      retry() {
        if (this.lastRetry) this.lastRetry();
        else this.el.smiles.focus();
      },

      /* ---------------- audit ---------------- */

      receipt(action, meta, inputs, outputs) {
        try {
          if (root.QMSAudit && root.QMSAudit.append) root.QMSAudit.append(action, meta || {}, inputs || [], outputs || []);
        } catch (e) { /* the audit must never break the app */ }
      },

      /* ---------------- solve ---------------- */

      solve() {
        if (this.busy) return;
        var smiles = this.el.smiles.value.trim();
        var check = lintSmiles(smiles);
        if (!check.ok) {
          this.setHint(check.msg, 'err');
          this.el.smiles.classList.add('invalid');
          this.el.smiles.focus();
          return;
        }
        this.el.smiles.classList.remove('invalid');
        this.runSolve(smiles, !!this.el.verify.checked, parseFloat(this.el.budget.value) || 8);
      },

      runSolve(smiles, verify, budget) {
        var self = this;
        this.lastRetry = null;
        this.startRun('solve · ' + (smiles.length > 40 ? smiles.slice(0, 40) + '…' : smiles));
        this.log('solve ' + smiles + (verify ? ' (verify on)' : ''), 'ok');
        this.api('/solve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ smiles: smiles, time_budget_s: budget, verify: verify }),
          allowOkFalse: true
        }).then(function (r) {
          self.lastRetry = function () { self.runSolve(smiles, verify, budget); };
          if (r && r.ok && r.result) {
            self.finishRun();
            self.showRoute(r, { kind: 'solve', smiles: smiles, verify: verify, budget: budget });
            self.pushHistory({ type: 'solve', smiles: smiles, ok: true, ms: r.wall_ms, response: r });
            self.receipt('qdozer.solve',
              { ok: true, node: r.node, wall_ms: r.wall_ms, verify: r.verify ? r.verify.ok : null },
              [{ smiles: smiles }], [{ routes_found: r.result.routes_found }]);
            self.log('done on node ' + r.node + ' in ' + fmtMs(r.wall_ms) +
              (r.verify ? ' · verify ' + (r.verify.ok ? 'PASS (node ' + r.verify.node + ')' : 'FAIL') : ''), 'ok');
          } else {
            var msg = (r && r.error) || (r && r.ok === false ? 'no route found for that SMILES' : 'no route found');
            self.showError(msg);
            self.pushHistory({ type: 'solve', smiles: smiles, ok: false, ms: r && r.wall_ms });
            self.log('solve failed: ' + msg, 'err');
            self.receipt('qdozer.solve', { ok: false, node: r && r.node, wall_ms: r && r.wall_ms },
              [{ smiles: smiles }], [{ routes_found: 0 }]);
          }
        }).catch(function (err) {
          self.lastRetry = function () { self.runSolve(smiles, verify, budget); };
          self.showError(friendly(err));
          self.log('solve failed: ' + friendly(err), 'err');
        });
      },

      showRoute(r, ctx) {
        try {
          return this.showRouteInner(r, ctx);
        } catch (e) {
          throw e;
        }
      },

      showRouteInner(r, ctx) {
        var res = r.result || {};
        var route = res.best_route || {};
        var rules = Array.isArray(route.rules_applied) ? route.rules_applied
          : (typeof route.rules_applied === 'string' ? route.rules_applied.split('→') : []);
        var precs = Array.isArray(route.precursors) ? route.precursors
          : (route.precursors == null ? [] : [route.precursors]);
        this.el.routeState.className = 'retro-chip-state ok';
        this.el.routeState.textContent = 'route found';
        this.el.copy.hidden = false;
        this.el.export.hidden = false;
        this.el.copy.textContent = '⧉ Copy route JSON';
        this.el.copy.title = 'Copy route JSON';
        this.el.export.title = 'Export route JSON';
        this.lastPayload = {
          kind: 'solve',
          request: { smiles: ctx.smiles, time_budget_s: ctx.budget, verify: ctx.verify },
          response: r,
          at: new Date().toISOString()
        };
        if (this.el.detailBtn) this.el.detailBtn.hidden = false;

        var steps = rules.map(function (rule, i) {
          var note = rule === 'building_block' ? 'terminal building block' : '';
          return '<li><span class="dot"></span><div>' +
            '<div class="retro-step-rule">' + (i + 1) + '. ' + esc(rule) + '</div>' +
            (note ? '<div class="retro-step-note">' + note + '</div>' : '') +
            '</div></li>';
        }).join('');

        this.el.route.innerHTML =
          '<div class="retro-route-head">' +
            '<div>' +
              '<div class="retro-route-name">target</div>' +
              '<div class="retro-route-smiles">' + esc(res.target || ctx.smiles) + '</div>' +
            '</div>' +
            '<div class="retro-route-meta">node ' + r.node + ' · ' + fmtMs(r.wall_ms) + '</div>' +
          '</div>' +
          '<ol class="retro-steps">' + steps + '</ol>' +
          '<div class="retro-precs">' +
            '<div class="lab">precursors</div>' +
            '<div class="retro-prec-chips">' +
              (precs.length ? precs.map(function (p) { return '<code>' + esc(p) + '</code>'; }).join('') : '<span class="retro-hint">no precursors reported</span>') +
            '</div>' +
          '</div>' +
          '<div class="retro-facts">' +
            '<div><div class="fl">routes found</div><div class="fv">' + (res.routes_found || 0) + '</div></div>' +
            '<div><div class="fl">best value</div><div class="fv">' + (res.best_value != null ? Number(res.best_value).toFixed(3) : '—') + '</div></div>' +
            '<div><div class="fl">simulations</div><div class="fv">' + (res.simulations || 0) + '</div></div>' +
            '<div><div class="fl">search time</div><div class="fv">' + (res.elapsed_s != null ? Number(res.elapsed_s).toFixed(2) + ' s' : '—') + '</div></div>' +
            '<div><div class="fl">verify</div><div class="fv ' + (r.verify ? (r.verify.ok ? 'ok' : 'bad') : '') + '">' +
              (r.verify ? (r.verify.ok ? 'PASS' : 'FAIL') + (r.verify.node ? ' · node ' + r.verify.node : '') : 'not requested') + '</div></div>' +
          '</div>' +
          '<div class="retro-actions-row">' +
            '<button class="retro-btn" type="button" data-detail-open>⤢ Detail & 3D</button>' +
            '<button class="retro-btn" type="button" data-copy>⧉ Copy route JSON</button>' +
            '<button class="retro-btn ghost" type="button" data-export>⇩ Export JSON</button>' +
          '</div>';
      },

      /* ---------------- portfolio ---------------- */

      portfolio() {
        if (this.busy) return;
        if (!this.catalog.length) {
          this.showError('No catalog available — the cluster did not return /demo molecules.');
          return;
        }
        var self = this;
        var items = this.catalog.slice();
        var budget = parseFloat(this.el.budget.value) || 8;
        var verify = !!this.el.verify.checked;
        var workers = (this.st && this.st.nodes && this.st.nodes.length) || 4;
        var conc = Math.max(1, Math.min(6, workers));
        this.lastRetry = null;

        this.startRun('portfolio · ' + items.length + ' molecules · concurrency ' + conc);
        this.log('portfolio: ' + items.length + ' molecules, concurrency ' + conc +
          (verify ? ', verify on' : ''), 'ok');

        var rows = items.map(function (m, i) {
          return {
            name: m.name || ('molecule ' + (i + 1)),
            smiles: m.smiles,
            status: 'queued',
            node: null,
            ms: null,
            rules: [],
            precs: [],
            ok: false,
            error: null
          };
        });
        this.renderPortfolio(rows, { n: rows.length, live: true, wall: null, conc: conc });

        var next = 0;
        var done = 0;
        var okCount = 0;
        var t0 = performance.now();

        function worker() {
          return new Promise(function (resolve) {
            (function step() {
              if (next >= rows.length) return resolve();
              var i = next++;
              var row = rows[i];
              row.status = 'running';
              self.renderPortfolio(rows, { n: rows.length, live: true, wall: Math.round(performance.now() - t0), conc: conc });
              var ctrl = new AbortController();
              var timer = setTimeout(function () { ctrl.abort(); }, (budget + 6) * 1000);
              self.api('/solve', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ smiles: row.smiles, time_budget_s: budget, verify: verify }),
                signal: ctrl.signal
              }).then(function (r) {
                clearTimeout(timer);
                if (r && r.ok && r.result) {
                  var route = r.result.best_route || {};
                  row.ok = true;
                  row.node = r.node;
                  row.ms = r.wall_ms;
                  row.rules = Array.isArray(route.rules_applied) ? route.rules_applied
                    : (typeof route.rules_applied === 'string' ? route.rules_applied.split('→') : []);
                  row.precs = Array.isArray(route.precursors) ? route.precursors
                    : (route.precursors == null ? [] : [route.precursors]);
                  row.response = r;
                  row.budget = budget;
                  row.verify = verify;
                  row.at = new Date().toISOString();
                  okCount++;
                } else {
                  row.error = (r && r.error) || 'no route found';
                }
                row.status = 'done';
              }).catch(function (err) {
                clearTimeout(timer);
                row.status = 'done';
                row.error = (err && err.name === 'AbortError') ? 'client timeout' : friendly(err);
              }).then(function () {
                done++;
                self.log(row.name + ': ' + (row.ok ? 'solved' : 'failed') +
                  ' on node ' + (row.node == null ? '—' : row.node) + (row.ms ? ' in ' + fmtMs(row.ms) : ''), row.ok ? 'ok' : 'err');
                self.renderPortfolio(rows, { n: rows.length, live: true, wall: Math.round(performance.now() - t0), conc: conc });
                step();
              });
            })();
          });
        }

        var N = Math.min(conc, rows.length);
        Promise.all(Array.from({ length: N }, worker)).then(function () {
          var wall = Math.round(performance.now() - t0);
          self.renderPortfolio(rows, { n: rows.length, live: false, wall: wall, conc: conc });
          self.finishRun();
          self.el.routeState.className = 'retro-chip-state ' + (okCount === rows.length ? 'ok' : 'warn');
          self.el.routeState.textContent = okCount + '/' + rows.length + ' solved';
          self.lastRetry = function () { self.portfolio(); };
          self.pushHistory({ type: 'portfolio', smiles: items[0] ? items[0].smiles : '', ok: okCount === rows.length, ms: wall });
          self.receipt('qdozer.portfolio',
            { n: rows.length, ok: okCount, wall_ms: wall, concurrency: N },
            items.map(function (m) { return { smiles: m.smiles }; }),
            [{ solved: okCount }]);
          self.log('portfolio finished: ' + okCount + '/' + rows.length + ' solved in ' + fmtMs(wall) +
            ' with concurrency ' + N, okCount === rows.length ? 'ok' : 'warn');
        });
      },

      renderPortfolio(rows, info) {
        this.portfolioRows = rows;
        var ok = rows.filter(function (r) { return r.ok; }).length;
        if (this.el.detailBtn) this.el.detailBtn.hidden = !rows.some(function (r) { return r.ok && r.response; });
        var pending = rows.filter(function (r) { return r.status === 'queued' || r.status === 'running'; }).length;
        var state;
        if (info.live) {
          state = 'running · ' + (rows.length - pending) + '/' + rows.length +
            (info.wall != null ? ' · ' + (info.wall / 1000).toFixed(1) + 's' : '');
          this.el.routeState.className = 'retro-chip-state warn';
          this.el.routeState.textContent = state;
        } else {
          this.el.routeState.className = 'retro-chip-state ' + (ok === rows.length ? 'ok' : 'warn');
          this.el.routeState.textContent = ok + '/' + rows.length + ' solved · ' + fmtMs(info.wall);
        }
        var rowsHtml = rows.map(function (r, i) {
          var pill = r.status === 'running' ? '<span class="pill run">running</span>' :
            r.ok ? '<span class="pill ok">solved</span>' :
              (r.status === 'queued' ? '<span class="pill queued">queued</span>' : '<span class="pill bad">failed</span>');
          var routeText = r.ok
            ? esc(r.rules.join(' → ') || '—')
            : (r.error ? esc(r.error) : '<span class="none">pending</span>');
          var meta = r.ok && r.precs.length
            ? '<div class="pf-meta">' + r.precs.map(esc).join(' + ') + '</div>'
            : (r.node != null ? '<div class="pf-meta">node ' + r.node + ' · ' + (r.ms != null ? fmtMs(r.ms) : '—') + '</div>' : '');
          return '<tr style="animation-delay:' + (i * 25) + 'ms">' +
            '<td><div class="pf-name">' + esc(r.name) + '</div><div class="pf-smiles">' + esc(r.smiles) + '</div></td>' +
            '<td><div class="pf-route">' + routeText + '</div>' + meta + '</td>' +
            '<td class="pf-meta">' + (r.node != null ? 'node ' + r.node : '—') + '</td>' +
            '<td class="pf-meta">' + (r.ms != null ? fmtMs(r.ms) : '—') + '</td>' +
            '<td><span class="pf-state">' + pill + '</span>' +
            (r.ok && r.response ? '<button class="pf-open" type="button" data-pf-detail="' + i + '" title="Open result detail">DETAIL</button>' : '') +
            '</td>' +
          '</tr>';
        }).join('');
        this.el.route.innerHTML =
          '<div class="pf-summary">' +
            '<span class="pf-count">' + ok + '<span style="color:var(--r-dim);font-weight:400">/' + rows.length + '</span> solved</span>' +
            '<span class="pf-sub">' + (info.live
              ? 'dispatching across ' + info.conc + ' concurrent workers'
              : 'wall ' + fmtMs(info.wall) + ' · concurrency ' + info.conc) + '</span>' +
          '</div>' +
          '<table class="pf-table"><thead><tr>' +
          '<th>molecule</th><th>route</th><th>node</th><th>time</th><th>status</th>' +
          '</tr></thead><tbody>' + rowsHtml + '</tbody></table>';
      },

      /* ---------------- bench ---------------- */

      bench() {
        if (this.busy) return;
        var smiles = this.el.smiles.value.trim();
        if (!smiles) {
          if (this.catalog.length) smiles = this.catalog[0].smiles;
          else { this.setHint('enter a SMILES first', 'err'); this.el.smiles.focus(); return; }
        }
        var check = lintSmiles(smiles);
        if (!check.ok) { this.setHint(check.msg, 'err'); this.el.smiles.classList.add('invalid'); this.el.smiles.focus(); return; }
        var budget = parseFloat(this.el.budget.value) || 8;
        var self = this;
        this.lastRetry = null;
        this.startRun('bench · serial vs parallel · ' + smiles);
        this.log('bench: 4 searches serial vs 4 across nodes (' + budget + ' s budget)', 'ok');
        this.api('/bench', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ n: 4, budget: budget, smiles: smiles })
        }).then(function (r) {
          self.lastRetry = function () { self.bench(); };
          if (!r || r.speedup == null) throw new Error('bench returned no timing');
          self.showBench(r, smiles, budget);
          self.finishRun();
          self.el.detailBtn.hidden = false;
          self.el.routeState.className = 'retro-chip-state ok';
          self.el.routeState.textContent = 'benchmark';
          self.el.copy.hidden = false;
          self.el.export.hidden = false;
          self.el.copy.textContent = '⧉ Copy benchmark';
          self.el.copy.title = 'Copy benchmark JSON';
          self.el.export.title = 'Export benchmark JSON';
          self.lastPayload = {
            kind: 'bench',
            request: { smiles: smiles, n: 4, budget: budget },
            response: r,
            at: new Date().toISOString()
          };
          self.pushHistory({ type: 'bench', smiles: smiles, ok: true, ms: Math.round(r.parallel_s * 1000) });
          self.receipt('qdozer.bench',
            { n: r.n, serial_s: r.serial_s, parallel_s: r.parallel_s, speedup: r.speedup, nodes: r.nodes },
            [], [{ speedup: r.speedup }]);
          self.log('serial ' + r.serial_s + ' s · parallel ' + r.parallel_s + ' s · ' +
            r.speedup + '× speedup on ' + r.nodes + ' nodes', 'ok');
        }).catch(function (err) {
          self.showError(friendly(err));
          self.log('bench failed: ' + friendly(err), 'err');
        });
      },

      showBench(r, smiles, budget) {
        var max = Math.max(r.serial_s, r.parallel_s, 0.001);
        this.el.route.innerHTML =
          '<div class="bench-big">' +
            '<span class="bench-num">' + Number(r.speedup).toFixed(2) + '×</span>' +
            '<span class="bench-num-unit">speedup</span>' +
            '<span class="bench-sub">serial ' + Number(r.serial_s).toFixed(2) + ' s → parallel ' +
            Number(r.parallel_s).toFixed(2) + ' s · ' + r.n + ' searches · ' +
            (r.budget_s != null ? Number(r.budget_s).toFixed(1) : Number(budget).toFixed(1)) + ' s budget</span>' +
          '</div>' +
          '<div class="bench-bars">' +
            '<div class="bar-row"><span class="bl">serial</span>' +
              '<div class="bar-track"><div class="bar-fill" style="width:' + (r.serial_s / max * 100).toFixed(1) + '%"></div></div>' +
              '<span class="bv">' + Number(r.serial_s).toFixed(2) + ' s</span></div>' +
            '<div class="bar-row"><span class="bl">parallel</span>' +
              '<div class="bar-track"><div class="bar-fill par" style="width:' + (r.parallel_s / max * 100).toFixed(1) + '%"></div></div>' +
              '<span class="bv">' + Number(r.parallel_s).toFixed(2) + ' s</span></div>' +
          '</div>' +
          '<div class="retro-facts">' +
            '<div><div class="fl">jobs</div><div class="fv">' + r.n + '</div></div>' +
            '<div><div class="fl">nodes</div><div class="fv">' + r.nodes + '</div></div>' +
            '<div><div class="fl">serial ok</div><div class="fv">' + r.ok_serial + '/' + r.n + '</div></div>' +
            '<div><div class="fl">molecule</div><div class="fv" style="word-break:break-all">' + esc(smiles) + '</div></div>' +
          '</div>' +
          '<div class="bench-note">Same molecule, same budget, one worker vs the whole pool. ' +
          'Wall clock on this host — it measures scheduling and contention, not chemistry.</div>' +
          '<div class="retro-actions-row">' +
            '<button class="retro-btn" type="button" data-detail-open>⤢ Detail</button>' +
            '<button class="retro-btn" type="button" data-copy>⧉ Copy benchmark JSON</button>' +
            '<button class="retro-btn ghost" type="button" data-export>⇩ Export JSON</button>' +
          '</div>';
      },

      /* ---------------- detail / 3D ---------------- */

      routeFor(payload) {
        var r = (payload && payload.response) || {};
        var res = r.result || {};
        return res.best_route || {};
      },

      detailMolecules(payload) {
        var route = this.routeFor(payload);
        var req = (payload && payload.request) || {};
        var target = route.target || req.smiles || '';
        var precs = Array.isArray(route.precursors) ? route.precursors
          : (route.precursors == null ? [] : [route.precursors]);
        var items = [];
        if (target) items.push({ name: 'target', smiles: target });
        precs.forEach(function (p, i) { items.push({ name: 'precursor ' + (i + 1), smiles: p }); });
        return { items: items, target: target, precs: precs, route: route };
      },

      openDetail(payload) {
        if (!payload) return;
        if (this.detail.modal) this.closeMolModal();
        this.detail.payload = payload;
        this.detail.vizList = null;
        this.detail.molIdx = 0;
        this.detail.viewer = null;
        this.lastPayload = payload;
        this.el.detail.hidden = false;
        this.detail.open = true;
        this.el.root.classList.add('detail-open');
        var res = (payload.response && payload.response.result) || {};
        var route = res.best_route || {};
        var title = payload.kind === 'portfolio-row'
          ? ((payload.request && (payload.request.name || payload.request.smiles)) || route.target || 'portfolio row')
          : (route.target || (payload.request && payload.request.smiles) || 'result');
        var kicker = payload.kind === 'bench' ? 'benchmark' :
          (payload.kind === 'portfolio-row' ? 'portfolio row' : 'solve result');
        this.el.detailKicker.textContent = kicker;
        this.el.detailTitle.textContent = String(title);
        this.el.detailBody.innerHTML = payload.kind === 'bench'
          ? this.benchDetailHTML(payload)
          : this.detailHTML(payload);
        this.renderDetailFooter(payload);
        this.loadDetailViz();
      },

      closeDetail() {
        this.detail.open = false;
        this.el.detail.hidden = true;
        this.el.root.classList.remove('detail-open');
        if (this.detail.modal) this.closeMolModal();
        if (this.detail.viewer) { this.detail.viewer.destroy(); this.detail.viewer = null; }
        this.detail.vizList = null;
        this.detail.payload = null;
      },

      renderDetailFooter(payload) {
        var r = (payload && payload.response) || {};
        var res = r.result || {};
        if (payload.kind === 'bench') {
          this.el.detailFoot.textContent = 'serial ' + fmtMs(r.serial_s && r.serial_s * 1000) +
            ' · parallel ' + fmtMs(r.parallel_s && r.parallel_s * 1000) +
            ' · ' + (r.speedup != null ? Number(r.speedup).toFixed(2) + '× speedup' : 'timing unavailable');
          return;
        }
        var route = res.best_route || {};
        this.el.detailFoot.textContent = 'routes ' + (res.routes_found != null ? res.routes_found : '—') +
          ' · best ' + (res.best_value != null ? Number(res.best_value).toFixed(3) : '—') +
          ' · ' + fmtMs(r.wall_ms) +
          (r.verify ? ' · verify ' + (r.verify.ok ? 'PASS' : 'FAIL') : '');
      },

      detailHTML(payload) {
        var r = payload.response || {};
        var res = r.result || {};
        var route = res.best_route || {};
        var req = payload.request || {};
        var rules = Array.isArray(route.rules_applied) ? route.rules_applied
          : (typeof route.rules_applied === 'string' ? route.rules_applied.split('→') : []);
        var precs = Array.isArray(route.precursors) ? route.precursors
          : (route.precursors == null ? [] : [route.precursors]);
        var parts = [];
        parts.push('<div class="det-grid">' +
          '<div><span class="det-lab">SMILES</span><code>' + esc(req.smiles || '') + '</code></div>' +
          (req.name ? '<div><span class="det-lab">molecule</span><span>' + esc(req.name) + '</span></div>' : '') +
          '<div><span class="det-lab">budget</span><span>' + (req.time_budget_s != null ? esc(req.time_budget_s) + ' s' : '—') + '</span></div>' +
          '<div><span class="det-lab">verify</span><span>' + (req.verify ? 'on' : 'off') + '</span></div>' +
          '<div><span class="det-lab">node</span><span>' + (r.node != null ? esc(r.node) : '—') + '</span></div>' +
          '<div><span class="det-lab">wall</span><span>' + fmtMs(r.wall_ms) + '</span></div>' +
          '<div><span class="det-lab">updated</span><span>' + esc(payload.at ? new Date(payload.at).toLocaleTimeString() : '—') + '</span></div>' +
        '</div>');

        parts.push('<div class="det-section"><div class="det-h">route</div>');
        if (rules.length) {
          parts.push('<ol class="det-steps">' + rules.map(function (rule, i) {
            return '<li><span>' + (i + 1) + '</span><b>' + esc(rule) + '</b></li>';
          }).join('') + '</ol>');
        } else {
          parts.push('<div class="det-note">No rules applied were reported for this route.</div>');
        }
        parts.push('<div class="det-precs"><span class="det-lab">precursors</span>' +
          (precs.length
            ? precs.map(function (p, i) {
                return '<button class="det-chip" type="button" data-prec-idx="' + i + '" title="Show this precursor in 3D">' + esc(p) + '</button>';
              }).join('')
            : '<span class="det-note">none reported</span>') +
          '</div>');
        parts.push('<div class="det-route-meta">depth ' + (route.depth != null ? esc(route.depth) : '—') +
          ' · cost ' + (route.cost != null ? esc(route.cost) : '—') +
          ' · complete ' + (route.complete == null ? '—' : (route.complete ? 'yes' : 'no')) + '</div>');
        parts.push('</div>');

        parts.push('<div class="det-section"><div class="det-h">facts</div>' +
          '<div class="det-facts">' +
            '<div><span class="det-lab">routes found</span><b>' + (res.routes_found != null ? res.routes_found : '—') + '</b></div>' +
            '<div><span class="det-lab">best value</span><b>' + (res.best_value != null ? Number(res.best_value).toFixed(3) : '—') + '</b></div>' +
            '<div><span class="det-lab">simulations</span><b>' + (res.simulations != null ? res.simulations : '—') + '</b></div>' +
            '<div><span class="det-lab">search time</span><b>' + (res.elapsed_s != null ? Number(res.elapsed_s).toFixed(2) + ' s' : '—') + '</b></div>' +
            '<div><span class="det-lab">verify</span><b>' + (r.verify ? (r.verify.ok ? 'PASS' : 'FAIL') + (r.verify.node ? ' · node ' + r.verify.node : '') : 'not requested') + '</b></div>' +
          '</div></div>');

        parts.push('<div class="det-section"><div class="det-h">3D conformation</div>' +
          '<div data-det-mol><div class="mol-loading">requesting RDKit conformers…</div></div>' +
          '<div class="det-note">Coordinates come from the cluster’s RDKit. Drag to rotate, wheel/pinch to zoom, double-click-free controls keep the page usable.</div>' +
          '</div>');

        parts.push('<details class="det-raw"><summary>Raw response JSON</summary><pre>' +
          esc(JSON.stringify(r, null, 2)) + '</pre></details>');
        return parts.join('');
      },

      benchDetailHTML(payload) {
        var r = payload.response || {};
        var req = payload.request || {};
        return '<div class="det-grid">' +
          '<div><span class="det-lab">SMILES</span><code>' + esc(req.smiles || '') + '</code></div>' +
          '<div><span class="det-lab">searches</span><span>' + (r.n != null ? r.n : '—') + '</span></div>' +
          '<div><span class="det-lab">budget</span><span>' + (req.budget != null ? esc(req.budget) + ' s' : (r.budget_s != null ? esc(r.budget_s) + ' s' : '—')) + '</span></div>' +
          '<div><span class="det-lab">nodes</span><span>' + (r.nodes != null ? r.nodes : '—') + '</span></div>' +
          '<div><span class="det-lab">updated</span><span>' + esc(payload.at ? new Date(payload.at).toLocaleTimeString() : '—') + '</span></div>' +
        '</div>' +
        '<div class="det-section"><div class="det-h">timing</div>' +
          '<div class="bench-big"><span class="bench-num">' + (r.speedup != null ? Number(r.speedup).toFixed(2) : '—') + '×</span>' +
          '<span class="bench-num-unit">speedup</span>' +
          '<span class="bench-sub">serial ' + (r.serial_s != null ? Number(r.serial_s).toFixed(2) + ' s' : '—') +
          ' → parallel ' + (r.parallel_s != null ? Number(r.parallel_s).toFixed(2) + ' s' : '—') +
          ' · ' + (r.n != null ? r.n : '—') + ' searches</span></div>' +
          '<div class="bench-bars">' +
            '<div class="bar-row"><span class="bl">serial</span><div class="bar-track"><div class="bar-fill" style="width:' + (r.serial_s ? (r.serial_s / Math.max(r.serial_s, r.parallel_s, 0.001) * 100).toFixed(1) : '0') + '%"></div></div><span class="bv">' + (r.serial_s != null ? Number(r.serial_s).toFixed(2) + ' s' : '—') + '</span></div>' +
            '<div class="bar-row"><span class="bl">parallel</span><div class="bar-track"><div class="bar-fill par" style="width:' + (r.parallel_s ? (r.parallel_s / Math.max(r.serial_s, r.parallel_s, 0.001) * 100).toFixed(1) : '0') + '%"></div></div><span class="bv">' + (r.parallel_s != null ? Number(r.parallel_s).toFixed(2) + ' s' : '—') + '</span></div>' +
          '</div>' +
          '<div class="retro-facts">' +
            '<div><span class="fl">serial ok</span><b>' + (r.ok_serial != null ? r.ok_serial + '/' + (r.n != null ? r.n : '—') : '—') + '</b></div>' +
            '<div><span class="fl">jobs</span><b>' + (r.n != null ? r.n : '—') + '</b></div>' +
            '<div><span class="fl">nodes</span><b>' + (r.nodes != null ? r.nodes : '—') + '</b></div>' +
          '</div>' +
          '<div class="bench-note">Wall clock on this host — it measures scheduling and contention, not chemistry.</div>' +
        '</div>';
      },

      loadDetailViz() {
        if (!this.detail.payload || this.detail.payload.kind === 'bench') return;
        var slot = this.el.detailBody.querySelector('[data-det-mol]');
        if (!slot) return;
        var items = this.detailMolecules(this.detail.payload);
        if (!items.items.length) {
          slot.innerHTML = '<div class="det-note">No 3D molecule geometry in this result.</div>';
          return;
        }
        slot.innerHTML = '<div class="mol-loading">requesting RDKit conformers…</div>';
        this.api('/viz', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ molecules: items.items })
        }).then(function (data) {
          var list = (data && data.molecules) || [];
          var valid = [];
          list.forEach(function (m) {
            if (m && m.ok && m.viz) valid.push({ name: m.name || 'molecule', smiles: m.smiles || '', viz: m.viz });
          });
          if (!valid.length) {
            var errs = list.filter(function (m) { return m && !m.ok; })
              .map(function (m) { return (m.name || 'molecule') + ': ' + (m.error || 'no geometry'); }).join('; ');
            slot.innerHTML = '<div class="det-error">3D coordinates unavailable.' + (errs ? ' ' + esc(errs) : '') + '</div>';
            return;
          }
          this.detail.vizList = valid;
          this.detail.molIdx = 0;
          this.renderMolSection();
        }.bind(this)).catch(function (err) {
          slot.innerHTML = '<div class="det-error">3D coordinates unavailable: ' + esc(friendly(err)) + '</div>' +
            '<div class="det-note">The detailed data above is still live from the cluster.</div>';
        });
      },

      mountMolViewer(host, viz, opts) {
        if (!host) return null;
        host.innerHTML = '';
        var canvas = document.createElement('canvas');
        canvas.className = 'mol-canvas';
        canvas.setAttribute('aria-label', '3D molecule viewer');
        host.appendChild(canvas);
        var viewer = createMolViewer(canvas, viz, opts || {});
        this.detail.viewer = viewer;
        return viewer;
      },

      renderMolSection() {
        var slot = this.el.detailBody.querySelector('[data-det-mol]');
        if (!slot) return;
        var list = this.detail.vizList || [];
        if (!list.length) {
          slot.innerHTML = '<div class="det-error">No 3D coordinates available.</div>';
          return;
        }
        var m = list[this.detail.molIdx] || list[0];
        this.detail.molIdx = list.indexOf(m);
        var tabs = list.map(function (v, i) {
          return '<button class="mol-tab' + (i === this.detail.molIdx ? ' on' : '') + '" type="button" role="tab" ' +
            'aria-selected="' + (i === this.detail.molIdx) + '" data-mol-tab="' + i + '">' + esc(v.name) + '</button>';
        }, this).join('');
        slot.innerHTML =
          '<div class="mol-tabs" role="tablist" aria-label="Molecules">' + tabs + '</div>' +
          '<div class="mol-stage" data-mol-stage></div>' +
          '<div class="mol-controls">' +
            '<button class="retro-btn tiny" type="button" data-mol-auto aria-pressed="' + (this.detail.auto ? 'true' : 'false') + '">auto-rotate: ' + (this.detail.auto ? 'on' : 'off') + '</button>' +
            '<button class="retro-btn tiny ghost" type="button" data-mol-reset>reset view</button>' +
            '<button class="retro-btn tiny" type="button" data-mol-expand>expand 3D</button>' +
          '</div>' +
          '<div class="mol-legend"><i style="background:#9aa9b5"></i>C <i style="background:#6f9fd8"></i>N ' +
            '<i style="background:#e08a84"></i>O <i style="background:#e0bf62"></i>S ' +
            '<i style="background:#8ad894"></i>halogens <i style="background:#b07ae0"></i>P/Br/I</div>';
        var stage = slot.querySelector('[data-mol-stage]');
        this.mountMolViewer(stage, m.viz, { auto: this.detail.auto, rotY: 0.6, rotX: 0.35 });
      },

      openMolModal(viz, title, meta) {
        if (!viz) return;
        this.detail.modalViz = viz;
        this.detail.modalTitle = title || 'molecule';
        this.detail.modalMeta = meta || '';
        this.el.molModalTitle.textContent = this.detail.modalTitle;
        this.el.molModalMeta.textContent = this.detail.modalMeta;
        this.el.molModalAuto.textContent = 'auto-rotate: on';
        this.el.molModalAuto.setAttribute('aria-pressed', 'true');
        this.el.molModal.hidden = false;
        this.detail.modal = true;
        if (this.detail.modalViewer) { this.detail.modalViewer.destroy(); this.detail.modalViewer = null; }
        this.detail.modalViewer = createMolViewer(this.el.molModalCanvas, viz, { auto: true, rotY: 0.6, rotX: 0.35 });
        var self = this;
        root.requestAnimationFrame(function () {
          if (self.detail.modalViewer) self.detail.modalViewer.redraw();
        });
      },

      closeMolModal() {
        if (!this.detail.modal) return;
        this.detail.modal = false;
        this.el.molModal.hidden = true;
        if (this.detail.modalViewer) { this.detail.modalViewer.destroy(); this.detail.modalViewer = null; }
      },

      toggleMolAuto() {
        var on = this.el.molModalAuto.getAttribute('aria-pressed') !== 'true';
        if (this.detail.modalViewer) this.detail.modalViewer.setAuto(on);
        this.el.molModalAuto.textContent = 'auto-rotate: ' + (on ? 'on' : 'off');
        this.el.molModalAuto.setAttribute('aria-pressed', String(on));
      },

      resetMolModal() {
        if (this.detail.modalViewer) this.detail.modalViewer.reset();
      },

      /* ---------------- constellation ---------------- */

      openMap() {
        if (!this.el.map) return;
        this.map.open = true;
        this.el.map.hidden = false;
        this.el.root.classList.add('map-open');
        this.map.lastStatus = this.st;
        this.map.lastStatusAt = Date.now();
        this.el.mapAuto.textContent = 'auto-rotate: ' + (this.map.auto ? 'on' : 'off');
        this.el.mapAuto.setAttribute('aria-pressed', String(this.map.auto));
        this.mapLoop();
        if (this.map.ro) this.map.ro.disconnect();
        if (root.ResizeObserver) {
          this.map.ro = new root.ResizeObserver(function () {
            if (self.map.open) self.drawMap();
          });
          this.map.ro.observe(this.el.mapCanvas.parentElement);
        }
        requestAnimationFrame(function () { if (self.map.open) self.drawMap(); });
        setTimeout(function () { if (self.map.open) self.drawMap(); }, 60);
        this.renderMapDetail();
      },

      closeMap() {
        if (!this.map.open) return;
        this.map.open = false;
        this.el.map.hidden = true;
        this.el.root.classList.remove('map-open');
        if (this.map.raf) root.cancelAnimationFrame(this.map.raf);
        this.map.raf = 0;
        if (this.map.ro) { this.map.ro.disconnect(); this.map.ro = null; }
      },

      toggleMapAuto() {
        this.map.auto = !this.map.auto;
        this.el.mapAuto.textContent = 'auto-rotate: ' + (this.map.auto ? 'on' : 'off');
        this.el.mapAuto.setAttribute('aria-pressed', String(this.map.auto));
        if (this.map.open) this.drawMap();
      },

      resetMap() {
        this.map.rotY = -0.7;
        this.map.rotX = 0.32;
        this.map.zoom = 1;
        this.map.pulses = [];
        if (this.map.open) this.drawMap();
      },

      mapLoop() {
        if (!this.map.open) return;
        var self = this;
        this.map.raf = root.requestAnimationFrame(function () { self.mapLoop(); });
        if (document.hidden) return;
        if (this.map.auto && !this.map.dragging) this.map.rotY += 0.003;
        this.drawMap();
      },

      mapPoint(e) {
        var rect = this.el.mapCanvas.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
      },

      mapDown(e) {
        if (!this.map.open) return;
        this.el.mapCanvas.setPointerCapture(e.pointerId);
        this.map.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.map.pointers.size === 1) {
          this.map.dragging = true;
          this.map.lastX = e.clientX;
          this.map.lastY = e.clientY;
          this.map.moved = 0;
        } else if (this.map.pointers.size === 2) {
          var arr = Array.from(this.map.pointers.values());
          this.map.pinch = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
          this.map.dragging = false;
        }
      },

      mapMove(e) {
        if (!this.map.open || !this.map.pointers.has(e.pointerId)) return;
        this.map.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.map.pointers.size === 2) {
          var arr = Array.from(this.map.pointers.values());
          var d = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
          if (this.map.pinch > 0) this.map.zoom = clamp(this.map.zoom * (this.map.pinch / Math.max(1, d)), 0.35, 3.5);
          this.map.pinch = d;
          this.drawMap();
          return;
        }
        if (this.map.dragging) {
          var dx = e.clientX - this.map.lastX;
          var dy = e.clientY - this.map.lastY;
          this.map.lastX = e.clientX;
          this.map.lastY = e.clientY;
          this.map.moved += Math.abs(dx) + Math.abs(dy);
          this.map.rotY += dx * 0.01;
          this.map.rotX = clamp(this.map.rotX + dy * 0.01, -1.35, 1.35);
          this.drawMap();
        }
      },

      mapUp(e) {
        if (!this.map.open) return;
        this.map.pointers.delete(e.pointerId);
        if (this.map.pointers.size === 0) {
          this.map.dragging = false;
          this.map.pinch = 0;
        } else if (this.map.pointers.size === 1) {
          var rem = Array.from(this.map.pointers.values())[0];
          this.map.lastX = rem.x;
          this.map.lastY = rem.y;
          this.map.dragging = true;
        }
      },

      mapZoom(e) {
        if (!this.map.open) return;
        e.preventDefault();
        this.map.zoom = clamp(this.map.zoom * Math.exp(-e.deltaY * 0.0015), 0.35, 3.5);
        this.drawMap();
      },

      mapHit(p) {
        for (var i = this.map.hits.length - 1; i >= 0; i--) {
          var h = this.map.hits[i];
          if (Math.hypot(p.x - h.x, p.y - h.y) <= h.r + 4) return h;
        }
        return null;
      },

      renderMapDetail() {
        if (!this.el.mapDetail) return;
        var nodes = (this.st && this.st.nodes) ? this.st.nodes : [];
        var sel = this.map.selected;
        if (!sel || !nodes.length) {
          this.el.mapSelected.textContent = '—';
          this.el.mapDetail.innerHTML = '<div class="retro-empty"><div class="re-title">Select a worker</div>' +
            '<div class="re-text">Click any node in the constellation to see its jobs, routes and last result.</div></div>';
          return;
        }
        var node = null;
        for (var i = 0; i < nodes.length; i++) if (nodes[i].idx === sel.idx) { node = nodes[i]; break; }
        if (!node) {
          this.el.mapSelected.textContent = '—';
          this.el.mapDetail.innerHTML = '<div class="retro-empty"><div class="re-title">Worker gone</div>' +
            '<div class="re-text">That worker is no longer in /status.</div></div>';
          return;
        }
        this.el.mapSelected.textContent = 'worker ' + node.idx;
        var hist = (this.hist[node.idx] || []).slice(-24);
        this.el.mapDetail.innerHTML =
          '<div class="md-grid">' +
            '<div><span class="det-lab">jobs</span><b>' + (node.jobs || 0) + '</b></div>' +
            '<div><span class="det-lab">routes</span><b>' + (node.routes || 0) + '</b></div>' +
            '<div><span class="det-lab">last job</span><b>' + (node.last_ms ? Math.round(node.last_ms) + ' ms' : '—') + '</b></div>' +
            '<div><span class="det-lab">pid</span><b>' + (node.pid != null ? esc(node.pid) : '—') + '</b></div>' +
            '<div><span class="det-lab">state</span><b>' + (node.busy ? 'busy' : 'idle') + '</b></div>' +
            '<div><span class="det-lab">index</span><b>' + esc(node.idx) + '</b></div>' +
          '</div>' +
          '<div class="md-section"><div class="det-lab">load · last 24 samples</div>' +
            '<div class="md-spark">' + sparkSVG(hist) + '</div></div>' +
          '<div class="md-section"><div class="det-lab">per-job detail</div>' +
            '<div class="det-note">/status reports counts and the last job latency, not per-job rows. ' +
            'Use a solve detail for a full route with precursors and verify data.</div></div>' +
          '<div class="md-section"><div class="det-lab">last heartbeat</div>' +
            '<div class="det-note">' + (this.map.lastStatusAt ? new Date(this.map.lastStatusAt).toLocaleTimeString() : '—') +
            (this.online ? ' · live' : ' · stale') + '</div></div>';
        this.el.mapFoot.textContent = 'positions are schematic · jobs/routes/pids from /status · ' +
          (this.online ? 'live' : 'stale');
      },

      drawMap() {
        if (!this.el.map || !this.el.mapCanvas) return;
        var canvas = this.el.mapCanvas;
        var ctx = canvas.getContext('2d');
        var host = canvas.parentElement;
        var w = host.clientWidth, h = host.clientHeight;
        if (w < 1 || h < 1) return;
        var dpr = Math.min(2, root.devicePixelRatio || 1);
        if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
          canvas.width = Math.round(w * dpr);
          canvas.height = Math.round(h * dpr);
        }
        this.map.w = w; this.map.h = h; this.map.dpr = dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        this.map.hits = [];
        var nodes = (this.st && this.st.nodes) ? this.st.nodes.slice() : [];
        if (!nodes.length) {
          this.map.hits = [];
          ctx.fillStyle = '#8fa7b8';
          ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.fillText('waiting for cluster workers…', w / 2, h / 2);
          this.el.mapState.textContent = 'connecting…';
          this.el.mapState.className = 'retro-pill warn';
          this.el.mapBadge.textContent = 'waiting /status';
          return;
        }
        var n = nodes.length;
        var cx = w / 2, cy = h / 2;
        var R = Math.min(w, h) * 0.30 * this.map.zoom;
        var unit = Math.min(w, h) * 0.52 / Math.max(1, R * 1.4);
        var nodes3D = nodes.map(function (node, i) {
          var ang = (i / n) * Math.PI * 2 - Math.PI / 2;
          var y = (i % 2 ? 1 : -1) * Math.min(18, R * 0.12);
          return { node: node, x: Math.cos(ang) * R, y: y, z: Math.sin(ang) * R, ang: ang };
        });
        function project(p) {
          var cyr = Math.cos(this.map.rotY), syr = Math.sin(this.map.rotY);
          var cxr = Math.cos(this.map.rotX), sxr = Math.sin(this.map.rotX);
          var x1 = p.x * cyr + p.z * syr;
          var z1 = -p.x * syr + p.z * cyr;
          var y1 = p.y;
          var y2 = y1 * cxr - z1 * sxr;
          var z2 = y1 * sxr + z1 * cxr;
          var persp = 1000 / (1000 + z2 * unit * 2);
          return {
            x: cx + x1 * unit * persp * this.map.zoom,
            y: cy - y2 * unit * persp * this.map.zoom,
            z: z2
          };
        }
        var hub = project.call(this, { x: 0, y: 0, z: 0 });

        // orbit ring
        ctx.beginPath();
        for (var k = 0; k <= 64; k++) {
          var a = (k / 64) * Math.PI * 2;
          var p = project.call(this, { x: Math.cos(a) * R, y: 0, z: Math.sin(a) * R });
          if (k === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.closePath();
        ctx.strokeStyle = 'rgba(121, 192, 255, 0.16)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // hub
        var pulse = 0.5 + 0.5 * Math.sin(root.performance.now() / 900);
        ctx.beginPath();
        ctx.arc(hub.x, hub.y, 13 + pulse * 5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(121, 192, 255, ' + (0.15 + pulse * 0.25) + ')';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(hub.x, hub.y, 12, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(121, 192, 255, 0.14)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(121, 192, 255, 0.75)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = 'rgba(220, 238, 250, 0.9)';
        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.fillText('LIBRARY', hub.x, hub.y + 3);
        ctx.fillStyle = 'rgba(150, 180, 200, 0.75)';
        ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillText('templates', hub.x, hub.y + 15);

        // edges
        nodes3D.forEach(function (d) {
          var p = project.call(this, d);
          var alpha = 0.18 + Math.min(0.45, (d.node.jobs || 0) / 220);
          ctx.beginPath();
          ctx.moveTo(hub.x, hub.y);
          ctx.lineTo(p.x, p.y);
          ctx.strokeStyle = 'rgba(121, 192, 255, ' + alpha + ')';
          ctx.lineWidth = d.node.busy ? 1.6 : 1;
          ctx.stroke();
        }, this);

        // pulses
        var now = root.performance.now();
        this.map.pulses = this.map.pulses.filter(function (p) { return now - p.t0 < p.dur; });
        this.map.pulses.forEach(function (p) {
          var t = (now - p.t0) / p.dur;
          var target = null;
          for (var q = 0; q < nodes3D.length; q++) {
            if (nodes3D[q].node.idx === p.nodeIdx) { target = nodes3D[q]; break; }
          }
          if (!target) return;
          var np = project.call(this, {
            x: target.x * t, y: target.y * t, z: target.z * t
          });
          ctx.beginPath();
          ctx.arc(np.x, np.y, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(126, 231, 135, ' + (1 - t) + ')';
          ctx.shadowColor = 'rgba(126, 231, 135, 0.9)';
          ctx.shadowBlur = 10;
          ctx.fill();
          ctx.shadowBlur = 0;
        }, this);

        // nodes far to near
        var drawn = nodes3D.map(function (d) { return { d: d, p: project.call(this, d) }; }, this)
          .sort(function (a, b) { return a.p.z - b.p.z; });
        drawn.forEach(function (item) {
          var d = item.d, p = item.p, node = d.node;
          var radius = 4 + Math.min(8, (node.jobs || 0) / 45);
          var selected = this.map.selected && this.map.selected.idx === node.idx;
          ctx.beginPath();
          ctx.arc(p.x, p.y, radius + 7, 0, Math.PI * 2);
          ctx.fillStyle = node.busy ? 'rgba(255, 209, 102, 0.12)' : 'rgba(121, 192, 255, 0.10)';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
          ctx.fillStyle = node.busy ? '#e0b35a' : '#7ad7c4';
          ctx.fill();
          ctx.lineWidth = selected ? 2 : 1;
          ctx.strokeStyle = selected ? '#ffffff' : 'rgba(3, 10, 14, 0.8)';
          ctx.stroke();
          if (selected) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, radius + 10, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
            ctx.stroke();
          }
          ctx.fillStyle = node.busy ? '#ffd79a' : 'rgba(210, 230, 242, 0.9)';
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.fillText(String(node.idx), p.x, p.y - radius - 6);
          this.map.hits.push({ x: p.x, y: p.y, r: radius + 10, idx: node.idx });
        }, this);

        // status badge / state
        var age = this.map.lastStatusAt ? Math.round((Date.now() - this.map.lastStatusAt) / 1000) : null;
        this.el.mapState.textContent = this.online ? ('live · ' + n + ' workers') : 'offline';
        this.el.mapState.className = 'retro-pill ' + (this.online ? 'ok' : 'bad');
        this.el.mapBadge.textContent = this.online ? ('live · ' + (age == null ? '—' : age + 's ago')) : 'offline';
        this.el.mapBadge.className = 'retro-map-badge ' + (this.online ? 'ok' : 'bad');
      },

      addMapPulse(node) {
        if (!this.map.open || !node) return;
        this.map.pulses.push({ nodeIdx: node.idx, t0: root.performance.now(), dur: 1400 });
      },

      /* ---------------- copy / export ---------------- */

      copyResult() {
        if (!this.lastPayload) return;
        var text = JSON.stringify(this.lastPayload, null, 2);
        var done = function () {
          this.el.copy.textContent = '⧉ Copied';
          setTimeout(function () { this.el.copy.textContent = '⧉ Copy route JSON'; }.bind(this), 1200);
        }.bind(this);
        if (root.navigator && root.navigator.clipboard && root.navigator.clipboard.writeText) {
          root.navigator.clipboard.writeText(text).then(done).catch(function () { selfFallbackCopy(text, done); });
        } else selfFallbackCopy(text, done);
        this.log('copied route JSON to clipboard', 'dim');
      },

      exportResult() {
        if (!this.lastPayload) return;
        var blob = new Blob([JSON.stringify(this.lastPayload, null, 2)], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'retro-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
        this.log('exported ' + a.download, 'ok');
      },

      destroy() {
        this.alive = false;
        if (this.timer) clearInterval(this.timer);
        if (this.elapsedTimer) clearInterval(this.elapsedTimer);
        if (this.map && this.map.open && this.map.raf) root.cancelAnimationFrame(this.map.raf);
        if (this.detail) {
          if (this.detail.viewer) this.detail.viewer.destroy();
          if (this.detail.modalViewer) this.detail.modalViewer.destroy();
        }
      }
    };

    function selfFallbackCopy(text, done) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { root.document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
      document.body.removeChild(ta);
    }

    return app;
  }

  root.makeRetroApp = makeRetroApp;
})(window);