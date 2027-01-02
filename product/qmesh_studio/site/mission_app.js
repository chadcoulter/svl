/* ================================================================
   QMinSky Mission Runner — audit → circuit → vault → independent check.

   Runs one deterministic mission through the real audit core, the real
   circuit core, and a real Vault app instance, then re-derives the result
   from raw data and writes a report to /tmp/mission_report.json.

   This is a browser simulation of the storage/quantum layers. The h86v2
   codec is the real C library compiled to wasm; the node network, QKD
   photon source, and filesystem are simulated in the page. No timing,
   energy, or hardware claims are made.
   ================================================================ */
(function () {
  if (window.makeMissionApp) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function hex(bytes) {
    return Array.from(new Uint8Array(bytes)).map(function (b) {
      return b.toString(16).padStart(2, '0');
    }).join('');
  }

  async function sha256Bytes(bytes) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return new Uint8Array(digest);
  }

  async function sha256Hex(bytes) {
    return hex(await sha256Bytes(bytes));
  }

  async function tryDecrypt(aesKeyRaw, iv, ct) {
    try {
      const key = await crypto.subtle.importKey('raw', aesKeyRaw, 'AES-GCM', false, ['decrypt']);
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, ct);
      return new Uint8Array(plain);
    } catch (e) {
      return null;
    }
  }

  function sameCounts(a, b) {
    const ka = Object.keys(a || {});
    const kb = Object.keys(b || {});
    if (ka.length !== kb.length) return false;
    return ka.every(function (k) { return (a[k] || 0) === (b[k] || 0); });
  }

  function waitFor(fn, timeout, label) {
    return new Promise(function (resolve, reject) {
      const start = Date.now();
      (function poll() {
        let ok = false;
        try { ok = fn(); } catch (e) { ok = false; }
        if (ok) return resolve(true);
        if (Date.now() - start > timeout) {
          return reject(new Error((label || 'condition') + ' timed out after ' + timeout + ' ms'));
        }
        setTimeout(poll, 50);
      })();
    });
  }

  function makeMissionApp(opts) {
    opts = opts || {};
    var app = {
      label: 'Mission Runner',
      icon: '▦',
      defaultWidth: 1280,
      defaultHeight: 900,
      baseMem: 4096,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.body = body;
        this.busy = false;
        this.result = null;
        this.receipts = [];
        this.logLines = [];
        this.stages = {
          audit: { state: 'pending', detail: 'waiting' },
          circuit: { state: 'pending', detail: 'waiting' },
          vault: { state: 'pending', detail: 'waiting' },
          verify: { state: 'pending', detail: 'waiting' }
        };

        body.innerHTML = '<div class="mission-app">' +
          '<div class="app-head">' +
            '<div><div class="app-title">Mission Runner</div>' +
            '<div class="app-sub">audit → circuit → vault → independent verification</div></div>' +
            '<div class="row">' +
              '<label class="app-hint"><input type="checkbox" data-clean checked /> clean ledger</label>' +
              '<button class="btn primary" data-act="run">Run mission</button>' +
              '<button class="btn" data-act="report">Write report</button>' +
              '<button class="btn danger" data-act="clear">Clear ledger</button>' +
            '</div>' +
          '</div>' +
          '<div class="app-pad">' +
            '<div class="mission-banner" data-banner>Ready. Run a clean mission to exercise the audit chain, Grover, Vault repair/reconstruction, and QKD key rotation.</div>' +

            '<div class="mission-grid">' +
              '<div class="mission-panel">' +
                '<div class="panel-title">Stages <span class="app-hint" data-stage-count></span></div>' +
                '<div data-stages></div>' +
              '</div>' +
              '<div class="mission-panel">' +
                '<div class="panel-title">Independent verification <span class="app-hint" data-verify-state>idle</span></div>' +
                '<pre class="audit-pre" data-verify>idle</pre>' +
              '</div>' +
            '</div>' +

            '<div class="mission-panel">' +
              '<div class="panel-title">Log <span class="app-hint" data-log-count></span></div>' +
              '<div class="log-box" data-log></div>' +
            '</div>' +

            '<div class="mission-panel">' +
              '<div class="panel-title">Receipts <span class="app-hint" data-receipt-count></span></div>' +
              '<div class="receipt-list" data-receipts></div>' +
            '</div>' +
          '</div>' +
        '</div>';

        this.el = {
          banner: body.querySelector('[data-banner]'),
          stages: body.querySelector('[data-stages]'),
          stageCount: body.querySelector('[data-stage-count]'),
          verify: body.querySelector('[data-verify]'),
          verifyState: body.querySelector('[data-verify-state]'),
          log: body.querySelector('[data-log]'),
          logCount: body.querySelector('[data-log-count]'),
          receipts: body.querySelector('[data-receipts]'),
          receiptCount: body.querySelector('[data-receipt-count]'),
          clean: body.querySelector('[data-clean]'),
          run: body.querySelector('[data-act="run"]'),
          report: body.querySelector('[data-act="report"]'),
          clear: body.querySelector('[data-act="clear"]')
        };

        body.addEventListener('click', function (e) {
          var b = e.target.closest('[data-act]');
          if (!b) return;
          var act = b.dataset.act;
          if (act === 'run') self.run();
          else if (act === 'report') self.writeReport();
          else if (act === 'clear') self.clearLedger();
        });

        this.render();
      },

      destroy: function () {
        this.body = null;
        this.el = null;
      },

      log: function (msg, cls) {
        this.logLines.push({ t: new Date(), msg: String(msg), cls: cls || 'info' });
        if (this.logLines.length > 300) this.logLines.shift();
        if (this.el && this.el.log) this.renderLog();
      },

      setStage: function (name, state, detail) {
        this.stages[name] = { state: state, detail: detail };
        this.renderStages();
      },

      setBanner: function (msg, cls) {
        if (!this.el || !this.el.banner) return;
        this.el.banner.className = 'mission-banner ' + (cls || 'ok');
        this.el.banner.textContent = msg;
      },

      setBusy: function (busy) {
        if (this.el && this.el.run) this.el.run.disabled = busy;
      },

      appendReceipt: function (action, meta, outputs) {
        if (!window.QMSAudit || !window.QMSAudit.append) throw new Error('audit core not loaded');
        var rc = window.QMSAudit.append(action, meta, [], outputs || []);
        if (!rc.ok) throw new Error('audit append failed: ' + rc.error);
        this.receipts.push(rc.receipt);
        this.log('receipt seq ' + rc.receipt.seq + ' · ' + action + ' · ' + rc.receipt.hash.slice(0, 20), 'ok');
        this.renderReceipts();
        return rc.receipt;
      },

      clearLedger: function () {
        if (!window.QMSAudit) return;
        if (!window.confirm('Clear every audit receipt? This cannot be undone.')) return;
        window.QMSAudit.clear();
        try { if (window.removePath) window.removePath('/tmp/audit_head.json'); } catch (e) { /* stale pin is optional */ }
        this.receipts = [];
        this.result = null;
        this.log('ledger cleared', 'warn');
        this.setBanner('Ledger cleared. Run a mission to start a fresh chain.', 'warn');
        this.render();
      },

      writeReport: function () {
        if (!this.result) {
          this.setBanner('No mission result yet. Run the mission first.', 'warn');
          return;
        }
        try {
          var json = JSON.stringify(this.result, null, 2);
          window.writeFile('/tmp/mission_report.json', json);
          var blob = new Blob([json], { type: 'application/json' });
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = 'mission_report.json';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
          this.setBanner('Report written to /tmp/mission_report.json and downloaded.', 'ok');
        } catch (e) {
          this.setBanner('Report failed: ' + e.message, 'bad');
        }
      },

      render: function () {
        this.renderStages();
        this.renderLog();
        this.renderReceipts();
      },

      renderStages: function () {
        if (!this.el || !this.el.stages) return;
        var app = this;
        var order = ['audit', 'circuit', 'vault', 'verify'];
        var names = { audit: 'Audit baseline', circuit: 'Grover circuit', vault: 'Vault corridor', verify: 'Independent check' };
        app.el.stages.innerHTML = order.map(function (k) {
          var s = app.stages[k] || { state: 'pending', detail: 'waiting' };
          var cls = s.state === 'ok' ? 'ok' : (s.state === 'bad' ? 'bad' : (s.state === 'warn' ? 'warn' : 'pending'));
          return '<div class="stage-card ' + cls + '">' +
            '<div class="stage-name">' + esc(names[k] || k) + '</div>' +
            '<div class="stage-state">[' + esc(s.state) + '] ' + esc(s.detail) + '</div>' +
          '</div>';
        }).join('');
        var done = order.filter(function (k) { return app.stages[k] && app.stages[k].state === 'ok'; }).length;
        if (app.el.stageCount) app.el.stageCount.textContent = done + '/4 ok';
        if (app.el.verifyState) {
          app.el.verifyState.textContent = app.stages.verify && app.stages.verify.state === 'ok'
            ? 'PASS'
            : (app.stages.verify && app.stages.verify.state === 'bad' ? 'FAIL' : 'running');
        }
      },

      renderLog: function () {
        if (!this.el || !this.el.log) return;
        this.el.log.textContent = this.logLines.slice(-200).map(function (e) {
          return e.t.toLocaleTimeString() + '  ' + e.msg;
        }).join('\n');
        if (this.el.logCount) this.el.logCount.textContent = this.logLines.length + ' events';
        if (this.el.receiptCount) this.el.receiptCount.textContent = this.receipts.length + ' mission receipts';
      },

      renderReceipts: function () {
        if (!this.el || !this.el.receipts) return;
        this.el.receipts.innerHTML = this.receipts.slice(-30).reverse().map(function (r) {
          return '<div class="receipt-row">' +
            '<span class="rr-seq">#' + esc(r.seq) + '</span>' +
            '<span class="rr-act">' + esc(r.action) + '</span>' +
            '<span class="rr-hash">' + esc(String(r.hash).slice(0, 20)) + '…</span>' +
          '</div>';
        }).join('') || '<div class="app-hint">No mission receipts yet.</div>';
        if (this.el.receiptCount) this.el.receiptCount.textContent = this.receipts.length + ' mission receipts';
      },

      run: async function () {
        if (this.busy) return;
        this.busy = true;
        this.setBusy(true);
        this.result = null;
        this.receipts = [];
        this.logLines = [];
        this.stages = {
          audit: { state: 'pending', detail: 'waiting' },
          circuit: { state: 'pending', detail: 'waiting' },
          vault: { state: 'pending', detail: 'waiting' },
          verify: { state: 'pending', detail: 'waiting' }
        };
        this.render();
        var clean = !!(this.el && this.el.clean && this.el.clean.checked);
        var vault = null;
        var hidden = null;
        var vaultName = 'mission-demo-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
        try {
          if (!window.QMSAudit) throw new Error('audit core not loaded');
          if (!window.QMSCircuit) throw new Error('circuit core not loaded');

          if (clean) {
            window.QMSAudit.clear();
            try { if (window.removePath) window.removePath('/tmp/audit_head.json'); } catch (e) { /* optional */ }
            this.log('clean ledger: audit log and stale pin reset; vault uses a fresh folder', 'warn');
          }

          this.setStage('audit', 'pending', 'baseline receipt + chain check');
          var start = this.appendReceipt('mission.start', {
            actor: 'mission',
            process: 'mission',
            clean: clean,
            startedAt: new Date().toISOString(),
            plan: {
              circuit: { n: 4, target: '0101', shots: 4096, seed: 1234 },
              vault: { file: vaultName }
            }
          }, []);
          var audit0 = window.QMSAudit.verify(undefined, true);
          if (!audit0.ok) throw new Error('audit baseline failed: ' + (audit0.firstError && audit0.firstError.error));
          this.setStage('audit', 'ok', audit0.count + ' receipts · chain ok · files ok');
          this.log('audit baseline ok: ' + audit0.count + ' receipts', 'ok');

          this.setStage('circuit', 'pending', 'Grover 4 target 0101 · 4096 shots · seed 1234');
          var C = window.QMSCircuit;
          var spec = C.groverSpec(4, 5);
          var t0 = performance.now();
          var r = C.run(spec, 4096, 1234);
          var ms = performance.now() - t0;
          var st = C.simulate(spec);
          var probs = new Array(st.re.length);
          var sum = 0;
          for (var i = 0; i < st.re.length; i++) {
            var p = st.re[i] * st.re[i] + st.im[i] * st.im[i];
            probs[i] = p;
            sum += p;
          }
          var idx = C.indexOfBits(r.target);
          var targetProb = probs[idx];
          var r2 = C.run(spec, r.shots, r.seed);
          var countsRepeat = sameCounts(r.counts, r2.counts);
          var bloch = [];
          var blochOk = true;
          for (var q = 0; q < spec.n; q++) {
            var b = C.bloch(st, spec.n, q);
            var norm = Math.sqrt(b.x * b.x + b.y * b.y + b.z * b.z);
            var purity = Math.abs(b.p0 + b.p1 - 1);
            var zMismatch = Math.abs(b.z - (b.p0 - b.p1));
            bloch.push({ q: q, x: b.x, y: b.y, z: b.z, p0: b.p0, p1: b.p1, norm: norm, purity: purity, zMismatch: zMismatch });
            // A qubit of an entangled state can be mixed: the Bloch vector must
            // lie inside the unit ball and the diagonal probabilities must sum to 1.
            // Unit length is only required for a pure product qubit, not here.
            if (norm > 1 + 1e-9 || purity > 1e-9 || zMismatch > 1e-9) blochOk = false;
          }
          if (Math.abs(sum - 1) > 1e-9) throw new Error('statevector probabilities sum to ' + sum);
          if (Math.abs(targetProb - r.targetProb) > 1e-12) throw new Error('target probability mismatch: ' + targetProb + ' vs ' + r.targetProb);
          if (!countsRepeat) throw new Error('seeded rerun counts differ');
          if (r.targetCount < Math.floor(r.shots * 0.9)) throw new Error('Grover target share below 90%: ' + r.targetCount + '/' + r.shots);
          if (!blochOk) throw new Error('Bloch vector is not unit length');

          var circuit = {
            spec: { n: spec.n, gates: spec.gates, meta: spec.meta },
            shots: r.shots,
            seed: r.seed,
            target: r.target,
            targetProb: r.targetProb,
            targetCount: r.targetCount,
            iterations: spec.meta.iterations,
            gateCount: spec.gates.length,
            top: r.top.slice(0, 8),
            counts: r.counts,
            bloch: bloch,
            ms: ms,
            checks: {
              stateSum: sum,
              targetProbMatch: Math.abs(targetProb - r.targetProb) <= 1e-12,
              countsRepeat: countsRepeat,
              blochOk: blochOk
            }
          };
          this.appendReceipt('mission.circuit', {
            actor: 'mission',
            process: 'circuit',
            n: spec.n,
            gateCount: spec.gates.length,
            shots: r.shots,
            seed: r.seed,
            target: r.target,
            targetProb: r.targetProb,
            targetCount: r.targetCount,
            iterations: spec.meta.iterations,
            grover: true,
            top: r.top.slice(0, 8),
            counts: r.counts,
            bloch: bloch,
            ms: ms,
            checks: circuit.checks
          }, []);
          this.setStage('circuit', 'ok',
            'target ' + r.target + ' = ' + r.targetCount + '/' + r.shots +
            ' (' + (r.targetProb * 100).toFixed(2) + '%) · ' + spec.gates.length + ' gates · ' + ms.toFixed(1) + ' ms');
          this.log('circuit ok: target ' + r.target + ' ' + r.targetCount + '/' + r.shots + ' · ' + spec.gates.length + ' gates', 'ok');

          this.setStage('vault', 'pending', 'BB84 key → write → corrupt → repair → kill 2 → reconstruct → rotate');
          vault = window.makeVault({});
          hidden = document.createElement('div');
          hidden.style.display = 'none';
          document.body.appendChild(hidden);
          vault.mount(hidden, {});
          await waitFor(function () {
            return vault.h86 && vault.state.keys && vault.state.qkd && vault.state.qkd.status === 'accepted';
          }, 20000, 'vault BB84 exchange');
          var qkd = { qber: vault.state.qkd.qber, kept: vault.state.qkd.kept, total: vault.state.qkd.total, fingerprint: vault.state.qkd.fingerprint };

          var plain = new TextEncoder().encode(JSON.stringify({
            mission: 'qminsky-vault-corridor',
            note: 'Mission runner evidence: erasure-coded, h86v2-certified, QKD-protected file.',
            created: new Date().toISOString()
          }));
          await vault.writeFile(vaultName, plain);
          await waitFor(function () { return vault.state.file && vault.state.file.name === vaultName; }, 10000, 'vault write');
          var folder = vault.state.file.folder;
          var manifestText = window.readFile(folder + '/manifest.json');
          if (manifestText === null) throw new Error('vault manifest missing');
          var manifest = JSON.parse(manifestText);
          var shardNames = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'P0', 'P1'];
          var shardOk = shardNames.every(function (n) {
            var t = window.readFile(folder + '/' + n);
            return t !== null && t.length > 0;
          });
          if (!shardOk) throw new Error('vault shard files missing');
          if (manifest.size !== plain.length) throw new Error('vault manifest size mismatch');
          if (manifest.sha256 !== hex(await sha256Bytes(plain))) throw new Error('vault manifest hash mismatch');

          vault.corruptDataShard();
          await vault.readFile();
          await waitFor(function () { return vault.state.lastCert && vault.state.lastCert.count >= 1; }, 10000, 'vault repair');
          var repaired = {
            count: vault.state.lastCert ? vault.state.lastCert.count : 0,
            check: vault.state.lastCert ? vault.state.lastCert.check : 0
          };
          if (repaired.count < 1 || repaired.check !== 1) throw new Error('vault certificate repair not verified');

          vault.killNodes(2);
          await waitFor(function () {
            return vault.state.nodes.filter(function (n) { return !n.online; }).length === 2;
          }, 10000, 'vault node loss');
          await vault.readFile();
          var onlineAfter = vault.state.nodes.filter(function (n) { return n.online; }).length;
          if (onlineAfter !== 8) throw new Error('vault reconstruction did not restore all 8 nodes');
          var reconstructedHash = hex(await sha256Bytes(vault.state.file.plain));
          if (reconstructedHash !== manifest.sha256) throw new Error('vault reconstructed plaintext hash mismatch');

          var oldKey = vault.state.fileKey;
          var oldFp = oldKey.fingerprint;
          var rotOk = await vault.rotateKey(true);
          if (!rotOk) throw new Error('vault key rotation failed');
          var newKey = vault.state.fileKey;
          if (!newKey || newKey.fingerprint === oldFp) throw new Error('vault key rotation did not change key');

          var manifestAfter = JSON.parse(window.readFile(folder + '/manifest.json'));
          if (manifestAfter.sha256 !== manifest.sha256) throw new Error('vault manifest hash changed after rotation');
          if (manifestAfter.keyFingerprint !== newKey.fingerprint) throw new Error('vault manifest key fingerprint did not follow rotation');

          var ct = vault.state.file.ct;
          var iv = vault.state.file.iv;
          var oldPlain = await tryDecrypt(oldKey.aesKey, iv, ct);
          var newPlain = await tryDecrypt(newKey.aesKey, iv, ct);
          if (oldPlain) throw new Error('old vault key still decrypts the rotated ciphertext');
          if (!newPlain) throw new Error('new vault key failed to decrypt the rotated ciphertext');
          var newHash = hex(await sha256Bytes(newPlain));
          if (newHash !== manifestAfter.sha256) throw new Error('rotated vault plaintext hash mismatch');

          var vaultResult = {
            folder: folder,
            file: vaultName,
            size: plain.length,
            manifestSha: manifestAfter.sha256,
            manifestKeyFingerprint: manifestAfter.keyFingerprint,
            shards: shardNames,
            shardOk: shardOk,
            qkd: qkd,
            repaired: repaired,
            reconstructed: { missing: 2, onlineAfter: onlineAfter, sha256: reconstructedHash },
            oldKeyFp: oldFp,
            newKeyFp: newKey.fingerprint,
            oldKeyRejected: !oldPlain,
            newKeyDecrypts: !!newPlain,
            rotatedHash: newHash
          };
          this.appendReceipt('mission.vault', {
            actor: 'mission',
            process: 'vault',
            folder: folder,
            file: vaultName,
            size: plain.length,
            manifestSha: manifestAfter.sha256,
            manifestKeyFingerprint: manifestAfter.keyFingerprint,
            shards: shardNames,
            shardOk: shardOk,
            qkd: qkd,
            repaired: repaired,
            reconstructed: vaultResult.reconstructed,
            oldKeyFp: oldFp,
            newKeyFp: newKey.fingerprint,
            oldKeyRejected: vaultResult.oldKeyRejected,
            newKeyDecrypts: vaultResult.newKeyDecrypts,
            rotatedHash: newHash
          }, []);
          this.setStage('vault', 'ok',
            'wrote ' + plain.length + ' B · repaired ' + repaired.count +
            ' · rebuilt 2 · rotated ' + oldFp.slice(0, 12) + '→' + newKey.fingerprint.slice(0, 12) +
            ' · old key rejected');
          this.log('vault ok: repaired ' + repaired.count + ' · rebuilt 2 · rotated key · old key rejected', 'ok');

          try { vault.destroy(); } catch (e) { /* cleanup only */ }
          hidden.remove();

          this.setStage('verify', 'pending', 'recompute circuit, decrypt with both keys, recheck audit chain');
          var auditFinal = window.QMSAudit.verify(undefined, true);
          var checks = {
            auditChain: auditFinal.ok,
            auditCount: auditFinal.count,
            circuitTargetProbability: targetProb,
            circuitTargetProbabilityMatch: Math.abs(targetProb - r.targetProb) <= 1e-12,
            circuitCountsRepeat: countsRepeat,
            circuitBlochOk: blochOk,
            circuitTargetShare: r.targetCount / r.shots,
            circuitTargetShareOk: r.targetCount >= Math.floor(r.shots * 0.9),
            vaultShardsPresent: shardOk,
            vaultManifestHash: manifestAfter.sha256,
            vaultNewKeyHash: newHash,
            vaultNewKeyHashMatches: newHash === manifestAfter.sha256,
            vaultOldKeyRejected: !oldPlain,
            vaultRepaired: repaired.count >= 1 && repaired.check === 1,
            vaultReconstructed: onlineAfter === 8 && reconstructedHash === manifestAfter.sha256
          };
          var boolKeys = [
            'auditChain', 'circuitTargetProbabilityMatch', 'circuitCountsRepeat',
            'circuitBlochOk', 'circuitTargetShareOk', 'vaultShardsPresent',
            'vaultNewKeyHashMatches', 'vaultOldKeyRejected', 'vaultRepaired', 'vaultReconstructed'
          ];
          var pass = boolKeys.every(function (k) { return checks[k] === true; });
          if (this.el.verify) this.el.verify.textContent = JSON.stringify(checks, null, 2);
          if (!pass) throw new Error('independent verification failed: ' + JSON.stringify(checks));

          this.appendReceipt('mission.verify', {
            actor: 'mission',
            process: 'verify',
            pass: true,
            checks: checks,
            circuit: {
              target: r.target, targetProb: r.targetProb, targetCount: r.targetCount,
              shots: r.shots, seed: r.seed, gateCount: spec.gates.length
            },
            vault: {
              folder: folder,
              manifestSha: manifestAfter.sha256,
              oldKeyFp: oldFp,
              newKeyFp: newKey.fingerprint
            },
            audit: {
              count: auditFinal.count,
              lastHash: auditFinal.last ? auditFinal.last.hash : null
            }
          }, []);

          var finalAudit2 = window.QMSAudit.verify(undefined, true);
          if (!finalAudit2.ok) throw new Error('final audit verification failed');

          var reportChecks = Object.assign({}, checks, {
            auditCount: finalAudit2.count,
            auditCountBeforeVerify: auditFinal.count
          });
          if (this.el.verify) this.el.verify.textContent = JSON.stringify(reportChecks, null, 2);

          var report = {
            ok: true,
            mission: 'qminsky-vault-corridor',
            startedAt: start ? start.ts : null,
            finishedAt: new Date().toISOString(),
            clean: clean,
            circuit: {
              n: spec.n, target: r.target, targetProb: r.targetProb, targetCount: r.targetCount,
              shots: r.shots, seed: r.seed, iterations: spec.meta.iterations,
              gateCount: spec.gates.length, ms: ms, checks: circuit.checks
            },
            vault: vaultResult,
            checks: reportChecks,
            audit: {
              count: finalAudit2.count,
              lastHash: finalAudit2.last ? finalAudit2.last.hash : null,
              lastAction: finalAudit2.last ? finalAudit2.last.action : null
            },
            receipts: this.receipts.slice()
          };
          this.result = report;
          try { window.writeFile('/tmp/mission_report.json', JSON.stringify(report, null, 2)); }
          catch (e) { this.log('could not write /tmp/mission_report.json: ' + e.message, 'warn'); }

          this.setStage('verify', 'ok', 'all independent checks passed');
          this.render();
          this.setBanner('PASS — mission complete. ' + finalAudit2.count + ' receipts. Report at /tmp/mission_report.json', 'ok');
          this.log('PASS: all checks passed; report written.', 'ok');
        } catch (err) {
          this.result = { ok: false, error: err && err.message ? err.message : String(err) };
          try {
            if (window.QMSAudit && window.QMSAudit.append) {
              var frc = window.QMSAudit.append('mission.fail', {
                actor: 'mission',
                process: 'mission',
                error: this.result.error,
                clean: clean
              }, [], []);
              if (frc.ok) this.receipts.push(frc.receipt);
            }
          } catch (e) { /* log the failure without a receipt */ }
          this.setStage('verify', 'bad', this.result.error);
          this.render();
          this.setBanner('FAIL — ' + this.result.error, 'bad');
          this.log('FAIL: ' + this.result.error, 'bad');
        } finally {
          if (vault) { try { vault.destroy(); } catch (e) { /* cleanup only */ } }
          if (hidden && hidden.parentNode) hidden.remove();
          this.busy = false;
          this.setBusy(false);
          this.render();
        }
      }
    };
    return app;
  }

  window.makeMissionApp = makeMissionApp;
})();