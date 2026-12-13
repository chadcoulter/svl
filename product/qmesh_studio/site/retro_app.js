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
          foot: body.querySelector('[data-foot-meta]')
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
          if (e.target.closest('[data-copy]')) { self.copyResult(); return; }
          if (e.target.closest('[data-export]')) { self.exportResult(); return; }
          if (e.target.closest('[data-retry]')) { self.retry(); return; }
        });
        this.el.recent.addEventListener('click', function (e) {
          var item = e.target.closest('[data-recent-idx]');
          if (!item) return;
          var h = self.history[Number(item.getAttribute('data-recent-idx'))];
          if (!h) return;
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
            if (j && j.ok === false) throw new Error('cluster offline: ' + (j.error || 'unavailable'));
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
          html += '<button class="retro-recent-item" type="button" data-recent-idx="' + i + '" title="Load this input">' +
            esc(label) + '<span class="st ' + (h.ok ? 'ok' : 'bad') + '">' + (h.ok ? 'ok' : 'fail') + '</span></button>';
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
          self.el.banner.hidden = true;
          self.renderStatus(st);
          self.renderNodes(st);
          self.renderTotals(st);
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
          body: JSON.stringify({ smiles: smiles, time_budget_s: budget, verify: verify })
        }).then(function (r) {
          self.lastRetry = function () { self.runSolve(smiles, verify, budget); };
          if (r && r.ok && r.result) {
            self.finishRun();
            self.showRoute(r, { kind: 'solve', smiles: smiles, verify: verify, budget: budget });
            self.pushHistory({ type: 'solve', smiles: smiles, ok: true, ms: r.wall_ms });
            self.receipt('qdozer.solve',
              { ok: true, node: r.node, wall_ms: r.wall_ms, verify: r.verify ? r.verify.ok : null },
              [{ smiles: smiles }], [{ routes_found: r.result.routes_found }]);
            self.log('done on node ' + r.node + ' in ' + fmtMs(r.wall_ms) +
              (r.verify ? ' · verify ' + (r.verify.ok ? 'PASS (node ' + r.verify.node + ')' : 'FAIL') : ''), 'ok');
          } else {
            var msg = (r && r.error) || 'no route found';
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
        var ok = rows.filter(function (r) { return r.ok; }).length;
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
            '<td><span class="pf-state">' + pill + '</span></td>' +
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
            '<button class="retro-btn" type="button" data-copy>⧉ Copy benchmark JSON</button>' +
            '<button class="retro-btn ghost" type="button" data-export>⇩ Export JSON</button>' +
          '</div>';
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