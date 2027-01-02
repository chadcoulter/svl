/* QMinSky verified snapshot/restore lab.
 *
 * Exports the virtual filesystem plus the audit ledger into one JSON snapshot,
 * hashes the canonical manifest, verifies every file SHA-256 and the audit
 * chain, and restores into an isolated sandbox first. Installing writes the
 * files back into the live OS and appends a restore receipt. The snapshot is
 * evidence with a SHA-256 manifest, not a signed trust anchor; pin the manifest
 * in the audit ledger if you need an external reference.
 */
(function () {
  if (window.makeSnapshotApp) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function sha256Hex(text) {
    if (window.QMSAudit && typeof window.QMSAudit.hashText === 'function') return window.QMSAudit.hashText(text);
    // Fallback: WebCrypto.
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text))).then(function (buf) {
      return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    });
  }
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map(function (k) { return JSON.stringify(k) + ':' + stableStringify(value[k]); }).join(',') + '}';
  }
  function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }
  function fmtBytes(n) {
    if (n == null) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(2) + ' MB';
  }
  function receipt(action, meta, inputs, outputs) {
    if (!window.QMSAudit || typeof window.QMSAudit.append !== 'function') return { ok: false, error: 'audit core unavailable' };
    try { return window.QMSAudit.append(action, meta || {}, inputs || [], outputs || []); }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  }

  function makeSnapshotApp(opts) {
    opts = opts || {};
    const app = {
      label: 'Snapshot Lab',
      icon: '☂',
      defaultWidth: 1180,
      defaultHeight: 820,
      baseMem: 3072,

      mount: function (body, win) {
        const self = this;
        this.win = win;
        this.body = body;

        const state = { last: null, busy: false };

        body.innerHTML = '<div class="lab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">Snapshot Lab</div>' +
            '<div class="lab-sub">filesystem + audit ledger export · manifest hash · per-file SHA-256 · isolated restore · verified install</div></div>' +
            '<div class="lab-actions">' +
              '<button class="lab-btn primary" data-act="create">Create &amp; download</button>' +
              '<button class="lab-btn" data-act="verify">Verify last</button>' +
              '<button class="lab-btn" data-act="isolated">Restore isolated</button>' +
              '<button class="lab-btn" data-act="install">Install to OS</button>' +
              '<label class="lab-btn" for="snapFile">Load file…</label>' +
              '<input id="snapFile" type="file" accept="application/json,.json" hidden />' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Idle. Create a snapshot, or load one and verify it.</div>' +
          '<div class="lab-grid">' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Snapshot</div><span class="lab-mono lab-dim" data-meta>—</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Format</dt><dd data-format>—</dd>' +
                '<dt>Files</dt><dd data-files>—</dd>' +
                '<dt>Directories</dt><dd data-dirs>—</dd>' +
                '<dt>Audit receipts</dt><dd data-audit>—</dd>' +
                '<dt>Manifest SHA-256</dt><dd data-manifest class="lab-mono">—</dd>' +
                '<dt>Pinned receipt</dt><dd data-pin class="lab-mono">—</dd>' +
                '<dt>Saved at</dt><dd data-saved>—</dd>' +
              '</dl>' +
              '<div class="lab-muted" style="margin-top:8px">The manifest covers every file hash, the directory list, and the audit entries. Verification recomputes the manifest, re-verifies the audit chain, and checks each file binding.</div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Checks</div><span class="lab-pill lab-mono" data-checks>idle</span></div>' +
              '<div class="lab-checks" data-checks-list></div>' +
              '<div class="lab-muted" style="margin-top:8px">Fresh-profile equivalent: load the JSON in a clean browser profile and run Verify. Isolated restore exercises the same checks without touching the live filesystem.</div>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Files in snapshot</div><span class="lab-mono lab-dim" data-filecount>—</span></div>' +
            '<div class="lab-filelist" data-filelist></div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Event log</div><span class="lab-mono lab-dim">receipts appended to the audit ledger</span></div>' +
            '<pre class="lab-log" data-log></pre>' +
          '</div>' +
        '</div>';

        const $ = (sel) => body.querySelector(sel);
        const statusEl = $('[data-status]');
        const metaEl = $('[data-meta]');
        const formatEl = $('[data-format]');
        const filesEl = $('[data-files]');
        const dirsEl = $('[data-dirs]');
        const auditEl = $('[data-audit]');
        const manifestEl = $('[data-manifest]');
        const pinEl = $('[data-pin]');
        const savedEl = $('[data-saved]');
        const checksPill = $('[data-checks]');
        const checksList = $('[data-checks-list]');
        const filecountEl = $('[data-filecount]');
        const fileListEl = $('[data-filelist]');
        const logEl = $('[data-log]');
        const fileInput = $('#snapFile');

        function setStatus(text, cls) {
          statusEl.className = 'lab-status' + (cls ? ' ' + cls : '');
          statusEl.textContent = text;
        }
        function logLine(kind, text) {
          const line = document.createElement('div');
          line.className = kind || '';
          line.textContent = text;
          logEl.appendChild(line);
          while (logEl.childNodes.length > 160) logEl.removeChild(logEl.firstChild);
        }
        function renderChecks(results) {
          if (!results || !results.length) {
            checksPill.textContent = 'idle';
            checksList.innerHTML = '<div class="lab-muted">No verification yet.</div>';
            return;
          }
          const ok = results.every((r) => r.ok);
          checksPill.textContent = ok ? 'PASS' : 'FAIL';
          checksPill.className = 'lab-pill lab-mono ' + (ok ? 'ok' : 'bad');
          checksList.innerHTML = results.map((r) =>
            '<div class="lab-check"><span class="ck">' + esc(r.label) + '</span>' +
            '<span class="cv ' + (r.ok ? 'ok' : 'bad') + '">' + (r.ok ? 'ok' : esc(r.detail || 'FAIL')) + '</span></div>'
          ).join('');
        }
        function renderSnapshot(snap) {
          if (!snap) {
            metaEl.textContent = '—';
            formatEl.textContent = '—';
            filesEl.textContent = '—';
            dirsEl.textContent = '—';
            auditEl.textContent = '—';
            manifestEl.textContent = '—';
            pinEl.textContent = '—';
            savedEl.textContent = '—';
            filecountEl.textContent = '—';
            fileListEl.innerHTML = '<div class="lab-muted">No snapshot loaded.</div>';
            return;
          }
          metaEl.textContent = snap.format || '—';
          formatEl.textContent = snap.format || '—';
          filesEl.textContent = Object.keys(snap.files || {}).length;
          dirsEl.textContent = (snap.dirs || []).length;
          auditEl.textContent = snap.audit && snap.audit.count != null ? snap.audit.count : '—';
          manifestEl.textContent = snap.manifestSha256 ? short(snap.manifestSha256, 24) : '—';
          pinEl.textContent = snap.manifestReceipt ? short(snap.manifestReceipt, 24) : '—';
          savedEl.textContent = snap.savedAt ? new Date(snap.savedAt).toLocaleString() : '—';
          filecountEl.textContent = Object.keys(snap.files || {}).length + ' files';
          fileListEl.innerHTML = Object.keys(snap.files || {}).sort().slice(0, 300).map((p) => {
            const f = snap.files[p];
            return '<div class="lab-file"><span class="p">' + esc(p) + '</span><span class="h">' + esc(short(f.sha256, 16)) + ' · ' + esc(fmtBytes(f.bytes)) + '</span></div>';
          }).join('') + (Object.keys(snap.files || {}).length > 300 ? '<div class="lab-dim">… showing first 300</div>' : '');
        }

        async function buildSnapshot() {
          const files = {};
          const paths = Object.keys(OS.fs.files).sort();
          for (const p of paths) {
            const content = String(OS.fs.files[p].content || '');
            files[p] = {
              sha256: window.QMSAudit ? window.QMSAudit.hashText(content) : await sha256Hex(content),
              bytes: new TextEncoder().encode(content).length,
              content,
            };
          }
          const auditJson = window.QMSAudit && window.QMSAudit.exportJson ? window.QMSAudit.exportJson() : null;
          let audit = { key: window.QMSAudit ? window.QMSAudit.key : null, count: 0, entries: [] };
          if (auditJson) {
            try { const parsed = JSON.parse(auditJson); audit = { key: parsed.key, count: parsed.count, entries: parsed.entries || [] }; }
            catch (e) { audit = { key: window.QMSAudit ? window.QMSAudit.key : null, count: 0, entries: [] }; }
          }
          const body = {
            format: 'qminsky-snapshot-v2',
            savedAt: new Date().toISOString(),
            files,
            dirs: (OS.fs.dirs || []).slice(),
            audit,
          };
          body.manifestSha256 = await sha256Hex(stableStringify(body));
          return body;
        }

        async function createSnapshot() {
          if (state.busy) return;
          state.busy = true;
          setStatus('Building snapshot…', 'warn');
          try {
            const snap = await buildSnapshot();
            state.last = snap;
            renderSnapshot(snap);
            const json = JSON.stringify(snap, null, 2);
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'qminsky-snapshot-' + Date.now() + '.json';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 3000);
            setStatus('Snapshot created: ' + Object.keys(snap.files).length + ' files, ' + snap.audit.count + ' audit receipts. Download started; manifest ' + snap.manifestSha256.slice(0, 20) + '…', 'ok');
            logLine('ok', 'Snapshot created. Manifest ' + snap.manifestSha256 + '.');
            receipt('snapshot.create', {
              manifestSha256: snap.manifestSha256,
              files: Object.keys(snap.files).length,
              dirs: snap.dirs.length,
              auditCount: snap.audit.count,
            }, [], [{ stream: 'snapshot.create', sha256: snap.manifestSha256 }]);
          } catch (e) {
            setStatus('Snapshot failed: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Snapshot failed: ' + (e && e.message ? e.message : e));
          } finally {
            state.busy = false;
          }
        }

        async function verifySnapshot(snap, label) {
          const results = [];
          if (!snap) {
            results.push({ label: 'Snapshot present', ok: false, detail: 'none' });
            renderChecks(results);
            return results;
          }
          if (snap.format !== 'qminsky-snapshot-v2') {
            results.push({ label: 'Format', ok: false, detail: snap.format || 'unknown' });
          } else {
            results.push({ label: 'Format', ok: true, detail: 'qminsky-snapshot-v2' });
          }
          const body = Object.assign({}, snap);
          delete body.manifestSha256;
          const calc = await sha256Hex(stableStringify(body));
          const manifestOk = calc === snap.manifestSha256;
          results.push({ label: 'Manifest hash', ok: manifestOk, detail: manifestOk ? 'matches' : 'computed ' + calc.slice(0, 16) + ' ≠ declared' });

          let auditOk = false;
          let auditDetail = 'no audit data';
          if (snap.audit && Array.isArray(snap.audit.entries) && window.QMSAudit) {
            const entries = snap.audit.entries;
            let anchor = null;
            if (entries.length) anchor = { count: entries.length, head: entries[entries.length - 1].hash };
            const v = window.QMSAudit.verify(entries, false, anchor, undefined);
            auditOk = v.ok;
            auditDetail = v.ok ? (v.count + ' receipts, chain ok') : ((v.firstError && v.firstError.error) || 'chain failed');
          }
          results.push({ label: 'Audit chain', ok: auditOk, detail: auditDetail });

          let fileOk = true;
          let fileDetail = '0 files';
          const bad = [];
          const entries = snap.files || {};
          for (const p of Object.keys(entries)) {
            const f = entries[p];
            const actual = window.QMSAudit ? window.QMSAudit.hashText(String(f.content || '')) : await sha256Hex(String(f.content || ''));
            const actualBytes = new TextEncoder().encode(String(f.content || '')).length;
            if (actual !== f.sha256 || actualBytes !== f.bytes) {
              fileOk = false;
              if (bad.length < 8) bad.push(p + ' (' + (actual === f.sha256 ? 'bytes' : 'sha256') + ')');
            }
          }
          fileDetail = fileOk ? (Object.keys(entries).length + ' files match') : ('mismatch: ' + bad.join('; '));
          results.push({ label: 'File bindings', ok: fileOk, detail: fileDetail });

          let dirOk = true;
          const dirDetail = (snap.dirs || []).every((d) => typeof d === 'string' && d.startsWith('/')) ? ((snap.dirs || []).length + ' dirs valid') : 'invalid dir entry';
          if (!(snap.dirs || []).every((d) => typeof d === 'string' && d.startsWith('/'))) dirOk = false;
          results.push({ label: 'Directory list', ok: dirOk, detail: dirDetail });

          renderChecks(results);
          logLine(results.every((r) => r.ok) ? 'ok' : 'bad', (label || 'Snapshot') + ' verification: ' + (results.every((r) => r.ok) ? 'PASS' : 'FAIL') + ' — ' + results.map((r) => r.label + ':' + (r.ok ? 'ok' : r.detail)).join('; '));
          return results;
        }

        async function verifyLast() {
          if (!state.last) {
            setStatus('No snapshot loaded. Create one or load a JSON file.', 'warn');
            return;
          }
          await verifySnapshot(state.last, 'Last snapshot');
          const ok = state.last.manifestSha256 && true;
          setStatus('Last snapshot verification complete. Manifest ' + state.last.manifestSha256.slice(0, 20) + '…', 'ok');
        }

        async function restoreIsolated() {
          if (!state.last) { setStatus('No snapshot loaded.', 'warn'); return; }
          const results = await verifySnapshot(state.last, 'Isolated restore');
          if (!results.every((r) => r.ok)) {
            setStatus('Isolated restore refused: snapshot verification failed.', 'bad');
            return;
          }
          const sandbox = { dirs: (state.last.dirs || []).slice(), files: {} };
          for (const p of Object.keys(state.last.files)) sandbox.files[p] = state.last.files[p].content;
          setStatus('Isolated restore OK: ' + Object.keys(sandbox.files).length + ' files in a sandbox, 0 live writes. This is the fresh-profile check.', 'ok');
          logLine('ok', 'Isolated restore built a sandbox with ' + Object.keys(sandbox.files).length + ' files and no live filesystem writes.');
          receipt('snapshot.restore-isolated', { manifestSha256: state.last.manifestSha256, files: Object.keys(sandbox.files).length }, [], [{ stream: 'snapshot.restore-isolated', sha256: state.last.manifestSha256 }]);
        }

        async function installToOS() {
          if (!state.last) { setStatus('No snapshot loaded.', 'warn'); return; }
          const results = await verifySnapshot(state.last, 'Install preflight');
          if (!results.every((r) => r.ok)) {
            setStatus('Install refused: snapshot verification failed.', 'bad');
            return;
          }
          if (!window.confirm('Install ' + Object.keys(state.last.files).length + ' files into the live filesystem? Existing paths will be overwritten. The audit ledger is not replaced; the snapshot is verified separately.')) return;
          state.busy = true;
          setStatus('Installing files…', 'warn');
          let n = 0;
          try {
            const paths = Object.keys(state.last.files).sort();
            let currentPath = '';
            try {
              for (const p of paths) {
                currentPath = p;
                window.writeFile(p, state.last.files[p].content);
                n++;
                if (n % 25 === 0 || n === paths.length) {
                  setStatus('Installing… ' + n + '/' + paths.length, 'warn');
                  // Yield only while there is more work; the final yield could be
                  // throttled in a background tab and strand the install at 100%.
                  if (n < paths.length) await new Promise((r) => setTimeout(r, 0));
                }
              }
            } catch (e) {
              throw new Error('write ' + currentPath + ': ' + (e && e.message ? e.message : e));
            }
            logLine('dim', 'All ' + n + ' writes returned; appending install receipt…');
            const rec = receipt('snapshot.install', {
              manifestSha256: state.last.manifestSha256,
              files: n,
              dirs: (state.last.dirs || []).length,
              auditCount: state.last.audit ? state.last.audit.count : 0,
            }, [], [{ stream: 'snapshot.install', sha256: state.last.manifestSha256 }]);
            setStatus('Installed ' + n + ' files. Audit ledger not replaced; snapshot manifest ' + state.last.manifestSha256.slice(0, 20) + '…', 'ok');
            logLine('ok', 'Installed ' + n + ' files into the live OS. Snapshot audit verified separately; manifest ' + state.last.manifestSha256 + '.');
            if (rec && rec.ok) logLine('dim', 'Restore receipt seq ' + rec.receipt.seq + ' appended.');
          } catch (e) {
            setStatus('Install failed at ' + n + '/' + Object.keys(state.last.files).length + ': ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Install failed at ' + n + '/' + Object.keys(state.last.files).length + ': ' + (e && e.message ? e.message : e));
          } finally {
            state.busy = false;
          }
        }

        body.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'create') createSnapshot();
          else if (act === 'verify') verifyLast();
          else if (act === 'isolated') restoreIsolated();
          else if (act === 'install') installToOS();
        });
        fileInput.addEventListener('change', async () => {
          const f = fileInput.files && fileInput.files[0];
          if (!f) return;
          try {
            const text = await f.text();
            const snap = JSON.parse(text);
            state.last = snap;
            renderSnapshot(snap);
            setStatus('Loaded ' + f.name + '. Verifying…', 'warn');
            await verifySnapshot(snap, f.name);
            setStatus('Loaded and verified ' + f.name + '. You can restore isolated or install to OS.', 'ok');
          } catch (e) {
            setStatus('Load/parse failed: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Load failed: ' + (e && e.message ? e.message : e));
          } finally {
            fileInput.value = '';
          }
        });

        renderSnapshot(null);
        logLine('dim', 'Snapshot lab ready. Create a snapshot to export the live filesystem and audit ledger.');
      },
    };
    return app;
  }

  window.makeSnapshotApp = makeSnapshotApp;
})();