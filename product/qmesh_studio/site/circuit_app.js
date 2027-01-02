/* ================================================================
   QMinSky Circuit Studio app — build/run a circuit on the classical
   statevector simulator, inspect counts and Bloch vectors, and append
   a receipt to the audit ledger.  Classical simulation, not hardware.
   ================================================================ */
(function () {
  if (window.makeCircuitApp) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(h, n) { return h ? String(h).slice(0, n || 16) + '…' : '—'; }
  function pct(x) { return (x == null ? '—' : (x * 100).toFixed(1) + '%'); }

  function makeCircuitApp(opts) {
    opts = opts || {};

    function targetStat(r) {
      var sampleProb = r.shots > 0 ? r.targetCount / r.shots : 0;
      var exact = (r.targetProb != null && Math.abs(sampleProb - r.targetProb) > 1e-9)
        ? ' · exact ' + pct(r.targetProb) : '';
      return r.targetCount + '/' + r.shots + ' (' + pct(sampleProb) + ' sample' + exact + ')';
    }

    var app = {
      label: 'Circuit Studio',
      icon: '⌁',
      defaultWidth: 1240,
      defaultHeight: 860,
      baseMem: 3072,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.body = body;
        this.n = 4;
        this.gates = [];
        this.meta = null;
        this.pending = null;
        this.control = null;
        this.result = null;
        this.receipt = null;
        this.lastSpec = null;
        this.seed = 1234;

        body.innerHTML = '<div class="circuit-app">' +
          '<div class="app-head">' +
            '<div><div class="app-title">Circuit Studio</div><div class="app-sub">classical statevector · Grover search · Bloch spheres · audit receipt</div></div>' +
            '<div class="row">' +
              '<span class="pill-soft" data-status>core not loaded</span>' +
              '<button class="btn" data-act="preset-bell">Bell</button>' +
              '<button class="btn" data-act="preset-grover">Grover 4</button>' +
              '<button class="btn" data-act="preset-ghz">GHZ 3</button>' +
              '<button class="btn" data-act="clear">Clear</button>' +
              '<button class="btn primary" data-act="run">Run</button>' +
            '</div>' +
          '</div>' +
          '<div class="app-pad">' +
            '<div class="circuit-banner" data-banner></div>' +

            '<div class="circuit-grid">' +
              '<div class="circuit-panel">' +
                '<div class="panel-title">Circuit <span class="app-hint" data-gatecount></span></div>' +
                '<div class="circuit-palette" data-palette></div>' +
                '<div class="circuit-angle">' +
                  '<span>θ</span><input data-angle type="number" step="0.1" value="1.5708" aria-label="rotation angle" />' +
                  '<span class="app-hint">used by RX / RY / RZ</span>' +
                '</div>' +
                '<div class="circuit-wires" data-wires></div>' +
                '<div class="app-hint circuit-hint" data-hint>Pick a gate, then click a qubit wire. CNOT/CZ/SWAP: click control, then target. Click a chip to remove it.</div>' +
                '<div class="circuit-grover">' +
                  '<span>Grover</span>' +
                  '<input data-grover-n type="number" min="2" max="8" value="4" aria-label="Grover qubits" />' +
                  '<span>target</span>' +
                  '<input data-grover-target type="text" value="5" aria-label="Grover target" />' +
                  '<button class="btn" data-act="grover-build">Build Grover</button>' +
                '</div>' +
              '</div>' +

              '<div class="circuit-panel">' +
                '<div class="panel-title">Results <span class="app-hint" data-resultstatus>not run</span></div>' +
                '<div data-summary><div class="empty">Build a circuit or load a preset, then Run.</div></div>' +
                '<div class="circuit-shots"><span>shots</span><input data-shots type="number" min="0" max="100000" value="1024" aria-label="measurement shots" />' +
                '<span class="app-hint">seeded sample · seed 1234</span></div>' +
                '<div class="circuit-counts" data-counts></div>' +
                '<div class="bloch-head">Bloch vectors <span class="app-hint">partial trace of the final statevector</span></div>' +
                '<div class="bloch-grid" data-bloch></div>' +
              '</div>' +
            '</div>' +

            '<div class="circuit-panel">' +
              '<div class="panel-title">Process trace <span class="app-hint">simulated OS process — not hardware timing</span></div>' +
              '<pre class="circuit-pre" data-trace>idle</pre>' +
            '</div>' +

            '<div class="circuit-panel">' +
              '<div class="panel-title">Receipt <span class="app-hint" data-receiptstatus>no receipt</span></div>' +
              '<pre class="circuit-pre" data-receipt>Run a circuit to append a circuit.run receipt.</pre>' +
            '</div>' +
          '</div>' +
        '</div>';

        this.palette = body.querySelector('[data-palette]');
        this.wiresEl = body.querySelector('[data-wires]');
        this.summaryEl = body.querySelector('[data-summary]');
        this.countsEl = body.querySelector('[data-counts]');
        this.blochEl = body.querySelector('[data-bloch]');
        this.traceEl = body.querySelector('[data-trace]');
        this.receiptEl = body.querySelector('[data-receipt]');
        this.bannerEl = body.querySelector('[data-banner]');
        this.statusEl = body.querySelector('[data-status]');
        this.resultStatusEl = body.querySelector('[data-resultstatus]');
        this.receiptStatusEl = body.querySelector('[data-receiptstatus]');
        this.gateCountEl = body.querySelector('[data-gatecount]');
        this.angleEl = body.querySelector('[data-angle]');
        this.hintEl = body.querySelector('[data-hint]');

        this.palette.innerHTML = [
          ['h', 'H'], ['x', 'X'], ['y', 'Y'], ['z', 'Z'], ['s', 'S'], ['sdg', 'S†'], ['t', 'T'], ['tdg', 'T†'],
          ['rx', 'RX'], ['ry', 'RY'], ['rz', 'RZ'],
          ['cx', 'CNOT'], ['cz', 'CZ'], ['swap', 'SWAP']
        ].map(function (p) {
          return '<button class="gate-chip palette" data-gate="' + p[0] + '" title="' + esc(p[1]) + '">' + esc(p[1]) + '</button>';
        }).join('');

        body.addEventListener('click', function (e) {
          var g = e.target.closest('[data-gate]');
          if (g) { self.pending = g.dataset.gate; self.control = null; self.renderWires(); self.updateHint(); return; }
          var chip = e.target.closest('[data-gid]');
          if (chip) {
            var id = chip.dataset.gid;
            self.gates = self.gates.filter(function (x) { return x.id !== id; });
            self.renderWires(); self.updateHint(); return;
          }
          var act = e.target.closest('[data-act]');
          if (act) self.handleAction(act.dataset.act);
        });
        body.addEventListener('click', function (e) {
          var wire = e.target.closest('[data-qubit]');
          if (!wire || !self.pending) return;
          self.applyToWire(parseInt(wire.dataset.quebit, 10));
        });
        body.addEventListener('input', function (e) {
          if (e.target && e.target.dataset && e.target.dataset.angle !== undefined) self.updateHint();
        });

        this.renderWires();
        this.updateHint();
        this.refreshStatus();
        this.loadBell();
      },

      handleAction: function (act) {
        if (act === 'preset-bell') { this.loadBell(); this.setBanner('Bell preset loaded. Run to append a circuit.run receipt.'); }
        else if (act === 'preset-grover') { this.loadGrover(4, 5); this.setBanner('Grover 4, target 0101 (5). Run to append a receipt.'); }
        else if (act === 'preset-ghz') { this.loadGHZ(3); this.setBanner('GHZ 3 preset loaded. Run to append a receipt.'); }
        else if (act === 'clear') {
          this.n = 2; this.gates = []; this.meta = null; this.result = null; this.receipt = null;
          this.loadBell(); this.setBanner('Cleared. Bell preset loaded.');
        } else if (act === 'run') this.runCircuit();
        else if (act === 'grover-build') this.buildGroverFromInputs();
      },

      setBanner: function (msg) { if (this.bannerEl) this.bannerEl.textContent = msg; },

      loadBell: function () {
        this.n = 2;
        this.gates = [
          { id: 'g1', type: 'h', q: 0 },
          { id: 'g2', type: 'cx', q: 0, q2: 1 }
        ];
        this.meta = null;
        this.renderWires(); this.updateHint(); this.setResult(null); this.setReceipt(null);
      },

      loadGHZ: function (n) {
        n = Math.max(2, Math.min(8, n | 0));
        this.n = n;
        this.gates = [{ id: 'g1', type: 'h', q: 0 }];
        for (var i = 1; i < n; i++) this.gates.push({ id: 'g' + (i + 1), type: 'cx', q: 0, q2: i });
        this.meta = null;
        this.renderWires(); this.updateHint(); this.setResult(null); this.setReceipt(null);
      },

      loadGrover: function (n, target) {
        if (!window.QMSCircuit) return;
        var spec = window.QMSCircuit.groverSpec(n, target);
        this.n = spec.n;
        this.gates = spec.gates.map(function (g, i) {
          return { id: 'g' + (i + 1), type: g.type, q: g.q, q2: g.q2, angle: g.angle, target: g.target, diffusion: g.diffusion };
        });
        this.meta = spec.meta;
        this.renderWires(); this.updateHint(); this.setResult(null); this.setReceipt(null);
        this.setBanner('Grover ' + spec.n + ' target ' + spec.meta.target + ' · ' + spec.meta.iterations + ' iterations. Run to append a receipt.');
      },

      buildGroverFromInputs: function () {
        if (!window.QMSCircuit) return;
        var n = parseInt(this.body.querySelector('[data-grover-n]').value, 10);
        var target = this.body.querySelector('[data-grover-target]').value.trim();
        if (!n || n < 2 || n > 8) { this.setBanner('Grover n must be 2..8.'); return; }
        if (!/^[01]+$/.test(target) && !/^\d+$/.test(target)) { this.setBanner('Target must be an integer or a bitstring.'); return; }
        if (/^\d+$/.test(target) && parseInt(target, 10) >= (1 << n)) { this.setBanner('Target integer out of range for n=' + n + '.'); return; }
        this.loadGrover(n, target);
      },

      applyToWire: function (q) {
        if (!this.pending) return;
        var type = this.pending;
        if (type === 'cx' || type === 'cz' || type === 'swap') {
          if (this.control === null) {
            if (q >= this.n) return;
            this.control = q;
            this.updateHint('Control qubit q' + q + ' selected. Click the target qubit.');
            return;
          }
          if (q === this.control) { this.control = null; this.updateHint('Cancelled.'); return; }
          this.gates.push({ id: 'g' + (Date.now() + Math.floor(Math.random() * 1000)), type: type, q: this.control, q2: q });
          this.control = null; this.pending = null;
        } else if (type === 'rx' || type === 'ry' || type === 'rz') {
          var angle = parseFloat(this.angleEl.value);
          if (!isFinite(angle)) angle = Math.PI / 2;
          this.gates.push({ id: 'g' + (Date.now() + Math.floor(Math.random() * 1000)), type: type, q: q, angle: angle });
          this.pending = null;
        } else {
          this.gates.push({ id: 'g' + (Date.now() + Math.floor(Math.random() * 1000)), type: type, q: q });
          this.pending = null;
        }
        this.renderWires(); this.updateHint();
      },

      renderWires: function () {
        if (!this.wiresEl) return;
        var rows = [];
        var oracles = this.gates.filter(function (g) { return g.type === 'oracle'; });
        if (oracles.length) {
          rows.push('<div class="wire-row oracle-row"><div class="wire-q">O</div><div class="wire-chips">' +
            oracles.map(function (g) {
              var label = g.diffusion ? 'D' : 'O';
              return '<button class="gate-chip" data-gid="' + esc(g.id) + '" title="remove oracle marker">' + label + ' <span class="tgt">' + esc(g.target || '—') + '</span><span class="x">×</span></button>';
            }).join('') + '</div></div>');
        }
        for (var q = 0; q < this.n; q++) {
          var chips = this.gates.filter(function (g) { return g.q === q || g.q2 === q; })
            .map(function (g) {
              var label = g.type;
              if (g.type === 'rx' || g.type === 'ry' || g.type === 'rz') label = g.type.toUpperCase() + ' ' + Number(g.angle).toFixed(2);
              if (g.type === 'oracle') label = g.diffusion ? 'D' : 'O';
              if (g.type === 'cx') label = 'CNOT';
              if (g.type === 'cz') label = 'CZ';
              if (g.type === 'swap') label = 'SWAP';
              return '<button class="gate-chip" data-gid="' + esc(g.id) + '" title="remove">' + esc(label) + '<span class="x">×</span></button>';
            }).join('');
          rows.push('<div class="wire-row" data-qubit="' + q + '"><div class="wire-q">q' + q + '</div><div class="wire-chips">' + (chips || '<span class="wire-empty">—</span>') + '</div></div>');
        }
        this.wiresEl.innerHTML = '<div class="wire-grid">' + rows.join('') + '</div>';
        this.gateCountEl.textContent = this.gates.length + ' gate' + (this.gates.length === 1 ? '' : 's');
      },

      updateHint: function () {
        if (!this.hintEl) return;
        if (this.pending === 'cx' || this.pending === 'cz' || this.pending === 'swap') {
          if (this.control === null) this.hintEl.textContent = 'Two-qubit gate: click the control qubit, then the target.';
          else this.hintEl.textContent = 'Target qubit for q' + this.control + ' — click the target wire.';
        } else if (this.pending) this.hintEl.textContent = 'Click a qubit wire to add ' + this.pending + '.';
        else this.hintEl.textContent = 'Pick a gate, then click a qubit wire. CNOT/CZ/SWAP: click control, then target. Click a chip to remove it.';
      },

      toSpec: function () {
        var gates = this.gates.map(function (g) {
          if (g.type === 'oracle') {
            return { type: 'oracle', target: String(g.target), diffusion: !!g.diffusion };
          }
          var out = { type: g.type, q: g.q | 0 };
          if (g.q2 !== undefined && g.q2 !== null) out.q2 = g.q2 | 0;
          if (g.angle !== undefined) out.angle = Number(g.angle);
          return out;
        });
        return { n: this.n, gates: gates, meta: this.meta || undefined };
      },

      runCircuit: function () {
        if (!window.QMSCircuit) { this.setBanner('Circuit core not loaded.'); return; }
        var spec = this.toSpec();
        if (!spec.gates.length) { this.setBanner('The circuit is empty. Add a gate or load a preset.'); return; }
        if (spec.n > 12) { this.setBanner('This build caps the simulation at 12 qubits.'); return; }
        var shots = parseInt(this.body.querySelector('[data-shots]') ? this.body.querySelector('[data-shots]').value : '1024', 10);
        if (!isFinite(shots) || shots < 0) shots = 1024;
        shots = Math.min(100000, shots);
        var t0 = Date.now();
        var res = window.QMSCircuit.run(spec, shots, this.seed);
        var ms = Date.now() - t0;
        var st = window.QMSCircuit.simulate(spec);
        var bloch = [];
        for (var q = 0; q < this.n; q++) bloch.push(window.QMSCircuit.bloch(st, this.n, q));

        this.result = { res: res, bloch: bloch, ms: ms, spec: spec };
        this.renderResults();
        this.appendReceipt(spec, res, bloch, ms);
      },

      renderResults: function () {
        if (!this.result) return;
        var r = this.result.res;
        this.resultStatusEl.textContent = 'run complete · ' + r.shots + ' shots · ' + this.result.ms + ' ms';
        var targetLine = r.target
          ? '<div class="result-line"><span>target <code>' + esc(r.target) + '</code></span><span>' + targetStat(r) + '</span></div>'
          : '';
        var top = r.top.slice(0, 8).map(function (e, i) {
          var w = Math.max(0, Math.min(100, e.prob * 100));
          return '<div class="count-row"><span class="count-bits">' + esc(e.bits) + '</span>' +
            '<span class="count-bar"><span style="width:' + w.toFixed(1) + '%"></span></span>' +
            '<span class="count-prob">' + pct(e.prob) + '</span><span class="count-n">' + e.count + '</span></div>';
        }).join('');
        this.summaryEl.innerHTML =
          '<div class="result-grid">' +
            '<div><span>n</span><b>' + this.n + '</b></div>' +
            '<div><span>gates</span><b>' + this.result.spec.gates.length + '</b></div>' +
            '<div><span>shots</span><b>' + r.shots + '</b></div>' +
            '<div><span>seed</span><b>' + r.seed + '</b></div>' +
            (this.meta ? '<div><span>Grover</span><b>' + this.meta.iterations + ' iter</b></div>' : '') +
            (this.meta ? '<div><span>target</span><b>' + esc(this.meta.target) + '</b></div>' : '') +
          '</div>' +
          targetLine +
          '<div class="result-prob">top exact probabilities (sampled counts shown)</div>' + top +
          '<div class="app-hint">statevector n=' + r.n + ' dim=' + Math.pow(2, r.n) + '; sampled with seed ' + r.seed + '. Classical simulation, not hardware.</div>';
        this.renderCounts(r);
        this.renderBloch();
        this.renderTrace();
      },

      renderCounts: function (r) {
        if (!this.countsEl) return;
        var entries = Object.keys(r.counts).map(function (b) { return { bits: b, count: r.counts[b] }; })
          .sort(function (a, b) { return b.count - a.count; }).slice(0, 12);
        if (!entries.length) { this.countsEl.innerHTML = '<div class="empty">No samples (shots=0).</div>'; return; }
        var max = Math.max.apply(null, entries.map(function (e) { return e.count; })) || 1;
        this.countsEl.innerHTML = entries.map(function (e) {
          var w = (e.count / max) * 100;
          return '<div class="count-row"><span class="count-bits">' + esc(e.bits) + '</span>' +
            '<span class="count-bar"><span style="width:' + w.toFixed(1) + '%"></span></span>' +
            '<span class="count-prob">' + (e.count / r.shots * 100).toFixed(1) + '%</span><span class="count-n">' + e.count + '</span></div>';
        }).join('');
      },

      renderBloch: function () {
        if (!this.blochEl) return;
        var qs = Math.min(this.n, 8);
        var html = '';
        for (var q = 0; q < qs; q++) {
          var b = this.result.bloch[q];
          html += '<div class="bloch-card"><div class="bloch-q">q' + q + '</div>' +
            '<canvas width="220" height="190" aria-label="Bloch vector for q' + q + '"></canvas>' +
            '<div class="bloch-vec">x ' + b.x.toFixed(3) + ' · y ' + b.y.toFixed(3) + ' · z ' + b.z.toFixed(3) + '</div></div>';
        }
        if (this.n > 8) html += '<div class="app-hint">showing the first 8 of ' + this.n + ' qubits; the full statevector is n=' + this.n + '.</div>';
        this.blochEl.innerHTML = html;
        var cans = this.blochEl.querySelectorAll('canvas');
        for (var i = 0; i < cans.length; i++) this.drawBloch(cans[i], this.result.bloch[i]);
      },

      drawBloch: function (canvas, b) {
        var ctx = canvas.getContext('2d');
        var w = canvas.width, h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        var cx = w / 2, cy = h / 2 + 8, R = Math.min(w, h) * 0.34;
        ctx.strokeStyle = 'rgba(148,163,184,.55)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.ellipse(cx, cy, R, R * 0.38, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
        var x = b.x, y = b.y, z = b.z;
        var px = cx + x * R * 0.92;
        var py = cy - y * R * 0.92 - z * R * 0.18;
        ctx.strokeStyle = '#38bdf8'; ctx.fillStyle = '#38bdf8'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(px, py); ctx.stroke();
        ctx.beginPath(); ctx.arc(px, py, 3.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(226,232,240,.75)'; ctx.font = '11px ui-monospace, monospace';
        ctx.fillText('(' + x.toFixed(2) + ', ' + y.toFixed(2) + ', ' + z.toFixed(2) + ')', 8, h - 8);
      },

      renderTrace: function () {
        if (!this.result) { this.traceEl.textContent = 'idle'; return; }
        var r = this.result.res;
        var lines = [];
        lines.push('PID qsim-' + (1000 + (this.n * 37 + this.result.spec.gates.length) % 9000) + '   state RUNNING');
        lines.push('prepare   q0..q' + (this.n - 1) + ' reset                     t=0.00 ms  (simulated)');
        lines.push('evolve    ' + this.result.spec.gates.length + ' gate op(s)                t=' + this.result.ms + ' ms  (classical sim)');
        if (this.meta && this.meta.grover) {
          lines.push('oracle    phase |' + esc(this.meta.target) + '>                x' + this.meta.iterations + '   (Grover)');
          lines.push('diffusion inversion about mean x' + this.meta.iterations);
        }
        lines.push('sample    ' + r.shots + ' shot(s)                  t=0.00 ms  (seeded ' + r.seed + ')');
        lines.push('result    target ' + (r.target || '—') + ' = ' + targetStat(r));
        lines.push('exit      0   receipt appended below');
        this.traceEl.textContent = lines.join('\n');
      },

      appendReceipt: function (spec, res, bloch, ms) {
        if (!window.QMSAudit || !window.QMSAudit.append) { this.setReceipt('audit core not loaded; result not receipted.'); return; }
        var payload = {
          actor: 'app',
          process: 'circuits',
          n: spec.n,
          gateCount: spec.gates.length,
          shots: res.shots,
          seed: res.seed,
          target: res.target,
          targetCount: res.targetCount,
          targetProb: res.targetProb,
          iterations: this.meta && this.meta.iterations ? this.meta.iterations : null,
          grover: !!(this.meta && this.meta.grover),
          top: res.top.slice(0, 8),
          counts: res.counts,
          bloch: bloch.map(function (b) { return { x: b.x, y: b.y, z: b.z, p0: b.p0, p1: b.p1 }; }),
          ms: ms,
          circuit: spec.gates
        };
        try {
          var rc = window.QMSAudit.append('circuit.run', payload, [], []);
          if (rc && rc.ok && rc.receipt) {
            this.receipt = rc.receipt;
            this.receiptStatusEl.textContent = 'seq ' + rc.receipt.seq + ' · ' + short(rc.receipt.hash, 20);
            this.receiptEl.textContent = JSON.stringify({ receipt: { seq: rc.receipt.seq, ts: rc.receipt.ts, hash: rc.receipt.hash, action: rc.receipt.action }, payload: payload }, null, 2);
          } else {
            this.receiptStatusEl.textContent = 'append failed';
            this.receiptEl.textContent = 'Could not append receipt: ' + (rc && rc.error ? rc.error : 'unknown audit error');
          }
          this.refreshStatus();
        } catch (err) {
          this.receiptStatusEl.textContent = 'append failed';
          this.receiptEl.textContent = 'Could not append receipt: ' + (err && err.message ? err.message : err);
        }
      },

      setResult: function (r) {
        this.result = r;
        if (r) {
          this.renderResults();
        } else {
          this.summaryEl.innerHTML = '<div class="empty">Build a circuit or load a preset, then Run.</div>';
          this.countsEl.innerHTML = '';
          this.blochEl.innerHTML = '';
          this.traceEl.textContent = 'idle';
          if (this.resultStatusEl) this.resultStatusEl.textContent = 'not run';
        }
      },
      setReceipt: function (msg) { this.receipt = null; this.receiptStatusEl.textContent = 'no receipt'; this.receiptEl.textContent = msg; },

      refreshStatus: function () {
        if (!this.statusEl) return;
        if (!window.QMSAudit || !window.QMSAudit.status) { this.statusEl.textContent = 'audit core not loaded'; return; }
        try {
          var s = window.QMSAudit.status();
          this.statusEl.textContent = 'ledger ' + s.count + ' receipts · chain ' + (s.ok ? 'ok' : 'PROBLEM') + ' · errors ' + (s.errorCount || 0);
        } catch (e) { this.statusEl.textContent = 'ledger unavailable'; }
      },

      destroy: function () { if (this.body) this.body.innerHTML = ''; }
    };
    return app;
  }

  window.makeCircuitApp = makeCircuitApp;
})();