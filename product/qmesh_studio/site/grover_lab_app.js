/* QMinSky Grover race lab — a real statevector simulation of amplitude
 * amplification, stepped live, compared with linear classical search.
 *
 * The simulation is exact for the oracle/diffusion model used here. It is a
 * software demonstration, not a hardware timing or energy measurement.
 */
(function () {
  if (window.makeGroverLabApp) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmt(n, d) { return Number(n).toFixed(d == null ? 4 : d); }
  function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }

  function makeGroverLabApp(opts) {
    opts = opts || {};
    const app = {
      label: 'Grover Race',
      icon: '⊕',
      defaultWidth: 1120,
      defaultHeight: 780,
      baseMem: 2048,

      mount: function (body, win) {
        const self = this;
        this.win = win;
        this.body = body;

        const state = { N: 1024, target: 0, g: null, running: false };

        body.innerHTML = '<div class="lab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">Grover Race</div>' +
            '<div class="lab-sub">exact statevector amplitude amplification · step or run · compare with linear search</div></div>' +
            '<div class="lab-actions">' +
              '<label class="lab-mono" style="align-self:center">N <select data-act="n" style="background:var(--bg-2);color:var(--text);border:1px solid var(--line);border-radius:5px;padding:4px 6px">' +
                '<option value="64">64</option><option value="256">256</option><option value="1024" selected>1024</option><option value="4096">4096</option>' +
              '</select></label>' +
              '<button class="lab-btn" data-act="newtarget">New target</button>' +
              '<button class="lab-btn" data-act="reset">Reset</button>' +
              '<button class="lab-btn" data-act="step">Step</button>' +
              '<button class="lab-btn primary" data-act="run">Run all</button>' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Ready. Choose N, set a target, then Step or Run all.</div>' +
          '<div class="lab-grid">' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Amplitude distribution</div><span class="lab-mono lab-dim" data-query>queries 0</span></div>' +
              '<div class="lab-kv" style="grid-template-columns:150px 1fr">' +
                '<dt>Index space</dt><dd data-n>—</dd>' +
                '<dt>Target</dt><dd data-target>—</dd>' +
                '<dt>Grover iterations</dt><dd data-iters>0</dd>' +
                '<dt>Oracle queries</dt><dd data-queries>0</dd>' +
                '<dt>Target probability</dt><dd data-tprob>—</dd>' +
                '<dt>Measured index</dt><dd data-measured>—</dd>' +
                '<dt>Classical avg / worst</dt><dd data-classic>—</dd>' +
              '</dl>' +
              '<div class="lab-bars" data-bars></div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Search race</div><span class="lab-pill lab-mono" data-mode>idle</span></div>' +
              '<div class="lab-muted">Grover uses one oracle call per iteration and a diffusion step. Classical linear search may need up to N guesses; on average N/2. The gap is quadratic, not exponential — the lab shows the mechanics honestly.</div>' +
              '<div class="lab-checks" style="margin-top:8px">' +
                '<div class="lab-check"><span class="ck">Target item</span><span class="cv" data-item>—</span></div>' +
                '<div class="lab-check"><span class="ck">Grover queries</span><span class="cv" data-q2>—</span></div>' +
                '<div class="lab-check"><span class="ck">Classical avg guesses</span><span class="cv" data-c2>—</span></div>' +
                '<div class="lab-check"><span class="ck">Final target prob</span><span class="cv" data-tp2>—</span></div>' +
                '<div class="lab-check"><span class="ck">Sanity: probabilities sum</span><span class="cv" data-sum>—</span></div>' +
              '</div>' +
              '<div class="lab-mono lab-dim" style="margin-top:8px" data-formula>—</div>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Event log</div><span class="lab-mono lab-dim">receipts appended to the audit ledger</span></div>' +
            '<pre class="lab-log" data-log></pre>' +
          '</div>' +
        '</div>';

        const $ = (sel) => body.querySelector(sel);
        const statusEl = $('[data-status]');
        const nEl = $('[data-n]');
        const targetEl = $('[data-target]');
        const itersEl = $('[data-iters]');
        const queriesEl = $('[data-queries]');
        const tprobEl = $('[data-tprob]');
        const measuredEl = $('[data-measured]');
        const classicEl = $('[data-classic]');
        const barsEl = $('[data-bars]');
        const q2El = $('[data-q2]');
        const c2El = $('[data-c2]');
        const tp2El = $('[data-tp2]');
        const sumEl = $('[data-sum]');
        const itemEl = $('[data-item]');
        const modeEl = $('[data-mode]');
        const formulaEl = $('[data-formula]');
        const logEl = $('[data-log]');

        function maxIterations(N) {
          const m = Math.floor((Math.PI / 4) * Math.sqrt(N));
          return Math.max(1, m);
        }
        function newGrover(N, target) {
          const a = new Float64Array(N);
          const s = 1 / Math.sqrt(N);
          a.fill(s);
          return { N, target, a, iterations: 0 };
        }
        function step(g) {
          // Oracle: phase flip on the target amplitude.
          g.a[g.target] = -g.a[g.target];
          // Diffusion: invert about the mean.
          let avg = 0;
          for (let i = 0; i < g.N; i++) avg += g.a[i];
          avg /= g.N;
          for (let i = 0; i < g.N; i++) g.a[i] = 2 * avg - g.a[i];
          g.iterations++;
        }
        function probs(g) {
          const p = new Float64Array(g.N);
          for (let i = 0; i < g.N; i++) p[i] = g.a[i] * g.a[i];
          return p;
        }
        function argmax(p) {
          let bi = 0, bv = -1;
          for (let i = 0; i < p.length; i++) if (p[i] > bv) { bv = p[i]; bi = i; }
          return { index: bi, prob: bv };
        }
        function item(i) { return 'item-' + String(i).padStart(4, '0'); }
        function logLine(kind, text) {
          const line = document.createElement('div');
          line.className = kind || '';
          line.textContent = text;
          logEl.appendChild(line);
          while (logEl.childNodes.length > 160) logEl.removeChild(logEl.firstChild);
        }
        function renderBars(p) {
          const idx = Array.from({ length: p.length }, (_, i) => i)
            .sort((a, b) => p[b] - p[a]).slice(0, 6);
          barsEl.innerHTML = idx.map((i) => {
            const hot = i === state.target ? ' hot' : '';
            return '<div class="lab-bar-row"><span>' + item(i) + '</span>' +
              '<div class="lab-bar-track"><div class="lab-bar-fill' + hot + '" style="width:' + (p[i] * 100).toFixed(3) + '%"></div></div>' +
              '<span>' + fmt(p[i], 5) + '</span></div>';
          }).join('');
        }
        function renderAll() {
          if (!state.g) return;
          const g = state.g;
          const p = probs(g);
          const max = argmax(p);
          const sum = p.reduce((a, b) => a + b, 0);
          const classicalAvg = g.N / 2;
          nEl.textContent = g.N;
          targetEl.textContent = g.target + ' (' + item(g.target) + ')';
          itersEl.textContent = g.iterations;
          queriesEl.textContent = g.iterations;
          tprobEl.textContent = fmt(p[g.target], 8);
          measuredEl.textContent = max.index + ' (' + item(max.index) + ') · p=' + fmt(max.prob, 6);
          classicEl.textContent = classicalAvg.toFixed(0) + ' / ' + g.N;
          q2El.textContent = g.iterations;
          c2El.textContent = classicalAvg.toFixed(0);
          tp2El.textContent = fmt(p[g.target], 8);
          sumEl.textContent = fmt(sum, 12) + (Math.abs(sum - 1) < 1e-9 ? ' ok' : ' CHECK');
          itemEl.textContent = item(state.target);
          formulaEl.textContent = 'iterations = floor(π/4·√N) = ' + maxIterations(g.N) +
            ' · oracle queries = iterations · classical avg = N/2 = ' + classicalAvg.toFixed(0);
          renderBars(p);
        }
        function setStatus(text, cls) {
          statusEl.className = 'lab-status' + (cls ? ' ' + cls : '');
          statusEl.textContent = text;
        }
        function reset(keepTarget) {
          if (!keepTarget) state.target = Math.floor(Math.random() * state.N);
          state.g = newGrover(state.N, state.target);
          state.running = false;
          modeEl.textContent = 'idle';
          setStatus('Reset. Target ' + state.target + ' (' + item(state.target) + ').', 'warn');
          renderAll();
        }
        function prepare() {
          if (!state.g || state.g.N !== state.N) {
            state.target = Math.min(state.target, state.N - 1);
            state.g = newGrover(state.N, state.target);
          }
          state.target = Math.min(state.target, state.N - 1);
          state.g.target = state.target;
          renderAll();
        }

        async function runAll() {
          if (state.running) return;
          if (!state.g || state.g.N !== state.N) prepare();
          state.running = true;
          modeEl.textContent = 'running';
          setStatus('Running Grover iterations…', 'warn');
          const g = state.g;
          const total = maxIterations(g.N);
          while (g.iterations < total) {
            step(g);
            if (g.iterations % 4 === 0 || g.iterations === total) {
              renderAll();
              await new Promise((r) => setTimeout(r, 0));
            }
          }
          state.running = false;
          modeEl.textContent = 'done';
          const p = probs(g);
          const max = argmax(p);
          setStatus('Done: ' + g.iterations + ' iterations. Target p=' + fmt(p[g.target], 8) +
            '; measured index ' + max.index + ' (p=' + fmt(max.prob, 6) + ').', 'ok');
          logLine('ok', 'Grover complete: N=' + g.N + ', target=' + g.target + ', iterations=' + g.iterations +
            ', target p=' + fmt(p[g.target], 8) + ', measured=' + max.index + '.');
          if (window.QMSAudit && typeof window.QMSAudit.append === 'function') {
            try {
              window.QMSAudit.append('grover.run', { N: g.N, target: g.target, iterations: g.iterations, targetProb: p[g.target], measured: max.index }, [], [{ stream: 'grover.run', sha256: fmt(p[g.target], 12) }]);
            } catch (e) { /* log only */ }
          }
        }

        body.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'n') {
            state.N = Number(btn.value);
            if (!state.g || state.g.N !== state.N) reset(true);
            else { state.target = Math.min(state.target, state.N - 1); state.g.target = state.target; renderAll(); }
          } else if (act === 'newtarget') {
            state.target = Math.floor(Math.random() * state.N);
            reset(true);
          } else if (act === 'reset') {
            reset(false);
          } else if (act === 'step') {
            if (state.running || !state.g) return;
            if (state.g.iterations >= maxIterations(state.N)) { setStatus('Already at the optimal iteration count.', 'warn'); return; }
            step(state.g);
            renderAll();
            logLine('dim', 'Step ' + state.g.iterations + ': target p=' + fmt(probs(state.g)[state.target], 6) + '.');
          } else if (act === 'run') {
            runAll();
          }
        });

        body.addEventListener('change', (e) => {
          if (e.target.matches('[data-act="n"]')) {
            state.N = Number(e.target.value);
            if (!state.g || state.g.N !== state.N) reset(true);
            else { state.target = Math.min(state.target, state.N - 1); state.g.target = state.target; renderAll(); }
          }
        });

        // Initial target: stable demo target 17, reset once on mount.
        state.target = 17;
        reset(false);
      },
    };
    return app;
  }

  window.makeGroverLabApp = makeGroverLabApp;
})();