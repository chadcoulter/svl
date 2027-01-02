/* QMinSky Chaos Mode — inject real Vault faults and non-destructive ledger
 * drills, then show the independent verifier catching and recovering from each.
 *
 * Vault faults are real on a hidden vault instance: corrupt a shard, kill
 * two nodes, rotate the key. Ledger drills run on clones (or the modify-file
 * drill restores its target), so the live audit chain is not destroyed.
 */
(function () {
  if (window.makeChaosApp) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }
  function hex(bytes) {
    return Array.from(new Uint8Array(bytes)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  async function sha256Bytes(bytes) {
    const buf = await crypto.subtle.digest('SHA-256', bytes);
    return hex(buf);
  }
  function waitFor(fn, ms, label) {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        let v;
        try { v = fn(); } catch (e) { v = false; }
        if (v) return resolve(v);
        if (Date.now() - t0 > ms) return reject(new Error('timeout: ' + (label || 'condition')));
        setTimeout(tick, 50);
      };
      tick();
    });
  }
  function unb64(s) {
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function asBytes(x) { return x instanceof Uint8Array ? x : unb64(String(x)); }
  async function tryDecrypt(keyRaw, iv, ct) {
    try {
      const key = await crypto.subtle.importKey('raw', keyRaw, 'AES-GCM', false, ['decrypt']);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: asBytes(iv) }, key, asBytes(ct));
      return new TextDecoder().decode(pt);
    } catch (e) { return null; }
  }
  function receipt(action, meta, inputs, outputs) {
    if (!window.QMSAudit || typeof window.QMSAudit.append !== 'function') return { ok: false, error: 'audit core unavailable' };
    try { return window.QMSAudit.append(action, meta || {}, inputs || [], outputs || []); }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  }

  function makeChaosApp(opts) {
    opts = opts || {};
    const app = {
      label: 'Chaos Mode',
      icon: '✹',
      defaultWidth: 1180,
      defaultHeight: 820,
      baseMem: 3072,

      mount: function (body, win) {
        const self = this;
        this.win = win;
        this.body = body;

        const state = {
          vault: null,
          hidden: null,
          folder: null,
          name: null,
          manifest: null,
          baseline: null,
          results: [],
          running: false,
        };

        body.innerHTML = '<div class="lab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">Chaos Mode</div>' +
            '<div class="lab-sub">real shard corruption · node loss · key rotation · non-destructive ledger drills · independent verification</div></div>' +
            '<div class="lab-actions">' +
              '<button class="lab-btn primary" data-act="full">Run full chaos</button>' +
              '<button class="lab-btn" data-act="reset">Reset clean vault</button>' +
              '<button class="lab-btn" data-act="repair">Corrupt / repair</button>' +
              '<button class="lab-btn" data-act="reconstruct">Kill 2 / reconstruct</button>' +
              '<button class="lab-btn" data-act="rotate">Rotate key</button>' +
              '<button class="lab-btn" data-act="drills">Ledger drills</button>' +
              '<button class="lab-btn" data-act="verify">Verify all</button>' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Idle. Run full chaos, or step through the faults.</div>' +
          '<div class="lab-grid">' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Fault / recovery log</div><span class="lab-pill lab-mono" data-count>0</span></div>' +
              '<div class="lab-checks" data-results></div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Vault / ledger state</div><span class="lab-mono lab-dim" data-state>—</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Vault folder</dt><dd data-folder class="lab-mono">—</dd>' +
                '<dt>File</dt><dd data-file class="lab-mono">—</dd>' +
                '<dt>Manifest SHA-256</dt><dd data-manifest class="lab-mono">—</dd>' +
                '<dt>Nodes online</dt><dd data-nodes>—</dd>' +
                '<dt>Audit receipts</dt><dd data-audit>—</dd>' +
                '<dt>Last verifier error</dt><dd data-last-error>—</dd>' +
              '</dl>' +
              '<div class="lab-muted" style="margin-top:8px">Vault faults are applied to a hidden vault instance and repaired/reconstructed live. Ledger drills run on clones; the modify-file drill restores its target. The live chain is never truncated by the drill.</div>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Event log</div><span class="lab-mono lab-dim">receipts appended to the audit ledger</span></div>' +
            '<pre class="lab-log" data-log></pre>' +
          '</div>' +
        '</div>';

        const $ = (sel) => body.querySelector(sel);
        const statusEl = $('[data-status]');
        const countEl = $('[data-count]');
        const resultsEl = $('[data-results]');
        const folderEl = $('[data-folder]');
        const fileEl = $('[data-file]');
        const manifestEl = $('[data-manifest]');
        const nodesEl = $('[data-nodes]');
        const auditEl = $('[data-audit]');
        const lastErrorEl = $('[data-last-error]');
        const logEl = $('[data-log]');

        function setStatus(text, cls) {
          statusEl.className = 'lab-status' + (cls ? ' ' + cls : '');
          statusEl.textContent = text;
        }
        function logLine(kind, text) {
          const line = document.createElement('div');
          line.className = kind || '';
          line.textContent = text;
          logEl.appendChild(line);
          while (logEl.childNodes.length > 200) logEl.removeChild(logEl.firstChild);
        }
        function renderResults() {
          countEl.textContent = String(state.results.length);
          if (!state.results.length) {
            resultsEl.innerHTML = '<div class="lab-muted">No fault runs yet.</div>';
            return;
          }
          resultsEl.innerHTML = state.results.map((r) =>
            '<div class="lab-check"><span class="ck">' + esc(r.name) + '</span>' +
            '<span class="cv ' + (r.ok ? 'ok' : 'bad') + '">' + (r.ok ? 'PASS' : esc(r.detail || 'FAIL')) + '</span></div>'
          ).join('');
        }
        function renderState() {
          folderEl.textContent = state.folder ? state.folder : '—';
          fileEl.textContent = state.name ? state.name : '—';
          manifestEl.textContent = state.manifest ? short(state.manifest.sha256, 24) : '—';
          let online = '—';
          if (state.vault && state.vault.state && state.vault.state.nodes) {
            online = state.vault.state.nodes.filter((n) => n.online).length + '/' + state.vault.state.nodes.length;
          }
          nodesEl.textContent = online;
          auditEl.textContent = window.QMSAudit ? window.QMSAudit.status().count : '—';
          lastErrorEl.textContent = state.lastError ? state.lastError : '—';
        }
        function setBusy(busy) {
          state.running = busy;
          document.querySelectorAll('[data-act]').forEach((b) => { if (b.dataset.act !== 'full') b.disabled = busy; });
          renderResults();
        }
        function addResult(name, ok, detail) {
          state.results.push({ name, ok: !!ok, detail: detail || '' });
          renderResults();
        }
        function manifestBinding() {
          try { return window.QMSAudit.fileBinding(state.folder + '/manifest.json'); }
          catch (e) { return { path: state.folder + '/manifest.json', sha256: state.manifest ? state.manifest.sha256 : '' }; }
        }

        async function ensureVault() {
          if (state.vault && state.folder && window.readFile(state.folder + '/manifest.json')) return state.vault;
          destroyVault();
          const hidden = document.createElement('div');
          hidden.style.display = 'none';
          document.body.appendChild(hidden);
          const vault = window.makeVault({});
          vault.mount(hidden, {});
          await waitFor(() => vault.h86 && vault.state.keys && vault.state.qkd && vault.state.qkd.status === 'accepted', 20000, 'vault BB84');
          const name = 'chaos-evidence-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
          const plain = new TextEncoder().encode(JSON.stringify({
            chaos: 'qminsky-fault-lab',
            note: 'Real erasure-coded file: corrupt shard, kill nodes, rotate key, verify reconstruction.',
            created: new Date().toISOString(),
          }));
          await vault.writeFile(name, plain);
          await waitFor(() => vault.state.file && vault.state.file.name === name, 10000, 'vault write');
          const folder = vault.state.file.folder;
          const manifestText = window.readFile(folder + '/manifest.json');
          if (manifestText === null) throw new Error('vault manifest missing');
          const manifest = JSON.parse(manifestText);
          if (manifest.sha256 !== await sha256Bytes(plain)) throw new Error('vault manifest hash mismatch');
          state.vault = vault;
          state.hidden = hidden;
          state.folder = folder;
          state.name = name;
          state.manifest = manifest;
          state.baseline = plain;
          state.lastError = null;
          renderState();
          return vault;
        }
        function destroyVault() {
          if (state.vault) { try { state.vault.destroy(); } catch (e) { /* cleanup */ } }
          if (state.hidden && state.hidden.parentNode) state.hidden.remove();
          state.vault = null;
          state.hidden = null;
          state.folder = null;
          state.name = null;
          state.manifest = null;
          state.baseline = null;
          renderState();
        }

        async function corruptRepair() {
          await ensureVault();
          const vault = state.vault;
          vault.corruptDataShard();
          await vault.readFile();
          await waitFor(() => vault.state.lastCert && vault.state.lastCert.count >= 1, 10000, 'vault repair');
          const cert = vault.state.lastCert;
          if (cert.count < 1 || cert.check !== 1) throw new Error('repair certificate not verified: ' + JSON.stringify(cert));
          addResult('Corrupt shard → repair', true, 'repaired ' + cert.count + ' · check ' + cert.check);
          logLine('ok', 'Corrupted a data shard; repair certificate count=' + cert.count + ' check=' + cert.check + '.');
          receipt('chaos.repair', { folder: state.folder, file: state.name, repaired: cert.count, check: cert.check }, [], [{ stream: 'chaos.repair', sha256: 'repaired-' + cert.count + '-check-' + cert.check }]);
        }

        async function killReconstruct() {
          await ensureVault();
          const vault = state.vault;
          vault.killNodes(2);
          await waitFor(() => vault.state.nodes.filter((n) => !n.online).length === 2, 10000, 'vault node loss');
          await vault.readFile();
          const onlineAfter = vault.state.nodes.filter((n) => n.online).length;
          if (onlineAfter !== 8) throw new Error('reconstruction did not restore all 8 nodes (online ' + onlineAfter + ')');
          const reconstructedHash = await sha256Bytes(vault.state.file.plain);
          if (reconstructedHash !== state.manifest.sha256) throw new Error('reconstructed plaintext hash mismatch');
          addResult('Kill 2 → reconstruct', true, 'missing 2 · online ' + onlineAfter + ' · sha ' + short(reconstructedHash, 12));
          logLine('ok', 'Killed 2 nodes; reconstructed all 8; plaintext SHA-256 matches manifest ' + short(reconstructedHash, 16) + '.');
          receipt('chaos.reconstruct', { folder: state.folder, file: state.name, missing: 2, onlineAfter, sha256: reconstructedHash }, [], [{ stream: 'chaos.reconstruct', sha256: reconstructedHash }]);
        }

        async function rotateKey() {
          await ensureVault();
          const vault = state.vault;
          const oldKey = vault.state.fileKey;
          const oldFp = oldKey.fingerprint;
          const oldIv = vault.state.file.iv;
          const oldCt = vault.state.file.ct;
          const rotOk = await vault.rotateKey(true);
          if (!rotOk) throw new Error('vault key rotation failed');
          const newKey = vault.state.fileKey;
          if (!newKey || newKey.fingerprint === oldFp) throw new Error('rotation did not change key');
          const newIv = vault.state.file.iv;
          const newCt = vault.state.file.ct;
          const ctSame = oldCt.length === newCt.length && oldCt.every(function (v, i) { return v === newCt[i]; });
          logLine('warn', 'rotate debug: ' + short(oldFp, 12) + '→' + short(newKey.fingerprint, 12) + ' · oldCt=' + oldCt.length + 'B newCt=' + newCt.length + 'B same=' + ctSame);
          const oldPlain = await tryDecrypt(oldKey.aesKey, newIv, newCt);
          const newPlain = await tryDecrypt(newKey.aesKey, newIv, newCt);
          if (oldPlain) throw new Error('old vault key still decrypts the rotated ciphertext');
          if (!newPlain) throw new Error('new vault key failed to decrypt the rotated ciphertext');
          const newHash = await sha256Bytes(new TextEncoder().encode(newPlain));
          if (newHash !== state.manifest.sha256) throw new Error('rotated plaintext hash mismatch');
          addResult('Rotate key / old rejected', true, oldFp.slice(0, 12) + '→' + newKey.fingerprint.slice(0, 12) + ' · old rejected');
          logLine('ok', 'Rotated key ' + short(oldFp, 16) + '→' + short(newKey.fingerprint, 16) + '; old key rejected, new key decrypts and matches.');
          receipt('chaos.rotate', { folder: state.folder, file: state.name, oldKeyFp: oldFp, newKeyFp: newKey.fingerprint, oldKeyRejected: !oldPlain, newKeyDecrypts: !!newPlain, rotatedHash: newHash }, [], [{ stream: 'chaos.rotate', sha256: newHash }]);
        }

        async function ledgerDrills() {
          const kinds = ['edit-output', 'drop-entry', 'truncate', 'replay', 'modify-file'];
          const rows = [];
          for (const kind of kinds) {
            const d = window.QMSAudit.drill(kind);
            const ok = !!(d && d.detected);
            rows.push({ kind, ok, breakAt: d && d.breakAt ? d.breakAt.error || JSON.stringify(d.breakAt) : (d && d.error) || 'no detection' });
            addResult('Ledger drill: ' + kind, ok, ok ? (d.breakAt ? d.breakAt.error : 'detected') : (d && d.error) || 'not detected');
            logLine(ok ? 'ok' : 'bad', 'Drill ' + kind + ': ' + (ok ? 'DETECTED ' + (d.breakAt ? d.breakAt.error : '') : 'MISSED') + (d && d.detail ? ' — ' + d.detail : ''));
          }
          receipt('chaos.ledger-drills', { rows }, [], [{ stream: 'chaos.ledger-drills', sha256: window.QMSAudit.hashText(JSON.stringify(rows)) }]);
          if (!rows.every((r) => r.ok)) throw new Error('one or more ledger drills were not detected: ' + JSON.stringify(rows));
        }

        async function verifyAll() {
          await ensureVault();
          const vault = state.vault;
          const audit = window.QMSAudit.verify(undefined, true);
          const shardNames = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'P0', 'P1'];
          const shardOk = shardNames.every((n) => {
            const t = window.readFile(state.folder + '/' + n);
            return t !== null && t.length > 0;
          });
          const manifestAfter = JSON.parse(window.readFile(state.folder + '/manifest.json'));
          const plain = await vault.readFile();
          const plainHash = await sha256Bytes(vault.state.file.plain);
          const checks = {
            auditChain: audit.ok,
            auditCount: audit.count,
            shardsPresent: shardOk,
            manifestStable: manifestAfter.sha256 === state.manifest.sha256,
            plainHashMatches: plainHash === state.manifest.sha256,
            nodesOnline: vault.state.nodes.filter((n) => n.online).length === 8,
          };
          const ok = Object.keys(checks).every((k) => checks[k] === true || typeof checks[k] === 'number');
          addResult('Verify all', ok, ok ? ('audit ' + audit.count + ' · shards ' + (shardOk ? 'ok' : 'missing') + ' · hash ok · nodes 8/8') : JSON.stringify(checks));
          logLine(ok ? 'ok' : 'bad', 'Final verification: ' + JSON.stringify(checks));
          receipt('chaos.verify', { checks: checks, auditCount: audit.count, auditLast: audit.last ? audit.last.hash : null }, [], [manifestBinding()]);
          if (!ok) throw new Error('final verification failed: ' + JSON.stringify(checks));
        }

        async function runFull() {
          if (state.running) return;
          setBusy(true);
          setStatus('Running full chaos: clean vault → shard repair → node reconstruction → key rotation → ledger drills → verify.', 'warn');
          try {
            if (window.QMSAudit && window.QMSAudit.clear) {
            window.QMSAudit.clear();
            logLine('dim', 'Audit ledger cleared for a clean chaos run.');
          }
          destroyVault();
            await ensureVault();
            await corruptRepair();
            await killReconstruct();
            await rotateKey();
            await ledgerDrills();
            await verifyAll();
            setStatus('Full chaos complete: all faults detected/recovered and final verification passed.', 'ok');
            logLine('ok', 'FULL CHAOS PASS.');
          } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            state.lastError = msg;
            addResult('Run full chaos', false, msg);
            setStatus('Full chaos failed: ' + msg, 'bad');
            logLine('bad', 'FULL CHAOS FAIL: ' + msg);
          } finally {
            setBusy(false);
            renderState();
          }
        }

        async function runStep(act) {
          if (state.running) return;
          setBusy(true);
          setStatus('Running ' + act + '…', 'warn');
          try {
            if (act === 'repair') await corruptRepair();
            else if (act === 'reconstruct') await killReconstruct();
            else if (act === 'rotate') await rotateKey();
            else if (act === 'drills') await ledgerDrills();
            else if (act === 'verify') await verifyAll();
            else if (act === 'reset') {
              destroyVault();
              await ensureVault();
              addResult('Reset clean vault', true, state.folder + ' · ' + state.name);
              setStatus('Clean vault ready: ' + state.folder + ' · ' + state.name, 'ok');
              logLine('ok', 'Reset clean vault: ' + state.folder + ' / ' + state.name + '.');
            }
            setStatus('Step complete: ' + act + '.', 'ok');
          } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            state.lastError = msg;
            addResult('Step: ' + act, false, msg);
            setStatus('Step failed: ' + msg, 'bad');
            logLine('bad', 'Step failed: ' + act + ' — ' + msg);
          } finally {
            setBusy(false);
            renderState();
          }
        }

        body.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'full') runFull();
          else runStep(act);
        });

        renderResults();
        renderState();
        logLine('dim', 'Chaos Mode ready. Vault faults are real; ledger drills are non-destructive.');
      },
    };
    return app;
  }

  window.makeChaosApp = makeChaosApp;
})();