/* ================================================================
   QMinSky Audit Ledger app — viewer, independent verifier, drills, anchor.

   The ledger lives in audit_core.js.  This app renders it, re-reads
   bound files, and runs tamper drills on clones.  It never edits the
   live log during a drill.
   ================================================================ */
(function () {
  if (window.makeAuditApp) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(h, n) { return h ? String(h).slice(0, n || 16) + '…' : '—'; }

  // Host calls carry the QMS auth token when one is available (the HttpOnly
  // cookie covers the common case) and turn 401/403/429 into a readable reason.
  function hostFetch(url, opts) {
    return (window.QMSAUTH && window.QMSAUTH.fetch) ? window.QMSAUTH.fetch(url, opts) : fetch(url, opts);
  }
  function hostWhy(resp, text) {
    return (window.QMSAUTH && window.QMSAUTH.describe) ? window.QMSAUTH.describe(resp, text) : 'HTTP ' + resp.status;
  }
  function failed(r) {
    return r.text().then(function (t) { throw new Error(hostWhy(r, t)); });
  }
  function when(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? iso : d.toLocaleTimeString();
  }
  function fmtBytes(n) {
    if (n == null) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }

  function makeAuditApp(opts) {
    opts = opts || {};
    var app = {
      label: 'Audit Ledger',
      icon: '◈',
      defaultWidth: 1180,
      defaultHeight: 820,
      baseMem: 2048,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.body = body;
        this.selected = null;
        this.clearArmed = false;
        this.lastVerify = null;

        /* Static markup only; every dynamic value below is passed through esc(). */
        body.innerHTML = '<div class="audit-app">' +
          '<div class="app-head">' +
            '<div><div class="app-title">Audit Ledger</div><div class="app-sub">append-only receipts · hash chain · independent verifier · file bindings</div></div>' +
            '<div class="row">' +
              '<span class="pill-soft" data-status>loading…</span>' +
              '<button class="btn" data-act="refresh">Refresh</button>' +
              '<button class="btn primary" data-act="verify">Verify</button>' +
              '<button class="btn" data-act="pin">Pin head</button>' +
              '<button class="btn" data-act="verify-pinned">Verify pinned</button>' +
              '<button class="btn" data-act="pin-host">Pin host</button>' +
              '<button class="btn" data-act="verify-host">Verify host</button>' +
              '<button class="btn" data-act="export">Export</button>' +
              '<button class="btn danger" data-act="clear">Clear</button>' +
            '</div>' +
          '</div>' +
          '<div class="app-pad">' +
            '<div class="audit-banner" data-banner>Audit core not loaded.</div>' +

            '<div class="audit-grid">' +
              '<div class="audit-panel">' +
                '<div class="panel-title">Receipts <span class="audit-count" data-count></span></div>' +
                '<div class="audit-table-wrap"><table class="audit-table">' +
                  '<thead><tr><th>#</th><th>time</th><th>action</th><th>process</th><th>outputs</th><th>hash</th></tr></thead>' +
                  '<tbody data-rows></tbody>' +
                '</table></div>' +
                '<div class="app-hint" data-countnote></div>' +
              '</div>' +
              '<div class="audit-panel">' +
                '<div class="panel-title">Receipt detail</div>' +
                '<pre class="audit-pre" data-detail>Select a receipt.</pre>' +
                '<div data-bindings class="audit-bindings"></div>' +
              '</div>' +
            '</div>' +

            '<div class="audit-panel">' +
              '<div class="panel-title">Tamper drills <span class="app-hint">each drill clones the log; the live log is not modified</span></div>' +
              '<div class="row">' +
                '<select class="input sm" data-drill>' +
                  '<option value="edit-output">edit an output hash</option>' +
                  '<option value="edit-meta">edit an action/meta</option>' +
                  '<option value="drop-entry">drop a middle entry</option>' +
                  '<option value="replay">replay the last receipt</option>' +
                  '<option value="modify-file">modify a bound file</option>' +
                  '<option value="truncate">truncate + external head anchor</option>' +
                '</select>' +
                '<button class="btn primary" data-act="drill">Run drill</button>' +
              '</div>' +
              '<div class="audit-result" data-drill-result>No drill run.</div>' +
            '</div>' +

            '<div class="audit-panel">' +
              '<div class="panel-title">Session proof <span class="app-hint">host-signed · verifies offline</span></div>' +
              '<div class="app-hint">Wraps the whole ledger and the SHA-256 of every served asset into one .qmp file. The host signs it with a key that lives outside this page, so the page cannot mint a proof by itself. Check it anywhere with <span class="audit-mono">tools/verify_session.py</span>.</div>' +
              '<div class="row"><button class="btn primary" data-act="proof">Create proof + download</button></div>' +
              '<div class="audit-result" data-proof-result>No proof yet.</div>' +
            '</div>' +

            '<div class="audit-panel">' +
              '<div class="panel-title">Anchor / tail truncation</div>' +
              '<div class="app-hint">A log alone cannot detect a trimmed tail. Pin the current count/head to <span class="audit-mono">/tmp/audit_head.json</span>, then “Verify pinned” fails if the log is shortened or the head changes. “Pin host” also writes the head to the host-side /anchors log, which survives the browser profile; “Verify host” checks against it.</div>' +
              '<div class="audit-mono" data-anchor>No pin.</div>' +
            '</div>' +
          '</div>' +
        '</div>';

        this.el = {
          status: body.querySelector('[data-status]'),
          banner: body.querySelector('[data-banner]'),
          rows: body.querySelector('[data-rows]'),
          count: body.querySelector('[data-count]'),
          countnote: body.querySelector('[data-countnote]'),
          detail: body.querySelector('[data-detail]'),
          bindings: body.querySelector('[data-bindings]'),
          drill: body.querySelector('[data-drill]'),
          drillResult: body.querySelector('[data-drill-result]'),
          proofResult: body.querySelector('[data-proof-result]'),
          anchor: body.querySelector('[data-anchor]')
        };

        body.addEventListener('click', function (e) {
          var b = e.target.closest('[data-act]');
          if (b) self.handleAction(b.dataset.act);
          var row = e.target.closest('[data-seq]');
          if (row) {
            self.selected = Number(row.dataset.seq);
            self.render();
          }
        });
        body.addEventListener('change', function (e) {
          if (e.target && e.target.matches('[data-drill]')) self.renderDrillHint();
        });

        this.render();

        if (win) win.onFocus = () => this.render();
      },

      destroy: function () {
        this.body = null;
        this.el = null;
      },

      handleAction: function (act) {
        if (act === 'refresh') { this.clearArmed = false; this.renderClearButton(); this.render(); return; }
        if (act === 'verify') { this.verifyLive(false); return; }
        if (act === 'pin') { this.pinHead(); return; }
        if (act === 'verify-pinned') { this.verifyLive(true); return; }
        if (act === 'pin-host') { this.pinHost(); return; }
        if (act === 'verify-host') { this.verifyHostPin(); return; }
        if (act === 'export') { this.exportLog(); return; }
        if (act === 'proof') { this.makeProof(); return; }
        if (act === 'clear') { this.clearLog(); return; }
        if (act === 'drill') { this.runDrill(); return; }
      },

      logApp: function (action, meta, inputs, outputs) {
        var r = window.QMSAudit.append(action, meta, inputs, outputs);
        if (!r.ok) this.setBanner('audit append failed: ' + r.error, 'bad');
        return r;
      },

      setBanner: function (html, cls) {
        if (!this.el || !this.el.banner) return;
        this.el.banner.className = 'audit-banner ' + (cls || 'ok');
        this.el.banner.innerHTML = html;
      },

      renderAnchor: function () {
        if (!this.el || !this.el.anchor) return;
        var raw = null;
        try { raw = window.readFile ? window.readFile('/tmp/audit_head.json') : null; } catch (e) { raw = null; }
        if (raw === null || raw === undefined) {
          this.el.anchor.textContent = 'No pin. Use “Pin head” to write /tmp/audit_head.json, then “Verify pinned”.';
          return;
        }
        try {
          var p = JSON.parse(raw);
          this.el.anchor.textContent = 'pin: count ' + p.count + ' · head ' + short(p.head, 24) + ' · ' + (p.ts || '');
        } catch (e) {
          this.el.anchor.textContent = 'pin file exists but is not valid JSON: ' + raw.slice(0, 80);
        }
      },

      render: function () {
        if (!this.el || !window.QMSAudit) {
          this.setBanner('Audit core not loaded. Reload the OS with the new bundle.', 'bad');
          return;
        }
        var log = null;
        try { log = JSON.parse(window.localStorage.getItem(window.QMSAudit.key) || '[]'); } catch (e) { log = null; }
        if (!Array.isArray(log)) log = [];

        var v = window.QMSAudit.verify(undefined, true);
        this.lastVerify = v;
        var state = v.ok ? 'ok' : (!v.chainOk ? 'bad' : 'warn');
        this.el.status.className = 'pill-soft ' + state;
        this.el.status.textContent = v.ok
          ? 'chain OK · files OK · ' + v.count + ' receipts'
          : (!v.chainOk ? 'chain BROKEN · ' + v.errorCount + ' error(s)' : 'chain OK · file problem(s) · ' + v.count + ' receipts');

        var bits = [];
        bits.push('<strong>' + v.count + '</strong> receipts in <span class="audit-mono">' + esc(window.QMSAudit.key) + '</span>.');
        if (v.ok) {
          bits.push('Chain hashes and ' + (v.fileOk ? 'file bindings' : 'file bindings') + ' re-checked live.');
        } else {
          bits.push('First problem: <b>' + esc(v.firstError && v.firstError.error) + '</b>' +
            (v.firstError && v.firstError.seq ? ' at receipt ' + v.firstError.seq : '') +
            (v.firstError && v.firstError.path ? ' (<span class="audit-mono">' + esc(v.firstError.path) + '</span>)' : '') + '.');
        }
        if (log.length) bits.push('Head: <span class="audit-mono">' + short(log[log.length - 1].hash, 24) + '</span> · seq ' + log[log.length - 1].seq + '.');
        this.setBanner(bits.join(' '), v.ok ? 'ok' : 'bad');

        this.el.count.textContent = '(' + v.count + ')';
        this.el.countnote.textContent = log.length > 500
          ? 'Showing the newest 500 rows; verification uses all ' + v.count + ' receipts.'
          : 'Verification re-reads every bound OS file and checks the full chain.';

        var rows = log.slice(-500).map(function (e, i) {
          var idx = log.length - 500 + i;
          var outs = (e.outputs || []).map(function (o) {
            if (o.path) return o.path.split('/').pop() + ' (' + fmtBytes(o.bytes) + ')';
            if (o.stream) return o.stream + ' (' + fmtBytes(o.bytes) + ')';
            return 'receipt';
          }).join(', ') || '—';
          return '<tr data-seq="' + e.seq + '">' +
            '<td class="audit-mono">' + e.seq + '</td>' +
            '<td class="audit-dim">' + esc(when(e.ts)) + '</td>' +
            '<td>' + esc(e.action) + '</td>' +
            '<td class="audit-dim">' + esc(e.process || e.actor) + '</td>' +
            '<td class="audit-dim">' + esc(outs) + '</td>' +
            '<td class="audit-mono audit-hash">' + esc(short(e.hash, 12)) + '</td>' +
          '</tr>';
        }).join('');
        this.el.rows.innerHTML = rows || '<tr><td colspan="6" class="audit-dim">No receipts yet. Run a command or an app action.</td></tr>';

        if (this.selected && log[this.selected - 1]) this.renderDetail(log[this.selected - 1]);
        else if (log.length) this.renderDetail(log[log.length - 1]);
        else this.el.detail.textContent = 'No receipts yet.';

        this.renderAnchor();
        this.renderClearButton();
      },

      renderDetail: function (e) {
        if (!this.el) return;
        this.el.detail.textContent = JSON.stringify(e, null, 2);
        var bits = [];
        (e.outputs || []).forEach(function (o, i) {
          if (!o.path) return;
          var b = window.QMSAudit.fileBinding(o.path);
          var ok = !b.missing && b.sha256 === o.sha256;
          bits.push('<div class="audit-binding ' + (ok ? 'ok' : 'bad') + '">' +
            '<span class="audit-mono">' + esc(o.path) + '</span> ' +
            (b.missing ? 'missing' : (b.sha256 === o.sha256 ? 'matches' : 'MODIFIED')) +
            ' · expected ' + short(o.sha256, 16) + ' · actual ' + short(b.missing ? null : b.sha256, 16) +
            ' · ' + fmtBytes(b.bytes) + '</div>');
        });
        if (!bits.length) bits.push('<div class="app-hint">No file bindings on this receipt; stdout hashes are recorded but cannot be re-read.</div>');
        this.el.bindings.innerHTML = bits.join('');
      },

      renderClearButton: function () {
        var b = this.body && this.body.querySelector('[data-act="clear"]');
        if (!b) return;
        b.textContent = this.clearArmed ? 'Click again to erase' : 'Clear';
        b.className = 'btn danger' + (this.clearArmed ? ' armed' : '');
      },

      clearLog: function () {
        if (!this.clearArmed) {
          this.clearArmed = true;
          this.renderClearButton();
          this.setBanner('Clear is armed. Click “Clear” again to erase the receipts. Export first if you need the evidence.', 'warn');
          return;
        }
        this.clearArmed = false;
        this.renderClearButton();
        window.QMSAudit.clear();
        this.selected = null;
        this.setBanner('Receipt log erased. This is destructive; export a copy before clearing in real use.', 'warn');
        this.render();
      },

      verifyLive: function (usePinned) {
        var pin = null;
        if (usePinned) {
          var raw = null;
          try { raw = window.readFile ? window.readFile('/tmp/audit_head.json') : null; } catch (e) { raw = null; }
          if (raw === null || raw === undefined) {
            this.setBanner('No pinned head at /tmp/audit_head.json. Click “Pin head” first.', 'warn');
            return;
          }
          try { pin = JSON.parse(raw); } catch (e) { this.setBanner('Pin file is not valid JSON.', 'bad'); return; }
        }
        var v = window.QMSAudit.verify(undefined, true, pin || undefined, pin ? pin.count : undefined);
        var summary = {
          pinned: usePinned,
          count: v.count,
          totalCount: v.totalCount,
          ok: v.ok,
          chainOk: v.chainOk,
          fileOk: v.fileOk,
          errorCount: v.errorCount,
          firstError: v.firstError
        };
        this.logApp('audit.verify' + (usePinned ? '-pinned' : ''), {
          actor: 'audit-app',
          process: 'audit',
          pinned: usePinned,
          count: v.count,
          ok: v.ok,
          errorCount: v.errorCount
        }, [], [{ stream: 'summary', sha256: window.QMSAudit.hashText(JSON.stringify(summary)), bytes: JSON.stringify(summary).length }]);
        this.lastVerify = v;
        this.render();
        if (v.ok) {
          this.setBanner('Verified: ' + v.count + ' receipts' + (pin ? ' against the pinned head/count' : '') + ' (total log ' + (v.totalCount || v.count) + '), chain intact, file bindings ' + (v.fileOk ? 'OK' : 'with problems') + '.', 'ok');
        } else {
          var fe = v.firstError || {};
          this.setBanner('Verification failed: <b>' + esc(fe.error) + '</b>' + (fe.seq ? ' at receipt ' + fe.seq : '') + (fe.path ? ' (<span class="audit-mono">' + esc(fe.path) + '</span>)' : '') + '.', 'bad');
        }
      },

      pinHead: function () {
        var v = window.QMSAudit.verify(undefined, false);
        if (!v.ok) { this.setBanner('Cannot pin: the live chain is not intact. ' + (v.firstError && v.firstError.error), 'bad'); return; }
        var last = v.last;
        var pin = { count: v.count, head: last.hash, ts: new Date().toISOString(), key: window.QMSAudit.key };
        try { window.writeFile('/tmp/audit_head.json', JSON.stringify(pin, null, 2)); }
        catch (e) { this.setBanner('Could not write pin: ' + e.message, 'bad'); return; }
        this.logApp('audit.head-pin', { actor: 'audit-app', process: 'audit', count: v.count, head: last.hash }, [{ path: '/tmp/audit_head.json' }], [window.QMSAudit.fileBinding('/tmp/audit_head.json')]);
        this.setBanner('Head pinned: count ' + v.count + ', head ' + short(last.hash, 24) + '. “Verify pinned” will detect truncation or a head change.', 'ok');
        this.render();
      },

      pinHost: function () {
        var self = this;
        var v = window.QMSAudit.verify(undefined, false);
        if (!v.ok) { this.setBanner('Cannot pin: the live chain is not intact. ' + (v.firstError && v.firstError.error), 'bad'); return; }
        var last = v.last;
        var body = JSON.stringify({ count: v.count, head: last.hash, ts: new Date().toISOString(), key: window.QMSAudit.key });
        hostFetch('/anchors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
          .then(function (r) { return r.ok ? r.json() : failed(r); })
          .then(function (j) {
            var a = j.anchor || {};
            self.logApp('audit.host-pin', { actor: 'audit-app', process: 'audit', count: a.count, head: a.head, at: a.at }, [], []);
            self.render();
            self.setBanner('Host pin stored: count ' + esc(a.count) + ', head ' + short(a.head, 24) + ' at ' + esc(a.at) + '.', 'ok');
          })
          .catch(function (e) {
            var m = e && e.message ? e.message : String(e);
            var hint = /Failed to fetch|NetworkError|load failed/i.test(m) ? ' (no host service at /anchors?)' : '';
            self.setBanner('Host pin failed: ' + esc(m) + hint, 'bad');
          });
      },

      verifyHostPin: function () {
        var self = this;
        hostFetch('/anchors', { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : failed(r); })
          .then(function (j) {
            if (!j.exists || !j.anchor) { self.setBanner('No host anchor yet. Click “Pin host” first.', 'warn'); return; }
            var pin = j.anchor;
            var v = window.QMSAudit.verify(undefined, true, pin, pin.count);
            var summary = { pinned: true, source: 'host', count: v.count, totalCount: v.totalCount, ok: v.ok, chainOk: v.chainOk, fileOk: v.fileOk, errorCount: v.errorCount, firstError: v.firstError };
            self.logApp('audit.verify-host-pinned', { actor: 'audit-app', process: 'audit', ok: v.ok, count: v.count }, [], [{ stream: 'summary', sha256: window.QMSAudit.hashText(JSON.stringify(summary)), bytes: JSON.stringify(summary).length }]);
            self.render();
            if (v.ok) self.setBanner('Verified against the host pin: ' + v.count + ' receipts, chain intact.', 'ok');
            else self.setBanner('Host-pin verification failed: <b>' + esc(v.firstError && v.firstError.error) + '</b>.', 'bad');
          })
          .catch(function (e) {
            var m = e && e.message ? e.message : String(e);
            var hint = /Failed to fetch|NetworkError|load failed/i.test(m) ? ' (no host service at /anchors?)' : '';
            self.setBanner('Host pin read failed: ' + esc(m) + hint, 'bad');
          });
      },

      runDrill: function () {
        var kind = this.el.drill ? this.el.drill.value : 'edit-output';
        var d = window.QMSAudit.drill(kind);
        if (d && d.error) {
          this.setBanner('Drill could not run: ' + esc(d.error), 'warn');
          this.el.drillResult.textContent = JSON.stringify(d, null, 2);
          return;
        }
        this.logApp('audit.drill', {
          actor: 'audit-app',
          process: 'audit',
          kind: kind,
          detected: !!(d && d.detected),
          breakError: d && d.breakAt && d.breakAt.error,
          breakSeq: d && d.breakAt && d.breakAt.seq
        }, [], [{ stream: 'summary', sha256: window.QMSAudit.hashText(JSON.stringify(d || {})), bytes: JSON.stringify(d || {}).length }]);
        this.el.drillResult.className = 'audit-result ' + (d && d.detected ? 'ok' : 'bad');
        this.el.drillResult.innerHTML = '<div class="audit-result-head">' + (d && d.detected ? 'DETECTED' : 'NOT DETECTED') + ' · ' + esc(kind) + '</div>' +
          '<div>' + esc(d && d.detail || '') + '</div>' +
          (d && d.breakAt ? '<div class="audit-mono">break at seq ' + esc(d.breakAt.seq) + ' · ' + esc(d.breakAt.error) +
            (d.expected ? ' · expected ' + short(d.expected, 20) : '') +
            (d.actual ? ' · actual ' + short(d.actual, 20) : '') + '</div>' : '') +
          (d && d.restored ? '<div class="app-hint">File restored; good-after-restore: ' + (d.goodAfterRestore ? 'yes' : 'no') + '</div>' : '') +
          '<pre class="audit-pre">' + esc(JSON.stringify(d, null, 2)) + '</pre>';
        this.render();
      },

      renderDrillHint: function () {
        if (!this.el || !this.el.drillResult) return;
        this.el.drillResult.className = 'audit-result';
        this.el.drillResult.textContent = 'Selected: ' + this.el.drill.value + '. The drill clones the log and does not modify the live receipts.';
      },

      exportLog: function () {
        var json = window.QMSAudit.exportJson();
        if (!json) { this.setBanner('Export failed: audit log is corrupt.', 'bad'); return; }
        try { window.writeFile('/tmp/audit_export.json', json); } catch (e) { /* the download below still works */ }
        try {
          var blob = new Blob([json], { type: 'application/json' });
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'audit-receipts.json';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
        } catch (e) { /* ignore download restrictions; the /tmp copy is still written */ }
        this.setBanner('Exported ' + (window.QMSAudit.status().count) + ' receipts to /tmp/audit_export.json and started a download.', 'ok');
        this.render();
      },

      makeProof: function () {
        var self = this;
        if (!window.QMSAttest) { this.setBanner('QMSAttest is not loaded (reload the OS).', 'bad'); return; }
        if (this.el.proofResult) this.el.proofResult.textContent = 'Building proof…';
        this.setBanner('Requesting a host witness signature…', 'warn');
        var lines = [];
        var shim = { printLine: function (t) { lines.push(String(t)); } };
        window.QMSAttest.run(shim).then(function (r) {
          if (self.el.proofResult) {
            self.el.proofResult.textContent = r.name + ' · witness seq ' + r.witnessSeq +
              ' · sha256 ' + String(r.sha).slice(0, 24) + '…\n' + lines.join('\n');
          }
          self.setBanner('Proof downloaded: <b>' + esc(r.name) + '</b>. Verify it offline with tools/verify_session.py.', 'ok');
          self.render();
        }).catch(function (e) {
          var msg = e && e.message ? e.message : String(e);
          if (self.el.proofResult) self.el.proofResult.textContent = 'Proof failed: ' + msg;
          self.setBanner('Proof failed: ' + esc(msg), 'bad');
        });
      }
    };

    return app;
  }

  window.makeAuditApp = makeAuditApp;
})();