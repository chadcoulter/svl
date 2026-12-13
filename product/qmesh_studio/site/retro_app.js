/* QMinSky Retro Cluster — the qdozer workhorse as an OS app.
 *
 * The heavy lifting is a host-side fork pool (cluster/qdozer_cluster.py): it
 * loads the qdozer template library once, forks N worker processes, and takes
 * solvers over HTTP.  This window is the control plane: node telemetry, a
 * single-molecule solve, a portfolio solve across nodes, a demo batch and a
 * measured serial-vs-parallel benchmark.  Every solve drops a receipt into the
 * audit ledger, so a route found here is auditable later.
 *
 * If the cluster is not running the app says so and keeps polling; nothing
 * here pretends to compute retrosynthesis in the browser.
 */
(function (root) {
  if (root.makeRetroApp) return;

  var BASE = null;              // '/qdz' through the proxy, or the direct origin
  var POLL = 2000;
  var DEMO = [
    { name: 'aspirin', smiles: 'CC(=O)Oc1ccccc1C(=O)O' },
    { name: 'benzamide', smiles: 'NC(=O)c1ccccc1' },
    { name: 'benzyl acetate', smiles: 'CC(=O)OCc1ccccc1' },
    { name: 'phenol', smiles: 'Oc1ccccc1' },
    { name: 'ethyl benzoate', smiles: 'CCOC(=O)c1ccccc1' },
    { name: 'salicylic acid', smiles: 'O=C(O)c1ccccc1O' }
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function makeRetroApp() {
    var app = {
      label: 'Retro Cluster', icon: '⚗', defaultWidth: 940, defaultHeight: 620, baseMem: 4096,

      mount(body) {
        // static markup only
        body.innerHTML =
          '<div class="retro-app">' +
            '<div class="app-head retro-head">' +
              '<div><div class="app-title">Retro Cluster</div>' +
              '<div class="app-sub">qdozer 2.1.0 · 350k templates · real worker processes</div></div>' +
              '<div class="row"><span class="pill-soft" data-state>checking…</span>' +
              '<button class="btn ghost" data-refresh type="button">Refresh</button></div>' +
            '</div>' +
            '<div class="retro-controls">' +
              '<select class="retro-select" data-preset aria-label="demo molecule"></select>' +
              '<input class="retro-input" data-smiles spellcheck="false" placeholder="SMILES" aria-label="SMILES" />' +
              '<label class="retro-check"><input type="checkbox" data-verify checked /> verify</label>' +
              '<button class="btn" data-solve type="button">Solve</button>' +
              '<button class="btn ghost" data-batch type="button">Batch 6</button>' +
              '<button class="btn ghost" data-bench type="button">Bench ×4</button>' +
            '</div>' +
            '<div class="retro-nodes" data-nodes></div>' +
            '<div class="retro-body">' +
              '<div class="retro-panel"><div class="retro-label">route</div><div class="retro-route" data-route>no route yet</div></div>' +
              '<div class="retro-panel"><div class="retro-label">log</div><div class="retro-log" data-log></div></div>' +
            '</div>' +
          '</div>';

        this.el = {
          state: body.querySelector('[data-state]'),
          preset: body.querySelector('[data-preset]'),
          smiles: body.querySelector('[data-smiles]'),
          verify: body.querySelector('[data-verify]'),
          nodes: body.querySelector('[data-nodes]'),
          route: body.querySelector('[data-route]'),
          log: body.querySelector('[data-log]')
        };
        this.alive = true;
        this.busy = false;

        var self = this;
        DEMO.forEach(function (m) {
          var o = document.createElement('option');
          o.value = m.smiles;
          o.textContent = m.name;
          self.el.preset.appendChild(o);
        });
        this.el.smiles.value = DEMO[0].smiles;
        this.el.preset.addEventListener('change', function () { self.el.smiles.value = self.el.preset.value; });
        body.addEventListener('click', function (e) {
          if (e.target.closest('[data-solve]')) self.solve();
          if (e.target.closest('[data-batch]')) self.batch();
          if (e.target.closest('[data-bench]')) self.bench();
          if (e.target.closest('[data-refresh]')) self.poll();
        });
        this.log('waiting for the qdozer cluster…', 'dim');
        this.poll();
        this.timer = setInterval(function () { self.poll(); }, POLL);
      },

      api(path, opts) {
        var self = this;
        // GET status is polled: a service worker or HTTP cache must never
        // freeze node telemetry, so every GET carries a unique marker.
        if (!opts || !opts.method || opts.method === 'GET') {
          path += (path.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now();
        }
        var bases = BASE ? [BASE] : ['/qdz', 'http://127.0.0.1:8791'];
        function tryAt(i) {
          var url = bases[i] + path;
          return fetch(url, Object.assign({ cache: 'no-store' }, opts || {})).then(function (r) {
            if (!r.ok && i + 1 < bases.length) throw new Error('bad status ' + r.status);
            return r.json().then(function (j) { BASE = bases[i]; return j; });
          }).catch(function (err) {
            if (i + 1 < bases.length) return tryAt(i + 1);
            throw err;
          });
        }
        return tryAt(0);
      },

      log(text, cls) {
        if (!this.el.log) return;
        var row = document.createElement('div');
        row.className = 'retro-log-row' + (cls ? ' ' + cls : '');
        var t = new Date().toLocaleTimeString();
        row.textContent = t + '  ' + text;
        this.el.log.appendChild(row);
        while (this.el.log.children.length > 120) this.el.log.removeChild(this.el.log.firstChild);
        this.el.log.scrollTop = this.el.log.scrollHeight;
      },

      poll() {
        var self = this;
        if (!this.alive) return;
        this.api('/status').then(function (st) {
          self.status = st;
          var ready = st.state === 'ready';
          self.el.state.textContent = ready ? ('ready · ' + st.templates.toLocaleString() + ' templates')
            : (st.state + (st.load_s ? ' ' + st.load_s + 's' : ''));
          self.el.state.className = 'pill-soft ' + (ready ? 'ok' : 'warn');
          self.renderNodes(st);
        }).catch(function () {
          self.status = null;
          self.el.state.textContent = 'offline';
          self.el.state.className = 'pill-soft bad';
          self.el.nodes.innerHTML = '<div class="retro-offline">cluster offline — start it with ' +
            '<code>make qdozer</code> (or <code>python cluster/qdozer_cluster.py</code>), ' +
            'served through <code>make serve</code>.</div>';
        });
      },

      renderNodes(st) {
        var rows = (st.nodes || []).map(function (n) {
          return '<tr><td>' + n.idx + '</td><td>' + n.pid + '</td><td>' + n.jobs +
            '</td><td>' + n.routes + '</td><td>' + (n.last_ms || '—') + ' ms</td>' +
            '<td>' + (n.busy ? '<span class="retro-busy">busy</span>' : 'idle') + '</td></tr>';
        }).join('');
        this.el.nodes.innerHTML =
          '<table class="retro-table"><thead><tr><th>node</th><th>pid</th><th>jobs</th>' +
          '<th>routes</th><th>last</th><th>state</th></tr></thead><tbody>' + rows + '</tbody></table>' +
          '<div class="retro-meta">queue ' + (st.queue || 0) + ' · done ' + (st.jobs_done || 0) +
          (st.jobs_failed ? ' · failed ' + st.jobs_failed : '') +
          ' · rss ' + (st.rss_mb || '—') + ' MB · ' + (st.cores || '?') + ' cores</div>';
      },

      receipt(action, meta, inputs, outputs) {
        try {
          if (root.QMSAudit && QMSAudit.append) QMSAudit.append(action, meta || {}, inputs || [], outputs || []);
        } catch (e) { /* audit must not break the app */ }
      },

      solve() {
        var smiles = (this.el.smiles.value || '').trim();
        if (!smiles || this.busy) return;
        var self = this;
        var verify = !!this.el.verify.checked;
        this.busy = true;
        this.log('solve ' + smiles + (verify ? ' (verify on)' : ''), 'ok');
        this.api('/solve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ smiles: smiles, time_budget_s: 8, verify: verify })
        }).then(function (r) {
          self.showRoute(r);
          self.receipt('qdozer.solve', { ok: !!r.ok, node: r.node, wall_ms: r.wall_ms, verify: r.verify ? r.verify.ok : null },
            [{ smiles: smiles }], [{ routes_found: r.result ? r.result.routes_found : 0 }]);
          self.log('done on node ' + r.node + ' in ' + r.wall_ms + ' ms' +
            (r.verify ? ' · verify ' + (r.verify.ok ? 'PASS (node ' + r.verify.node + ')' : 'FAIL') : ''), r.ok ? 'ok' : 'err');
        }).catch(function (e) {
          self.log('solve failed: ' + (e && e.message || e), 'err');
          self.el.route.textContent = 'cluster unavailable';
        }).then(function () { self.busy = false; self.poll(); });
      },

      showRoute(r) {
        if (!r || !r.ok || !r.result) {
          this.el.route.innerHTML = '<div class="retro-err">' + esc((r && r.error) || 'no route found') + '</div>';
          return;
        }
        var res = r.result;
        var route = res.best_route || {};
        var pre = (route.precursors || []).map(function (p) {
          return '<code>' + esc(p) + '</code>';
        }).join(' + ');
        this.el.route.innerHTML =
          '<div class="retro-target">' + esc(res.target) + '</div>' +
          '<div class="retro-arrow">↓ ' + ((route.rules_applied || []).length) + ' steps</div>' +
          '<div class="retro-prec">' + (pre || '<span class="dim">no precursors</span>') + '</div>' +
          '<div class="retro-facts">' +
            '<span>rules: ' + esc((route.rules_applied || []).join(' → ') || '—') + '</span>' +
            '<span>routes ' + (res.routes_found || 0) + '</span>' +
            '<span>value ' + (res.best_value != null ? Number(res.best_value).toFixed(3) : '—') + '</span>' +
            '<span>sims ' + (res.simulations || 0) + '</span>' +
            '<span>' + (res.elapsed_s || 0) + ' s</span>' +
            (r.verify ? '<span class="' + (r.verify.ok ? 'ok' : 'err') + '">verify ' + (r.verify.ok ? 'PASS' : 'FAIL') + '</span>' : '') +
          '</div>';
      },

      batch() {
        if (this.busy) return;
        var self = this;
        this.busy = true;
        this.log('batch: ' + DEMO.length + ' molecules across the pool', 'ok');
        this.api('/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ smiles: DEMO, budget_s: 8, verify: false })
        }).then(function (r) {
          var ok = (r.results || []).filter(function (x) { return x.ok; }).length;
          self.log('batch ' + ok + '/' + r.n + ' solved in ' + r.wall_ms + ' ms', 'ok');
          var lines = (r.results || []).map(function (x) {
            var route = (x.result && x.result.best_route) || {};
            return '<div class="retro-rowline"><b>' + esc(x.name) + '</b> · node ' + x.node + ' · ' +
              (x.ok ? esc((route.rules_applied || []).join(' → ')) : 'no route') + '</div>';
          }).join('');
          self.el.route.innerHTML = '<div class="retro-target">batch · ' + ok + '/' + r.n + ' solved</div>' + lines;
          self.receipt('qdozer.batch', { n: r.n, ok: ok, wall_ms: r.wall_ms }, [], [{ solved: ok }]);
        }).catch(function (e) { self.log('batch failed: ' + (e && e.message || e), 'err'); })
          .then(function () { self.busy = false; self.poll(); });
      },

      bench() {
        if (this.busy) return;
        var self = this;
        this.busy = true;
        this.log('bench: 4 searches serial vs 4 across nodes', 'ok');
        this.api('/bench', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ n: 4, budget: 6, smiles: this.el.smiles.value.trim() || DEMO[0].smiles })
        }).then(function (r) {
          self.log('serial ' + r.serial_s + ' s · parallel ' + r.parallel_s + ' s · ' + r.speedup + '×',
            r.speedup >= 2 ? 'ok' : 'dim');
          self.el.route.innerHTML = '<div class="retro-target">benchmark</div>' +
            '<div class="retro-facts"><span>jobs 4</span><span>serial ' + r.serial_s + ' s</span>' +
            '<span>parallel ' + r.parallel_s + ' s</span><span class="' + (r.speedup >= 2 ? 'ok' : '') + '">' +
            r.speedup + '× speedup</span><span>nodes ' + r.nodes + '</span></div>' +
            '<div class="dim">same molecule, same budget, one worker vs the whole pool</div>';
          self.receipt('qdozer.bench', { n: r.n, serial_s: r.serial_s, parallel_s: r.parallel_s },
            [], [{ speedup: r.speedup }]);
        }).catch(function (e) { self.log('bench failed: ' + (e && e.message || e), 'err'); })
          .then(function () { self.busy = false; self.poll(); });
      },

      destroy() {
        this.alive = false;
        if (this.timer) clearInterval(this.timer);
      }
    };
    return app;
  }

  root.makeRetroApp = makeRetroApp;
})(window);
