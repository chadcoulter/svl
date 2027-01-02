/* QMinSky self-healing incident console.
 *
 * A watchdog watches a small set of protected files. Inject corruption,
 * deletion, or a simulated network partition; the console detects drift,
 * restores the last known-good baseline, independently re-hashes every
 * file, and appends an audit receipt. The recovery snapshot is exported in
 * the Snapshot Lab v2 format so Snapshot Lab can load and verify it too.
 *
 * The simulated faults are local and deterministic; this is a resilience
 * demo, not a claim about hardware failure rates or real-time recovery.
 */
(function () {
  if (window.makeSelfHealApp) return;

  var DIR = '/tmp/selfheal';
  var PATHS = [
    '/tmp/selfheal/app.log',
    '/tmp/selfheal/config.json',
    '/tmp/selfheal/data.txt'
  ];
  var INITIAL = {
    '/tmp/selfheal/app.log': 'QMinSky selfheal demo\ntick=1 status=ok\ntick=2 status=ok\n',
    '/tmp/selfheal/config.json': '{"mode":"safe","workers":4,"retry":2}\n',
    '/tmp/selfheal/data.txt': 'baseline payload\nline 2\nline 3\n'
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }
  function hash(text) {
    if (window.QMSAudit && typeof window.QMSAudit.hashText === 'function') return window.QMSAudit.hashText(String(text));
    return null;
  }
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    var keys = Object.keys(value).sort();
    return '{' + keys.map(function (k) { return JSON.stringify(k) + ':' + stableStringify(value[k]); }).join(',') + '}';
  }
  function receipt(action, meta, inputs, outputs) {
    if (!window.QMSAudit || typeof window.QMSAudit.append !== 'function') return { ok: false, error: 'audit core unavailable' };
    try { return window.QMSAudit.append(action, meta || {}, inputs || [], outputs || []); }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  }
  function fmtBytes(n) {
    if (n == null) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }

  function makeSelfHealApp(opts) {
    opts = opts || {};
    var app = {
      label: 'Self-Healing Console',
      icon: '🛠',
      defaultWidth: 1180,
      defaultHeight: 840,
      baseMem: 2048,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.body = body;

        var state = {
          baseline: null,
          current: null,
          timeline: [],
          partition: false,
          busy: false,
          lastDrift: false,
          watchdog: 0
        };

        body.innerHTML = '<div class="lab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">Self-Healing Console</div>' +
            '<div class="lab-sub">watchdog · protected files · inject corruption/deletion/partition · restore · independent re-hash · audit receipt</div></div>' +
            '<div class="lab-actions">' +
              '<button class="lab-btn primary" data-act="incident">Run auto incident</button>' +
              '<button class="lab-btn" data-act="corrupt">Inject corruption</button>' +
              '<button class="lab-btn" data-act="delete">Inject deletion</button>' +
              '<button class="lab-btn" data-act="partition">Inject partition</button>' +
              '<button class="lab-btn" data-act="restore">Restore now</button>' +
              '<button class="lab-btn" data-act="reset">Reset baseline</button>' +
              '<button class="lab-btn" data-act="export">Export snapshot</button>' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Idle. Baseline the protected files, then inject a fault and restore.</div>' +
          '<div class="lab-grid">' +
            '<div class="lab-panel" style="grid-column:1 / -1">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Incident timeline</div><span class="lab-pill lab-mono" data-timeline-count>0 events</span></div>' +
              '<div class="selfheal-timeline" data-timeline></div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Protected files</div><span class="lab-mono lab-dim" data-file-count>—</span></div>' +
              '<div class="selfheal-files" data-files></div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Recovery</div><span class="lab-pill lab-mono" data-recovery-pill>idle</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Baseline manifest</dt><dd data-baseline-manifest class="lab-mono">—</dd>' +
                '<dt>Current manifest</dt><dd data-current-manifest class="lab-mono">—</dd>' +
                '<dt>Mismatches</dt><dd data-mismatch-count>—</dd>' +
                '<dt>Restored</dt><dd data-restored-count>—</dd>' +
                '<dt>Verified</dt><dd data-verified-count>—</dd>' +
                '<dt>Last receipt</dt><dd data-receipt-seq class="lab-mono">—</dd>' +
                '<dt>Watchdog</dt><dd data-watchdog>—</dd>' +
              '</dl>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Watchdog / probe</div><span class="lab-pill lab-mono" data-probe-pill>armed</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Partition</dt><dd data-partition-state>no</dd>' +
                '<dt>Last check</dt><dd data-last-check>—</dd>' +
                '<dt>Drift</dt><dd data-drift-state>none</dd>' +
                '<dt>Network probe</dt><dd data-probe-result>ok</dd>' +
              '</dl>' +
              '<div class="lab-muted" style="margin-top:7px">The watchdog re-hashes the protected files every 1.5 s. A partition blocks the app’s simulated network probe but does not touch the filesystem.</div>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Event log</div><span class="lab-mono lab-dim">receipts appended to the audit ledger</span></div>' +
            '<pre class="lab-log" data-log></pre>' +
          '</div>' +
        '</div>';

        var $ = function (sel) { return body.querySelector(sel); };
        var statusEl = $('[data-status]');
        var timelineEl = $('[data-timeline]');
        var timelineCount = $('[data-timeline-count]');
        var filesEl = $('[data-files]');
        var fileCount = $('[data-file-count]');
        var recoveryPill = $('[data-recovery-pill]');
        var baselineManifest = $('[data-baseline-manifest]');
        var currentManifest = $('[data-current-manifest]');
        var mismatchCount = $('[data-mismatch-count]');
        var restoredCount = $('[data-restored-count]');
        var verifiedCount = $('[data-verified-count]');
        var receiptSeq = $('[data-receipt-seq]');
        var watchdogEl = $('[data-watchdog]');
        var probePill = $('[data-probe-pill]');
        var partitionState = $('[data-partition-state]');
        var lastCheck = $('[data-last-check]');
        var driftState = $('[data-drift-state]');
        var probeResult = $('[data-probe-result]');
        var logEl = $('[data-log]');

        function setStatus(text, cls) {
          statusEl.className = 'lab-status' + (cls ? ' ' + cls : '');
          statusEl.textContent = text;
        }
        function logLine(kind, text) {
          var line = document.createElement('div');
          line.className = kind || '';
          line.textContent = text;
          logEl.appendChild(line);
          while (logEl.childNodes.length > 240) logEl.removeChild(logEl.firstChild);
        }
        function addTimeline(kind, text, ok) {
          state.timeline.push({ ts: new Date().toISOString(), kind: kind, text: text, ok: ok !== false });
          while (state.timeline.length > 120) state.timeline.shift();
          renderTimeline();
        }
        function renderTimeline() {
          timelineCount.textContent = state.timeline.length + ' events';
          if (!state.timeline.length) {
            timelineEl.innerHTML = '<div class="lab-muted">No events yet.</div>';
            return;
          }
          timelineEl.innerHTML = state.timeline.slice().reverse().map(function (e) {
            return '<div class="selfheal-tl ' + (e.ok ? 'ok' : 'bad') + '">' +
              '<span class="selfheal-tl-time">' + esc(new Date(e.ts).toLocaleTimeString()) + '</span>' +
              '<span class="selfheal-tl-kind">' + esc(e.kind) + '</span>' +
              '<span class="selfheal-tl-text">' + esc(e.text) + '</span>' +
            '</div>';
          }).join('');
        }
        function currentMap() {
          var map = {};
          PATHS.forEach(function (p) {
            var content = null;
            try { content = readFile(p); } catch (e) { content = null; }
            if (content == null) {
              map[p] = { content: null, sha: 'MISSING', bytes: 0, missing: true };
            } else {
              var text = String(content);
              map[p] = { content: text, sha: hash(text), bytes: new TextEncoder().encode(text).length, missing: false };
            }
          });
          return map;
        }
        function manifestFor(map) {
          return hash(stableStringify({ dirs: [DIR], files: map }));
        }
        function baselineFromMap(map) {
          return { manifest: manifestFor(map), files: map, savedAt: new Date().toISOString() };
        }
        function diffEntries(base, cur) {
          return PATHS.map(function (p) {
            var b = base.files[p];
            var c = cur[p];
            if (!b || b.missing) return { path: p, status: 'missing', baseline: b, current: c };
            if (c.missing || c.sha !== b.sha) return { path: p, status: c.missing ? 'missing' : 'corrupt', baseline: b, current: c };
            return { path: p, status: 'ok', baseline: b, current: c };
          });
        }
        function ensureBaseline() {
          mkdir(DIR);
          PATHS.forEach(function (p) { writeFile(p, INITIAL[p]); });
          var map = currentMap();
          state.baseline = baselineFromMap(map);
          state.current = map;
          state.partition = false;
          state.lastDrift = false;
          state.restored = 0;
          return state.baseline;
        }
        function renderFiles() {
          var base = state.baseline ? state.baseline.files : {};
          var cur = state.current || currentMap();
          state.current = cur;
          var entries = diffEntries(state.baseline || { files: base }, cur);
          fileCount.textContent = entries.length + ' protected files';
          filesEl.innerHTML = entries.map(function (e) {
            var cls = e.status === 'ok' ? 'ok' : (e.status === 'missing' ? 'bad' : 'warn');
            return '<div class="selfheal-file ' + cls + '">' +
              '<div class="sf-top"><span class="sf-path">' + esc(e.path) + '</span><span class="tag ' + cls + '">' + esc(e.status) + '</span></div>' +
              '<div class="sf-hashes"><span>base <b>' + esc(short(e.baseline && e.baseline.sha, 14)) + '</b></span>' +
              '<span>now <b>' + esc(short(e.current && e.current.sha, 14)) + '</b></span>' +
              '<span>' + fmtBytes(e.current && e.current.bytes) + '</span></div>' +
            '</div>';
          }).join('');
        }
        function renderRecovery() {
          var base = state.baseline;
          var cur = state.current || currentMap();
          state.current = cur;
          var entries = base ? diffEntries(base, cur) : [];
          var bad = entries.filter(function (e) { return e.status !== 'ok'; });
          mismatchCount.textContent = bad.length + ' of ' + entries.length;
          restoredCount.textContent = String(state.restored || 0);
          verifiedCount.textContent = bad.length ? 'pending' : String(entries.length);
          baselineManifest.textContent = base ? short(base.manifest, 24) : '—';
          currentManifest.textContent = short(manifestFor(cur), 24);
          watchdogEl.textContent = state.partition ? 'partition active' : (state.lastDrift ? 'drift seen' : 'healthy');
          receiptSeq.textContent = '—';
          recoveryPill.textContent = !base ? 'idle' : (bad.length ? 'drift' : 'ok');
          recoveryPill.className = 'lab-pill lab-mono ' + (!base ? 'warn' : (bad.length ? 'bad' : 'ok'));
          renderFiles();
        }
        function renderProbe() {
          partitionState.textContent = state.partition ? 'yes' : 'no';
          probeResult.textContent = state.partition ? 'blocked (simulated)' : 'ok';
          probePill.textContent = state.partition ? 'partition' : 'armed';
          probePill.className = 'lab-pill lab-mono ' + (state.partition ? 'bad' : 'ok');
          driftState.textContent = state.lastDrift ? 'drift detected' : 'none';
          lastCheck.textContent = new Date().toLocaleTimeString();
        }
        function renderAll() {
          renderRecovery();
          renderProbe();
        }
        function inject(kind, force) {
          if (state.busy && !force) return;
          state.busy = true;
          try {
            if (kind === 'corrupt') {
              writeFile('/tmp/selfheal/config.json', '{"mode":"CORRUPTED","workers":999,"retry":-1}\n');
              addTimeline('inject', 'Corrupted /tmp/selfheal/config.json with a bad mode/workers/retry payload.', false);
            } else if (kind === 'delete') {
              removePath('/tmp/selfheal/data.txt');
              addTimeline('inject', 'Deleted /tmp/selfheal/data.txt (moved to trash by the OS).', false);
            } else if (kind === 'partition') {
              state.partition = true;
              addTimeline('inject', 'Enabled the simulated network partition; protected files are untouched.', false);
            }
            state.current = currentMap();
            renderAll();
            setStatus('Fault injected (' + kind + '). The watchdog should see drift; restore when ready.', 'warn');
            logLine('bad', 'Injected ' + kind + '.');
          } finally {
            state.busy = false;
          }
        }
        function detect() {
          if (!state.baseline) return [];
          state.current = currentMap();
          var entries = diffEntries(state.baseline, state.current);
          var bad = entries.filter(function (e) { return e.status !== 'ok'; });
          state.lastDrift = bad.length > 0;
          return bad;
        }
        function restore() {
          if (!state.baseline) return { ok: false, error: 'no baseline' };
          state.busy = true;
          try {
            state.partition = false;
            PATHS.forEach(function (p) {
              var content = state.baseline.files[p] ? state.baseline.files[p].content : INITIAL[p];
              writeFile(p, content);
            });
            state.current = currentMap();
            var entries = diffEntries(state.baseline, state.current);
            var bad = entries.filter(function (e) { return e.status !== 'ok'; });
            state.restored = PATHS.length;
            renderAll();
            var rec = receipt('selfheal.restore', {
              baselineManifest: state.baseline.manifest,
              restored: PATHS.length,
              remaining: bad.length,
              partitionCleared: true
            }, PATHS, [{ stream: 'selfheal.restore', sha256: state.baseline.manifest }]);
            addTimeline('restore', 'Restored ' + PATHS.length + ' protected files from the baseline; remaining mismatches: ' + bad.length + '.', bad.length === 0);
            if (rec && rec.ok) {
              addTimeline('audit', 'Audit receipt seq ' + rec.receipt.seq + ' appended for selfheal.restore.', true);
              receiptSeq.textContent = String(rec.receipt.seq);
            } else {
              addTimeline('error', 'Restore receipt failed: ' + (rec.error || 'unknown'), false);
            }
            setStatus(bad.length ? 'Restore completed, but ' + bad.length + ' file(s) still differ. Inspect the file panel.' : 'Self-healed: all protected files match the baseline and the receipt was appended.', bad.length ? 'warn' : 'ok');
            logLine(bad.length ? 'bad' : 'ok', bad.length ? 'Restore finished with mismatches.' : 'Restore verified: all protected files match the baseline.');
            return { ok: bad.length === 0, bad: bad, receipt: rec };
          } finally {
            state.busy = false;
          }
        }
        function verifyNow() {
          if (!state.baseline) return false;
          state.current = currentMap();
          var entries = diffEntries(state.baseline, state.current);
          var ok = entries.every(function (e) { return e.status === 'ok'; });
          renderAll();
          return ok;
        }
        function runIncident(kind, auto) {
          if (state.busy) return;
          state.busy = true;
          setStatus('Starting ' + kind + ' incident…', 'warn');
          logLine('dim', '=== ' + kind + ' incident ===');
          ensureBaseline();
          addTimeline('start', 'Baseline captured: ' + PATHS.length + ' files, manifest ' + short(state.baseline.manifest, 16) + '.', true);
          inject(kind, true);
          var bad = detect();
          if (bad.length) {
            addTimeline('detect', 'Watchdog detected ' + bad.length + ' drift event(s): ' + bad.map(function (b) { return b.path + ' (' + b.status + ')'; }).join('; '), false);
            setStatus('Incident detected: ' + bad.length + ' file(s) drifted. ' + (auto ? 'Restoring automatically…' : 'Click Restore now to heal.'), 'bad');
          } else {
            addTimeline('detect', 'No drift detected; the protected files still match the baseline.', true);
          }
          if (auto) {
            setTimeout(function () {
              var r = restore();
              state.busy = false;
              if (r.ok) {
                addTimeline('verify', 'Independent re-hash verified all ' + PATHS.length + ' files against the baseline.', true);
                setStatus('Self-healed: baseline restored and independently verified.', 'ok');
              } else {
                setStatus('Restore finished with mismatches; inspect the file panel.', 'warn');
              }
            }, 750);
          } else {
            state.busy = false;
          }
        }
        function exportSnapshot() {
          if (!state.baseline) ensureBaseline();
          state.current = currentMap();
          var auditRaw = window.QMSAudit && window.QMSAudit.exportJson ? window.QMSAudit.exportJson() : null;
          var audit = { key: null, count: 0, entries: [] };
          if (auditRaw) {
            try { var parsed = JSON.parse(auditRaw); audit = { key: parsed.key, count: parsed.count, entries: parsed.entries || [] }; }
            catch (e) { audit = { key: null, count: 0, entries: [] }; }
          }
          var files = {};
          PATHS.forEach(function (p) {
            var c = state.current[p];
            files[p] = {
              sha256: c && c.sha ? c.sha : 'MISSING',
              bytes: c && c.bytes ? c.bytes : 0,
              content: c && c.content != null ? c.content : ''
            };
          });
          var body = {
            format: 'qminsky-snapshot-v2',
            savedAt: new Date().toISOString(),
            files: files,
            dirs: [DIR],
            audit: audit
          };
          body.manifestSha256 = hash(stableStringify(body));
          var json = JSON.stringify(body, null, 2);
          var blob = new Blob([json], { type: 'application/json' });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = 'qminsky-selfheal-' + Date.now() + '.json';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
          addTimeline('export', 'Exported a qminsky-snapshot-v2 recovery/incident file; open Snapshot Lab → Load file… to verify it.', true);
          logLine('dim', 'Snapshot exported with manifest ' + body.manifestSha256 + '.');
        }
        function watchdogTick() {
          if (state.busy) return;
          var bad = detect();
          renderProbe();
          if (bad.length && !state.lastDrift) {
            addTimeline('watchdog', 'Watchdog saw drift: ' + bad.map(function (b) { return b.path + ' (' + b.status + ')'; }).join('; '), false);
          } else if (!bad.length && state.lastDrift) {
            addTimeline('watchdog', 'Watchdog sees a healthy baseline again.', true);
          }
          state.lastDrift = bad.length > 0;
          renderAll();
        }
        body.addEventListener('click', function (e) {
          var btn = e.target.closest('[data-act]');
          if (!btn) return;
          var act = btn.dataset.act;
          if (act === 'corrupt') inject('corrupt');
          else if (act === 'delete') inject('delete');
          else if (act === 'partition') inject('partition');
          else if (act === 'restore') {
            if (!state.baseline) ensureBaseline();
            var r = restore();
            if (r.ok) addTimeline('verify', 'Independent re-hash verified all ' + PATHS.length + ' files against the baseline.', true);
          } else if (act === 'reset') {
            ensureBaseline();
            state.current = currentMap();
            renderAll();
            setStatus('Baseline reset. The protected files match the new baseline.', 'ok');
            logLine('dim', 'Baseline reset.');
          } else if (act === 'export') exportSnapshot();
          else if (act === 'incident') runIncident('corrupt', true);
        });
        body.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && e.target && e.target.tagName === 'BUTTON') {
            // Let native button activation handle Enter; no extra binding.
          }
        });

        ensureBaseline();
        state.current = currentMap();
        renderAll();
        logLine('dim', 'Self-healing console ready. Baseline ' + PATHS.length + ' files under ' + DIR + '.');
        state.watchdog = setInterval(watchdogTick, 1500);
          this._watchdog = state.watchdog;
      },

      destroy: function () {
        if (this._watchdog) clearInterval(this._watchdog);
        this._watchdog = 0;
      }
    };
    // Keep the watchdog handle reachable from destroy.
    var originalMount = app.mount;
    app.mount = function (body, win) {
      originalMount.call(this, body, win);
      this._watchdog = this._watchdog || 0;
    };
    return app;
  }

  window.makeSelfHealApp = makeSelfHealApp;
})();
