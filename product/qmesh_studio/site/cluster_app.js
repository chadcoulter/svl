/* ============================================================
   QMinSky OS — Cluster app
   ----------------------------------------------------------------
   A multi-tab distributed map-reduce lab. Each OS window/tab is a
   simulated node; a coordinator dispatches word-count shards over a
   BroadcastChannel and workers return partial counts. The coordinator
   merges, runs a single-node reference count, and reports PASS/FAIL.

   Protocol (all messages are structured-cloneable JSON-ish objects):
     hello / heartbeat   node liveness + role
     welcome             coordinator -> node: peers + job snapshot
     join / who / who-resp  discovery
     announce            coordinator -> all: peers + job summary
     assign              coordinator -> worker: one shard range
     map-result          worker -> coordinator: counts for one shard
     job-update          coordinator -> workers: full job snapshot
     job-complete        coordinator -> workers: merged result + verify
     job-stop / job-error
     ping / pong         coordinator latency probes
     leave / bye         node left (immediately stale)

   Edge cases handled: worker tab close (shards reassigned after the
   stale timeout), coordinator tab close (workers pause after the stale
   timeout), coordinator/worker lag (heartbeats keep the node alive while
   chunks yield to the event loop), two coordinators (the later one
   yields), and duplicate/late results (attempt + worker checks).

   State is in memory per browser tab/window. There is no shared storage;
   a reload restarts the job. Nodes are simulated, not real machines.
   ============================================================ */
(function () {
  'use strict';

  const CHANNEL_NAME = 'qminsky-cluster-v1';
  const TICK_MS = 2000;
  const PING_MS = 4000;
  const STALE_MS = 6000;
  const CHUNK_WORDS = 4096;
  const LAG_MS = 8;               // simulated per-chunk lag when enabled
  const LOG_MAX = 400;

  // Fixed vocabulary: the corpus is a deterministic function of (seed, tokens),
  // so every node sees the same words without sharing the corpus itself.
  const VOCAB = [
    'the','of','and','to','in','a','is','it','you','that','he','was','for','on','are','with','as','I','his','they','be','at','one','have','this','from','or','had','by','hot','but','some','what','there','we','can','out','other','were','all','your','when','up','use','how','said','an','each','she','which','do','their','time','if','will','way','about','many','then','them','would','write','like','so','these','long','make','go','into','day','no','my','very','my','not','now','like','him','see','two','may','do','before','after','also','into','only','new','over','last','most','less','more','such','any','same','well','even','still','between','under','through','while','where','why','how','what','who','which','because','until','since','though','while','alpha','beta','gamma','delta','epsilon','zeta','eta','theta','iota','kappa','lambda','mu','nu','xi','omicron','pi','rho','sigma','tau','upsilon','phi','chi','psi','omega'
  ];

  // ---------------------------------------------------------------- utils
  const $ = (sel, root) => (root || document).querySelector(sel);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const now = () => Date.now();
  const shortId = (id) => String(id || '').replace(/^node-/, '').slice(0, 6) || '—';
  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
  const fmtMs = (ms) => {
    if (ms == null) return '—';
    return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
  };
  const fmtAge = (ms) => {
    if (ms == null) return '—';
    return ms < 1000 ? `${Math.max(0, Math.round(ms))}s` : `${(ms / 1000).toFixed(1)}s`;
  };
  function randomId() {
    try {
      if (window.crypto && crypto.randomUUID) return 'node-' + crypto.randomUUID().slice(0, 8);
    } catch (e) { /* ignore */ }
    return 'node-' + Math.random().toString(36).slice(2, 10);
  }
  function newJobId() {
    return 'job-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  function yieldUI() { return new Promise((r) => setTimeout(r, 0)); }

  function mulberry32(a) {
    let s = a >>> 0;
    return function () {
      s |= 0; s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeCorpus(seed, n) {
    const rand = mulberry32(seed >>> 0);
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = VOCAB[(rand() * VOCAB.length) | 0];
    return out;
  }

  // Count one half-open range. Chunking keeps the UI responsive and lets the
  // caller observe progress / abort a stale shard.
  async function processRange(corpus, start, end, opts) {
    opts = opts || {};
    const lag = opts.lag || 0;
    const counts = Object.create(null);
    const t0 = performance.now();
    for (let i = start; i < end; i += CHUNK_WORDS) {
      const chunkEnd = Math.min(end, i + CHUNK_WORDS);
      for (let j = i; j < chunkEnd; j++) {
        const w = corpus[j];
        counts[w] = (counts[w] || 0) + 1;
      }
      if (opts.onProgress) {
        try { opts.onProgress(chunkEnd - start, end - start); } catch (e) { /* progress is best-effort */ }
      }
      if (lag > 0) await sleep(lag); else await yieldUI();
      if (opts.shouldStop && opts.shouldStop()) return { counts: null, cancelled: true, ms: performance.now() - t0 };
    }
    return { counts, cancelled: false, ms: performance.now() - t0 };
  }

  function mergeCounts(target, source) {
    for (const k of Object.keys(source)) target[k] = (target[k] || 0) + source[k];
    return target;
  }

  function topWords(counts, n) {
    const arr = [];
    for (const k of Object.keys(counts)) arr.push({ word: k, count: counts[k] });
    arr.sort((a, b) => (b.count - a.count) || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
    return arr.slice(0, n || 10);
  }

  function countsEqual(a, b) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false;
    return true;
  }

  function validateConfig(tokens, shards, seed) {
    tokens = Number(tokens);
    shards = Number(shards);
    seed = Number(seed);
    if (!Number.isFinite(tokens) || !Number.isFinite(shards) || !Number.isFinite(seed)) {
      return { error: 'tokens, shards and seed must be numbers' };
    }
    tokens = Math.round(tokens); shards = Math.round(shards); seed = Math.round(seed);
    if (tokens < 1000) return { error: 'tokens must be at least 1,000' };
    if (tokens > 1000000) return { error: 'tokens must be at most 1,000,000' };
    if (shards < 1) return { error: 'shards must be at least 1' };
    if (shards > 64) return { error: 'shards must be at most 64' };
    const maxShards = Math.max(1, Math.min(64, Math.floor(tokens / 1000)));
    if (shards > maxShards) return { error: `shards must be ≤ ${maxShards} for ${fmtInt(tokens)} tokens` };
    if (seed < 0 || seed > 2147483647) return { error: 'seed must be between 0 and 2147483647' };
    return { tokens, shards, seed };
  }

  function jobSnapshot(j) {
    if (!j) return null;
    return {
      id: j.id,
      status: j.status,
      config: j.config,
      completed: j.completed,
      total: j.shards ? j.shards.length : j.total,
      startedAt: j.startedAt || 0,
      elapsedMs: j.startedAt ? now() - j.startedAt : 0,
      shards: (j.shards || []).map((s) => ({
        index: s.index, start: s.start, end: s.end,
        worker: s.worker || null, attempt: s.attempt || 0,
        state: s.state, ms: s.ms != null ? s.ms : null,
        words: s.words != null ? s.words : null,
        error: s.error || null, progress: s.progress != null ? s.progress : null,
      })),
      result: j.result || null,
      verify: j.verify || null,
    };
  }

  function publicJob(j) {
    if (!j) return null;
    const snap = jobSnapshot(j);
    if (j.merged) snap.mergedTotal = Object.values(j.merged).reduce((a, b) => a + b, 0);
    return snap;
  }

  // ---------------------------------------------------------------- app
  function makeCluster(opts) {
    opts = opts || {};
    let rootEl = null;
    let channel = null;
    let selfId = randomId();
    let role = 'none';                 // none | coordinator | worker
    let coordinatorId = null;
    let peers = new Map();             // peerId -> peer
    let job = null;                    // coordinator job (with merged/corpus)
    let myJob = null;                  // worker's view of the current job
    let workerQueue = [];
    let workerCurrent = null;
    let workerProcessing = false;
    let workerAbandoned = false;
    let myDone = 0;
    let workerCorpus = new Map();      // jobId -> corpus array
    let coordinatorCorpus = null;
    let coordinatorCorpusJob = null;
    let pendingStart = null;
    let leaving = false;
    let disposed = false;
    let tab = 'job';
    let paused = false;
    let lastCoordinatorMsg = 0;
    let lastJobLogKey = '';
    let tickTimer = null, pingTimer = null, staleTimer = null, uiTimer = null;
    let renderTimer = null;
    let pageHideHandler = null;
    let els = {};
    let logScroll = null;

    // ---------------------------------------------------------------- DOM
    function buildUI() {
      rootEl = document.createElement('div');
      rootEl.className = 'cluster-app';
      rootEl.innerHTML = `
        <div class="cluster-head">
          <div class="cluster-id">
            <div class="cluster-title">Cluster <span class="cluster-sub">BroadcastChannel · simulated nodes</span></div>
            <div class="cluster-meta">
              <span class="cluster-dot offline" data-role-dot></span>
              <span data-role-text>no coordinator</span>
              <span class="cluster-sep">·</span>
              <span data-node-text>node-…</span>
              <span class="cluster-sep">·</span>
              <span data-peer-text>0 peers</span>
            </div>
          </div>
          <div class="cluster-actions">
            <button class="btn primary" data-start type="button">Start coordinator</button>
            <button class="btn" data-join type="button" disabled>Join worker</button>
            <button class="btn ghost" data-open-node type="button">Open node window</button>
            <button class="btn primary" data-run type="button" disabled>Run map-reduce</button>
            <button class="btn danger" data-stop type="button" disabled>Stop job</button>
          </div>
        </div>
        <div class="cluster-toolbar">
          <div class="cluster-tabs" role="tablist" aria-label="Cluster views">
            <button class="cluster-tab active" data-tab="job" type="button" role="tab">Job</button>
            <button class="cluster-tab" data-tab="topology" type="button" role="tab">Topology</button>
            <button class="cluster-tab" data-tab="log" type="button" role="tab">Message log <span class="cluster-tab-count" data-log-count>0</span></button>
          </div>
          <div class="cluster-toolbar-right">
            <span class="cluster-job-summary" data-job-summary>idle · no coordinator</span>
            <button class="btn ghost sm" data-clear-log type="button" title="Clear log">Clear</button>
          </div>
        </div>
        <div class="cluster-body">
          <section class="cluster-panel active" data-panel="job" role="tabpanel">
            <div class="cluster-job-head">
              <div>
                <div class="cluster-panel-k">job</div>
                <div class="cluster-job-title" data-job-title>Idle — start a coordinator, then run map-reduce.</div>
              </div>
              <span class="cluster-pill" data-job-state>idle</span>
            </div>
            <div class="cluster-progress"><div class="cluster-progress-bar" data-progress-bar></div></div>
            <div class="cluster-job-sub" data-job-sub>No job. Start a coordinator, then run map-reduce (or open a second node and let it auto-join).</div>
            <div class="cluster-kv cluster-job-kv" data-job-kv></div>
            <div class="cluster-controls">
              <label class="cluster-field">tokens<input class="input sm" data-tokens type="number" min="1000" max="1000000" step="1000" value="300000" /></label>
              <label class="cluster-field">shards<input class="input sm" data-shards type="number" min="1" max="64" step="1" value="4" /></label>
              <label class="cluster-field">seed<input class="input sm" data-seed type="number" min="0" max="2147483647" step="1" value="12345" /></label>
              <label class="cluster-check"><input type="checkbox" data-lag /> simulate lag on this node</label>
            </div>
            <div class="cluster-section-head"><span>shard plan</span><span class="dim" data-shard-count></span></div>
            <div class="cluster-shards" data-shard-table></div>
            <div class="cluster-section-head"><span>result</span><span class="dim" data-result-note></span></div>
            <div class="cluster-result" data-result></div>
          </section>
          <section class="cluster-panel" data-panel="topology" role="tabpanel">
            <div class="cluster-panel-k">topology</div>
            <div class="cluster-topo">
              <svg class="cluster-topo-svg" data-topo-svg viewBox="0 0 620 320" role="img" aria-label="cluster topology"></svg>
              <div class="cluster-peer-list" data-peer-list></div>
            </div>
            <div class="cluster-legend">
              <span><i class="cluster-dot coordinator"></i>coordinator</span>
              <span><i class="cluster-dot worker"></i>worker</span>
              <span><i class="cluster-dot offline"></i>offline/stale</span>
              <span class="dim">nodes are simulated in this browser</span>
            </div>
          </section>
          <section class="cluster-panel" data-panel="log" role="tabpanel">
            <div class="cluster-log-head"><span>message log</span><span class="dim" data-log-count2>0 msgs</span></div>
            <div class="cluster-log" data-log-scroll></div>
          </section>
        </div>`;

      const root = rootEl;
      els = {
        root,
        roleDot: $('[data-role-dot]', root),
        roleText: $('[data-role-text]', root),
        nodeText: $('[data-node-text]', root),
        peerText: $('[data-peer-text]', root),
        start: $('[data-start]', root),
        join: $('[data-join]', root),
        openNode: $('[data-open-node]', root),
        run: $('[data-run]', root),
        stop: $('[data-stop]', root),
        jobTitle: $('[data-job-title]', root),
        jobState: $('[data-job-state]', root),
        progressBar: $('[data-progress-bar]', root),
        jobSub: $('[data-job-sub]', root),
        jobKv: $('[data-job-kv]', root),
        tokens: $('[data-tokens]', root),
        shards: $('[data-shards]', root),
        seed: $('[data-seed]', root),
        lag: $('[data-lag]', root),
        shardsBox: $('[data-shard-table]', root),
        shardCount: $('[data-shard-count]', root),
        result: $('[data-result]', root),
        resultNote: $('[data-result-note]', root),
        jobSummary: $('[data-job-summary]', root),
        topoSvg: $('[data-topo-svg]', root),
        peerList: $('[data-peer-list]', root),
        logScroll: $('[data-log-scroll]', root),
        logCount: $('[data-log-count]', root),
        logCount2: $('[data-log-count2]', root),
        clearLog: $('[data-clear-log]', root),
      };
      // Note: data-shards is the shards-count input; data-shard-table is the
      // rendered shard table. They are intentionally different selectors.

      els.start.addEventListener('click', () => handleStart());
      els.join.addEventListener('click', () => handleJoin());
      els.run.addEventListener('click', () => handleRun());
      els.stop.addEventListener('click', () => handleStop());
      els.openNode.addEventListener('click', () => openNodeWindow());
      els.clearLog.addEventListener('click', clearLog);
      els.lag.addEventListener('change', () => {
        log('system', `lag simulation ${els.lag.checked ? 'enabled' : 'disabled'} for this node`);
        scheduleRender();
      });
      [els.tokens, els.shards, els.seed].forEach((inp) => {
        inp.addEventListener('change', scheduleRender);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') handleRun(); });
      });
      root.querySelectorAll('[data-tab]').forEach((btn) => {
        btn.addEventListener('click', () => setTab(btn.dataset.tab));
      });

      logScroll = els.logScroll;
      logScroll.addEventListener('scroll', () => { /* kept for clarity */ });
    }

    // ---------------------------------------------------------------- log
    function log(kind, text, kindClass) {
      if (disposed || !logScroll) return;
      const d = new Date();
      const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')}`;
      const row = document.createElement('div');
      row.className = 'log-line';
      const role = document.createElement('span');
      role.className = 'log-role ' + (kindClass || kind || 'system');
      role.textContent = kind || 'system';
      const msg = document.createElement('span');
      msg.className = 'log-msg';
      msg.textContent = String(text);
      const timeEl = document.createElement('span');
      timeEl.className = 'log-time';
      timeEl.textContent = time;
      row.append(timeEl, role, msg);
      logScroll.appendChild(row);
      while (logScroll.childElementCount > LOG_MAX) logScroll.removeChild(logScroll.firstElementChild);
      if (tab === 'log') logScroll.scrollTop = logScroll.scrollHeight;
      updateLogCount();
    }

    function clearLog() {
      if (!logScroll) return;
      logScroll.innerHTML = '';
      updateLogCount();
      log('system', 'log cleared');
    }

    function updateLogCount() {
      const n = logScroll ? logScroll.childElementCount : 0;
      if (els.logCount) els.logCount.textContent = String(n);
      if (els.logCount2) els.logCount2.textContent = `${n} msgs`;
    }

    // ---------------------------------------------------------------- render
    function scheduleRender() {
      if (renderTimer) return;
      renderTimer = setTimeout(() => { renderTimer = null; renderAll(); }, 60);
    }

    function renderAll() {
      if (disposed || !rootEl) return;
      const isCoord = role === 'coordinator';
      const isWorker = role === 'worker';
      rootEl.classList.toggle('is-coordinator', isCoord);
      rootEl.classList.toggle('is-worker', isWorker);
      els.roleDot.className = 'cluster-dot ' + (isCoord ? 'coordinator' : isWorker ? 'worker' : 'offline');
      els.roleText.textContent = isCoord ? 'coordinator' : isWorker ? 'worker' : 'no coordinator';
      els.nodeText.textContent = shortId(selfId);
      els.peerText.textContent = `${peers.size} peer${peers.size === 1 ? '' : 's'}`;

      els.start.disabled = !!pendingStart;
      els.start.textContent = isCoord ? 'Leave coordinator' : isWorker ? 'Leave cluster' : 'Start coordinator';
      els.join.disabled = role !== 'none' || !!pendingStart;
      els.join.textContent = role === 'none' ? 'Join worker' : 'Joined';

      const running = !!(job && (job.status === 'running' || job.status === 'verifying'));
      els.run.disabled = !isCoord || running;
      els.stop.disabled = !running;
      const cfgLocked = !isCoord || running;
      els.tokens.disabled = cfgLocked;
      els.shards.disabled = cfgLocked;
      els.seed.disabled = cfgLocked;

      if (job) {
        els.jobSummary.textContent = `job ${job.id} · ${job.completed}/${job.shards.length} · ${job.status}`;
      } else if (myJob) {
        els.jobSummary.textContent = `job ${myJob.id} · ${myJob.completed}/${myJob.total} · ${myJob.status} · yours ${myDone}/${myAssignedCount()}`;
      } else if (isWorker) {
        els.jobSummary.textContent = 'worker · no job';
      } else {
        els.jobSummary.textContent = 'idle · no coordinator';
      }
      renderJob();
      renderTopology();
      updateLogCount();
    }

    function myAssignedCount() {
      if (!myJob || !Array.isArray(myJob.shards)) return 0;
      return myJob.shards.filter((s) => s.worker === selfId).length;
    }

    function kvRows(rows) {
      return rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('');
    }

    function renderJob() {
      if (!els.jobTitle) return;
      if (job) {
        const elapsed = job.result && job.result.elapsedMs != null ? job.result.elapsedMs : (job.startedAt ? now() - job.startedAt : 0);
        els.jobTitle.textContent = `Job ${job.id} · ${job.status}`;
        els.jobState.textContent = job.status + (job.verify ? ` · verify ${job.verify.pass ? 'PASS' : 'FAIL'}` : '');
        els.jobState.className = 'cluster-pill ' + (job.status === 'completed' ? 'ok' : job.status === 'error' ? 'bad' : job.status === 'verifying' ? 'warn' : '');
        const total = job.shards.length;
        els.progressBar.style.width = `${total ? (job.completed / total) * 100 : 0}%`;
        if (job.status === 'running') {
          const local = job.currentLocal;
          els.jobSub.textContent = `dispatching across ${onlineNodeCount()} node(s) · ${job.completed}/${total} shards done` +
            (local ? ` · local shard ${local.index + 1} ${Math.round((local.progress || 0) * 100)}%` : '');
        } else if (job.status === 'verifying') {
          els.jobSub.textContent = 'all shards merged · running a single-node reference count';
        } else if (job.status === 'completed') {
          els.jobSub.textContent = `job complete in ${fmtMs(elapsed)} · ${fmtInt(job.result.total)} tokens, ${fmtInt(job.result.unique)} unique words` +
            (job.verify ? ` · verify ${job.verify.pass ? 'PASS' : 'FAIL'}` : '');
        } else if (job.status === 'stopped') {
          els.jobSub.textContent = 'job stopped by the coordinator';
        } else {
          els.jobSub.textContent = 'job ended with an error';
        }
        els.jobKv.innerHTML = kvRows([
          ['job', esc(job.id)],
          ['type', 'map-reduce / word count'],
          ['tokens', fmtInt(job.config.tokens)],
          ['shards', String(job.shards.length)],
          ['seed', String(job.config.seed)],
          ['elapsed', fmtMs(elapsed)],
          ['done', `${job.completed}/${job.shards.length}`],
          ['verify', job.verify ? (job.verify.pass ? `PASS · ${fmtInt(job.verify.mergedTotal)} = ${fmtInt(job.verify.singleTotal)}` : `FAIL · ${fmtInt(job.verify.mergedTotal)} ≠ ${fmtInt(job.verify.singleTotal)}`) : 'pending'],
        ]);
        els.shardCount.textContent = `${job.completed}/${job.shards.length} done`;
        els.shardsBox.innerHTML = shardRows(job.shards, selfId, true);
        renderResult(els.result, job.result, job.verify, job, true);
        els.resultNote.textContent = job.result ? 'merged + single-node check' : (job.status === 'verifying' ? 'verifying…' : 'waiting');
      } else if (myJob) {
        els.jobTitle.textContent = `Job ${myJob.id} · ${myJob.status}`;
        els.jobState.textContent = myJob.status + (myJob.verify ? ` · verify ${myJob.verify.pass ? 'PASS' : 'FAIL'}` : '');
        els.jobState.className = 'cluster-pill ' + (myJob.status === 'completed' ? 'ok' : myJob.status === 'error' ? 'bad' : myJob.status === 'paused' ? 'warn' : '');
        const total = myJob.total || (myJob.shards ? myJob.shards.length : 0);
        els.progressBar.style.width = `${total ? (myJob.completed / total) * 100 : 0}%`;
        if (myJob.status === 'running' || myJob.status === 'paused') {
          els.jobSub.textContent = `coordinator ${shortId(coordinatorId)} · ${myJob.completed}/${total} shards done · your ${myDone}/${myAssignedCount()} · ${paused ? 'paused (coordinator offline)' : 'processing'}`;
        } else if (myJob.status === 'completed') {
          els.jobSub.textContent = `job complete · ${fmtInt(myJob.result ? myJob.result.total : 0)} tokens · verify ${myJob.verify ? (myJob.verify.pass ? 'PASS' : 'FAIL') : '—'}`;
        } else {
          els.jobSub.textContent = 'job stopped or interrupted';
        }
        els.jobKv.innerHTML = kvRows([
          ['job', esc(myJob.id)],
          ['role', 'worker'],
          ['coordinator', esc(shortId(coordinatorId))],
          ['tokens', myJob.config ? fmtInt(myJob.config.tokens) : '—'],
          ['shards', String(total)],
          ['seed', myJob.config ? String(myJob.config.seed) : '—'],
          ['your shards', `${myDone}/${myAssignedCount()}`],
          ['verify', myJob.verify ? (myJob.verify.pass ? 'PASS' : 'FAIL') : 'pending'],
        ]);
        els.shardCount.textContent = `${myJob.completed}/${total} done`;
        els.shardsBox.innerHTML = shardRows(myJob.shards || [], selfId, false);
        renderResult(els.result, myJob.result, myJob.verify, myJob, false);
        els.resultNote.textContent = myJob.result ? 'coordinator result' : (myJob.status === 'verifying' ? 'verifying…' : 'waiting');
      } else {
        els.jobState.textContent = 'idle';
        els.jobState.className = 'cluster-pill';
        els.progressBar.style.width = '0%';
        if (role === 'coordinator') {
          els.jobTitle.textContent = 'Coordinator idle — configure the job and run map-reduce.';
          els.jobSub.textContent = 'No job yet. Tokens/shards/seed are set below; workers can join before or during a run.';
        } else {
          els.jobTitle.textContent = 'Idle — start a coordinator, then run map-reduce.';
          els.jobSub.textContent = role === 'worker'
            ? 'No job yet. The coordinator will assign shards when one runs.'
            : 'No job. Start a coordinator in this tab, or open a node window and let it auto-join.';
        }
        els.jobKv.innerHTML = kvRows([
          ['role', role],
          ['node', esc(shortId(selfId))],
          ['peers', String(peers.size)],
          ['job', '—'],
        ]);
        els.shardCount.textContent = '0/0';
        els.shardsBox.innerHTML = '<div class="cluster-empty">No shards. Start a job to dispatch word-count ranges.</div>';
        els.result.innerHTML = '<div class="cluster-empty">No result yet.</div>';
        els.resultNote.textContent = '—';
      }
      // Config inputs reflect the last used values; they are not rewritten
      // while the user is editing them.
    }

    function shardRows(shards, me, isCoordinator) {
      if (!shards || !shards.length) return '<div class="cluster-empty">No shards.</div>';
      return `<div class="cluster-table-wrap"><table class="cluster-table">
        <thead><tr><th>#</th><th>node</th><th>state</th><th>words</th><th>ms</th><th>progress</th></tr></thead>
        <tbody>${shards.map((s) => {
          const isMe = s.worker === me;
          const stateCls = s.state === 'done' ? 'ok' : s.state === 'failed' ? 'bad' : s.state === 'running' ? 'warn' : s.state === 'retrying' ? 'warn' : '';
          let prog;
          if (s.state === 'running') {
            prog = (s.progress != null) ? `<div class="cluster-mini-progress"><i style="width:${Math.round(clamp(s.progress, 0, 1) * 100)}%"></i></div>` : 'running';
          } else if (s.state === 'done') prog = 'done';
          else if (s.state === 'pending') prog = 'queued';
          else prog = '—';
          return `<tr class="${isMe ? 'is-me' : ''}">
            <td>${s.index + 1}</td>
            <td>${esc(isMe ? 'you' : shortId(s.worker || '—'))}</td>
            <td><span class="cluster-shard-state ${stateCls}">${esc(s.state)}</span></td>
            <td>${s.words != null ? fmtInt(s.words) : '—'}</td>
            <td>${s.ms != null ? fmtMs(s.ms) : '—'}</td>
            <td>${prog}</td>
          </tr>`;
        }).join('')}</tbody></table></div>`;
    }

    function renderResult(container, result, verify, j, isCoordinator) {
      if (!result) {
        const msg = j && j.status === 'verifying' ? 'Verifying single-node reference…'
          : j && (j.status === 'running' || j.status === 'paused') ? 'Waiting for all shards…'
          : 'No result yet.';
        container.innerHTML = `<div class="cluster-empty">${msg}</div>`;
        return;
      }
      const top = result.top || [];
      container.innerHTML = `
        <div class="cluster-result-grid">
          <div class="cluster-mini"><div class="mini-k">total tokens</div><div class="mini-v">${fmtInt(result.total)}</div></div>
          <div class="cluster-mini"><div class="mini-k">unique words</div><div class="mini-v">${fmtInt(result.unique)}</div></div>
          <div class="cluster-mini"><div class="mini-k">elapsed</div><div class="mini-v">${fmtMs(result.elapsedMs)}</div></div>
          <div class="cluster-mini"><div class="mini-k">verify</div><div class="mini-v ${verify && verify.pass ? 'green' : 'red'}">${verify ? (verify.pass ? 'PASS' : 'FAIL') : '—'}</div></div>
        </div>
        <div class="cluster-section-head"><span>top words</span><span class="dim">${isCoordinator ? 'merged counts' : 'coordinator result'}</span></div>
        <div class="cluster-table-wrap"><table class="cluster-table">
          <thead><tr><th>#</th><th>word</th><th>count</th><th>share</th></tr></thead>
          <tbody>${top.map((t, i) => `<tr><td>${i + 1}</td><td>${esc(t.word)}</td><td>${fmtInt(t.count)}</td><td>${((t.count / Math.max(1, result.total)) * 100).toFixed(2)}%</td></tr>`).join('')}</tbody>
        </table></div>
        ${verify ? `<div class="cluster-verify ${verify.pass ? 'ok' : 'bad'}">${verify.pass ? 'PASS' : 'FAIL'} · merged ${fmtInt(verify.mergedTotal)} vs single-node ${fmtInt(verify.singleTotal)} tokens · diff ${fmtInt(verify.diff)}</div>` : ''}
      `;
    }

    function onlineNodeCount() {
      let n = 1; // the coordinator itself
      for (const p of peers.values()) if (p.status === 'online' && p.role === 'worker') n++;
      return n;
    }

    // ---------------------------------------------------------------- topology
    function localPeer() {
      return {
        id: selfId,
        role: role === 'coordinator' ? 'coordinator' : role === 'worker' ? 'worker' : 'none',
        isLocal: true,
        lastSeen: now(),
        status: 'online',
        shardsDone: isWorker() ? myDone : (job ? job.completed : 0),
        shardsTotal: isWorker() ? myAssignedCount() : (job ? job.shards.length : 0),
        latency: 0,
        slow: !!(els.lag && els.lag.checked),
      };
    }

    function isWorker() { return role === 'worker'; }

    function allNodes() {
      const nodes = [localPeer()];
      for (const p of peers.values()) if (p.id !== selfId) nodes.push(p);
      return nodes;
    }

    function renderTopology() {
      if (!els.topoSvg || !els.peerList) return;
      const nodes = allNodes();
      const coord = nodes.find((n) => n.role === 'coordinator') || (role === 'coordinator' ? localPeer() : nodes[0]);
      els.topoSvg.innerHTML = topologySVG(nodes, coord);
      els.peerList.innerHTML = nodes.map(peerCard).join('');
    }

    function topologySVG(nodes, coord) {
      const pos = new Map();
      pos.set(coord.id, { x: 310, y: 160 });
      const others = nodes.filter((n) => n.id !== coord.id);
      if (others.length === 1) pos.set(others[0].id, { x: 480, y: 160 });
      else if (others.length === 2) {
        pos.set(others[0].id, { x: 470, y: 82 });
        pos.set(others[1].id, { x: 470, y: 238 });
      } else {
        others.forEach((n, i) => {
          const a = (-90 + (i * 360) / others.length) * Math.PI / 180;
          pos.set(n.id, { x: 310 + Math.cos(a) * 190, y: 160 + Math.sin(a) * 140 });
        });
      }
      const cp = pos.get(coord.id);
      const lines = others.map((n) => {
        const p = pos.get(n.id);
        const online = n.status === 'online';
        return `<line x1="${cp.x}" y1="${cp.y}" x2="${p.x}" y2="${p.y}" stroke="${online ? '#254657' : '#3a2a2a'}" stroke-width="${online ? 1.6 : 1}" stroke-dasharray="${online ? '' : '4 4'}"/>`;
      }).join('');
      const circles = nodes.map((n) => {
        const p = pos.get(n.id);
        const fill = n.role === 'coordinator' ? '#ffb86b' : n.status === 'online' ? '#63e6a2' : '#4e6875';
        const r = n.isLocal ? 22 : 18;
        const label = n.isLocal ? 'you' : shortId(n.id);
        const roleLabel = n.role === 'coordinator' ? 'coordinator' : n.role === 'worker' ? 'worker' : 'offline';
        const title = `${esc(n.id)} · ${esc(roleLabel)} · ${esc(n.status || 'online')}` + (n.latency != null ? ` · ${n.latency} ms` : '');
        return `<g><title>${title}</title>
          <circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${fill}" fill-opacity="${n.status === 'online' ? 0.16 : 0.06}" stroke="${fill}" stroke-width="${n.isLocal ? 2.5 : 1.5}"/>
          <text x="${p.x}" y="${p.y - r - 7}" text-anchor="middle" font-size="10" fill="#9fb6c2">${esc(label)}</text>
          <text x="${p.x}" y="${p.y + r + 14}" text-anchor="middle" font-size="9" fill="#6f8b98">${esc(roleLabel)}</text>
        </g>`;
      }).join('');
      return `<defs>
        <radialGradient id="clusterGlow" cx="50%" cy="45%" r="60%">
          <stop offset="0%" stop-color="#123240" stop-opacity="0.9"/>
          <stop offset="100%" stop-color="#061015" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect x="0" y="0" width="620" height="320" fill="url(#clusterGlow)"/>
      ${lines}${circles}`;
    }

    function peerCard(p) {
      const age = Math.max(0, now() - (p.lastSeen || 0));
      const online = p.status === 'online';
      const roleLabel = p.role === 'coordinator' ? 'coordinator' : p.role === 'worker' ? 'worker' : 'none';
      const shardTxt = `${p.shardsDone || 0}/${p.shardsTotal || 0}`;
      const lat = p.latency != null ? ` · ${p.latency} ms` : '';
      return `<div class="cluster-peer ${online ? 'online' : 'offline'}">
        <span class="cluster-peer-dot ${online ? 'on' : 'off'}"></span>
        <div class="cluster-peer-main">
          <div class="cluster-peer-top">
            <span class="cluster-peer-id">${p.isLocal ? 'you' : esc(shortId(p.id))}</span>
            <span class="cluster-pill ${p.role === 'coordinator' ? 'warn' : 'ok'}">${esc(roleLabel)}</span>
            ${p.isLocal ? '<span class="cluster-pill">local</span>' : ''}
          </div>
          <div class="cluster-peer-meta">${p.isLocal ? 'this tab' : online ? 'online' : 'offline/stale'} · ${fmtAge(age)} ago · ${shardTxt} shards${lat}${p.slow ? ' · lag' : ''}</div>
        </div>
      </div>`;
    }

    // ---------------------------------------------------------------- tabs
    function setTab(next) {
      tab = next;
      rootEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      rootEl.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === tab));
      if (tab === 'log' && logScroll) logScroll.scrollTop = logScroll.scrollHeight;
      if (tab === 'topology') renderTopology();
      if (tab === 'job') renderJob();
    }

    // ---------------------------------------------------------------- actions
    async function handleStart() {
      if (pendingStart) return;
      if (role === 'coordinator') {
        leaveCoordinator('left by user');
        return;
      }
      if (role === 'worker') {
        leaveWorker('left by user');
        return;
      }
      pendingStart = { resolved: false };
      els.start.disabled = true;
      log('system', 'checking for an existing coordinator…');
      send({ t: 'who', from: selfId, role: 'none', at: now() });
      await new Promise((resolve) => {
        let finished = false;
        const finish = (becameCoordinator) => {
          if (finished) return;
          finished = true;
          clearTimeout(timeout);
          pendingStart.resolved = true;
          pendingStart = null;
          els.start.disabled = false;
          if (becameCoordinator) renderAll();
          resolve();
        };
        const timeout = setTimeout(() => {
          if (pendingStart && !pendingStart.resolved) {
            becomeCoordinator();
            finish(true);
          }
        }, 1200);
        pendingStart.resolve = () => finish(false);
        pendingStart.timer = timeout;
      });
      renderAll();
    }

    function becomeCoordinator() {
      if (role === 'coordinator') return;
      setRole('coordinator');
      coordinatorId = selfId;
      log('system', `coordinator started · node ${shortId(selfId)} · open another OS window as a worker`);
      send({ t: 'announce', from: selfId, role: 'coordinator', peers: peerListForWire(), job: jobSnapshot(job) });
      renderAll();
    }

    async function handleJoin() {
      if (role !== 'none') return;
      pendingStart = { resolved: false };
      els.start.disabled = true;
      els.join.disabled = true;
      log('system', `asking a coordinator to accept ${shortId(selfId)}…`);
      send({ t: 'join', from: selfId, role: 'none', at: now() });
      await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          if (pendingStart && !pendingStart.resolved) {
            pendingStart.resolved = true;
            pendingStart = null;
            els.start.disabled = false;
            els.join.disabled = false;
            log('system', 'no coordinator responded · start one in another tab', 'warn');
            renderAll();
            resolve();
          }
        }, 2500);
        pendingStart.resolve = () => { clearTimeout(timeout); pendingStart.resolved = true; pendingStart = null; els.start.disabled = false; els.join.disabled = false; resolve(); };
        pendingStart.timer = timeout;
      });
      if (pendingStart === null) return;
      renderAll();
    }

    function handleRun() {
      if (role !== 'coordinator') {
        log('system', role === 'worker' ? 'workers do not run jobs — the coordinator does' : 'start a coordinator first', 'warn');
        return;
      }
      if (job && (job.status === 'running' || job.status === 'verifying')) {
        log('system', 'a job is already running · stop it first', 'warn');
        return;
      }
      const cfg = validateConfig(els.tokens.value, els.shards.value, els.seed.value);
      if (cfg.error) {
        log('system', `cannot start job: ${cfg.error}`, 'err');
        toastLocal(`cannot start job: ${cfg.error}`);
        return;
      }
      startJob(cfg);
    }

    function startJob(cfg) {
      if (role !== 'coordinator') return;
      if (job && (job.status === 'running' || job.status === 'verifying')) return;
      const id = newJobId();
      const shards = [];
      for (let i = 0; i < cfg.shards; i++) {
        shards.push({
          index: i,
          start: Math.floor((i * cfg.tokens) / cfg.shards),
          end: Math.floor(((i + 1) * cfg.tokens) / cfg.shards),
          worker: null, attempt: 0, state: 'pending',
          ms: null, words: null, error: null, progress: null,
        });
      }
      shards[shards.length - 1].end = cfg.tokens;
      job = {
        id,
        config: cfg,
        shards,
        completed: 0,
        inFlight: new Map(),
        merged: Object.create(null),
        status: 'running',
        startedAt: now(),
        elapsedMs: 0,
        result: null,
        verify: null,
        currentLocal: null,
        stopped: false,
      };
      coordinatorCorpus = null;
      coordinatorCorpusJob = null;
      lastJobLogKey = '';
      log('coordinator', `job ${id} started · ${cfg.shards} shards · ${fmtInt(cfg.tokens)} tokens · seed ${cfg.seed}`, 'ok');
      log('coordinator', `lag simulation on coordinator: ${els.lag.checked ? 'on' : 'off'}`);
      els.tokens.value = String(cfg.tokens);
      els.shards.value = String(cfg.shards);
      els.seed.value = String(cfg.seed);
      send({ t: 'announce', from: selfId, role: 'coordinator', peers: peerListForWire(), job: jobSnapshot(job) });
      send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      dispatchPending();
      renderAll();
    }

    function handleStop() {
      if (role !== 'coordinator' || !job) return;
      if (job.status !== 'running' && job.status !== 'verifying') return;
      job.status = 'stopped';
      job.stopped = true;
      log('coordinator', `job ${job.id} stopped by user`, 'warn');
      for (const p of peers.values()) {
        if (p.status === 'online') send({ t: 'job-stop', from: selfId, jobId: job.id, reason: 'user stopped' });
      }
      send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      const finished = job;
      job = null;
      coordinatorCorpus = null;
      coordinatorCorpusJob = null;
      renderAll();
      log('coordinator', `job ${finished.id} cleared`, 'warn');
    }

    function leaveCoordinator(reason) {
      if (role !== 'coordinator') return;
      if (job && (job.status === 'running' || job.status === 'verifying')) {
        log('coordinator', `stopping job ${job.id} · ${reason}`, 'warn');
        for (const p of peers.values()) {
          if (p.status === 'online') send({ t: 'job-stop', from: selfId, jobId: job.id, reason });
        }
        send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      }
      job = null;
      coordinatorCorpus = null;
      coordinatorCorpusJob = null;
      setRole('none');
      send({ t: 'leave', from: selfId, role: 'none', at: now() });
      log('system', `left coordinator role · ${reason}`, 'warn');
      renderAll();
    }

    function leaveWorker(reason) {
      if (role !== 'worker') return;
      clearWorkerJob(reason);
      setRole('none');
      send({ t: 'leave', from: selfId, role: 'none', at: now() });
      log('system', `left cluster · ${reason}`, 'warn');
      renderAll();
    }

    function clearWorkerJob(reason) {
      if (workerQueue.length || workerProcessing || workerCurrent) {
        log('worker', `clearing job work · ${reason}`, 'warn');
      }
      workerQueue = [];
      workerCurrent = null;
      workerProcessing = false;
      workerAbandoned = false;
      myJob = null;
      myDone = 0;
      workerCorpus.clear();
      renderAll();
    }

    function setRole(next) {
      role = next;
      if (next === 'coordinator') coordinatorId = selfId;
      else if (next === 'worker') coordinatorId = coordinatorId || null;
      else coordinatorId = null;
      // Timers are shared; the tick decides which message to send.
    }

    // ---------------------------------------------------------------- job dispatch (coordinator)
    function inFlightCount(id) {
      return job ? (job.inFlight.get(id) || 0) : 0;
    }

    function candidateNodes() {
      const list = [{ id: selfId, role: 'coordinator', isSelf: true }];
      for (const p of peers.values()) {
        if (p.status === 'online' && p.role === 'worker') list.push({ id: p.id, role: 'worker', isSelf: false, peer: p });
      }
      return list;
    }

    function dispatchPending() {
      if (!job || job.status !== 'running') return;
      const pending = job.shards.filter((s) => s.state === 'pending');
      if (!pending.length) return;
      const candidates = candidateNodes();
      candidates.sort((a, b) => {
        const da = inFlightCount(a.id);
        const db = inFlightCount(b.id);
        if (da !== db) return da - db;
        const oa = a.peer ? (a.peer.shardsDone || 0) : 0;
        const ob = b.peer ? (b.peer.shardsDone || 0) : 0;
        if (oa !== ob) return oa - ob;
        if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1; // prefer a worker on ties
        return 0;
      });
      const shard = pending[0];
      const target = candidates[0];
      shard.worker = target.id;
      shard.attempt = (shard.attempt || 0) + 1;
      shard.state = 'running';
      shard.progress = null;
      job.inFlight.set(target.id, inFlightCount(target.id) + 1);
      if (target.isSelf) {
        log('coordinator', `dispatched shard ${shard.index + 1}/${job.shards.length} to self (attempt ${shard.attempt})`);
        processCoordinatorShard(shard);
      } else {
        log('coordinator', `dispatched shard ${shard.index + 1}/${job.shards.length} to ${shortId(target.id)} (attempt ${shard.attempt})`);
        send({
          t: 'assign',
          from: selfId,
          jobId: job.id,
          shard: { index: shard.index, start: shard.start, end: shard.end, attempt: shard.attempt },
          tokens: job.config.tokens,
          shardCount: job.shards.length,
          seed: job.config.seed,
        });
      }
      scheduleRender();
    }

    async function processCoordinatorShard(shard) {
      if (!job || job.status !== 'running') return;
      if (shard.state !== 'running' || shard.worker !== selfId) return;
      let corpus = coordinatorCorpus;
      if (!corpus || coordinatorCorpusJob !== job.id) {
        log('coordinator', `generating corpus for ${fmtInt(job.config.tokens)} tokens…`);
        corpus = makeCorpus(job.config.seed, job.config.tokens);
        coordinatorCorpus = corpus;
        coordinatorCorpusJob = job.id;
      }
      const res = await processRange(corpus, shard.start, shard.end, {
        lag: els.lag.checked ? LAG_MS : 0,
        onProgress: (done, total) => {
          if (!job || job.id != null && job.status !== 'running') return;
          shard.progress = total ? done / total : 0;
          job.currentLocal = shard;
          scheduleRender();
        },
        shouldStop: () => !job || job.stopped || job.status !== 'running',
      });
      if (!job) return;
      job.currentLocal = null;
      if (res.cancelled) {
        shard.state = 'pending';
        shard.worker = null;
        shard.progress = null;
        job.inFlight.set(selfId, Math.max(0, inFlightCount(selfId) - 1));
        dispatchPending();
        renderAll();
        return;
      }
      mergeCounts(job.merged, res.counts);
      shard.state = 'done';
      shard.ms = res.ms;
      shard.words = shard.end - shard.start;
      shard.progress = 1;
      job.completed++;
      job.inFlight.set(selfId, Math.max(0, inFlightCount(selfId) - 1));
      log('coordinator', `merged shard ${shard.index + 1}/${job.shards.length} (${fmtMs(res.ms)} · ${fmtInt(shard.words)} tokens)`);
      maybeLogJobProgress();
      send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      if (job.completed >= job.shards.length) {
        await finishJob();
      } else {
        dispatchPending();
      }
      renderAll();
    }

    async function finishJob() {
      if (!job || job.status !== 'running') return;
      job.status = 'verifying';
      log('coordinator', 'all shards merged · verifying with a single-node pass…', 'ok');
      send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      let corpus = coordinatorCorpus;
      if (!corpus || coordinatorCorpusJob !== job.id) {
        corpus = makeCorpus(job.config.seed, job.config.tokens);
        coordinatorCorpus = corpus;
        coordinatorCorpusJob = job.id;
      }
      const single = await processRange(corpus, 0, job.config.tokens, {
        lag: 0,
        onProgress: () => {},
        shouldStop: () => !job || job.status !== 'verifying',
      });
      if (!job || job.status !== 'verifying') return;
      const mergedTotal = Object.values(job.merged).reduce((a, b) => a + b, 0);
      const singleTotal = Object.values(single.counts).reduce((a, b) => a + b, 0);
      const pass = !!single.counts && countsEqual(job.merged, single.counts) && mergedTotal === singleTotal;
      job.verify = {
        pass,
        mergedTotal,
        singleTotal,
        diff: Math.abs(mergedTotal - singleTotal),
      };
      job.result = {
        total: mergedTotal,
        unique: Object.keys(job.merged).length,
        elapsedMs: now() - job.startedAt,
        top: topWords(job.merged, 10),
      };
      job.elapsedMs = job.result.elapsedMs;
      job.status = 'completed';
      log('coordinator', `job ${job.id} complete · ${fmtInt(job.result.total)} tokens · ${fmtInt(job.result.unique)} unique · verify ${pass ? 'PASS' : 'FAIL'}`, pass ? 'ok' : 'err');
      if (pass) {
        log('coordinator', `top: ${job.result.top.slice(0, 5).map((t) => `${t.word}×${t.count}`).join(' · ')}`);
      } else {
        log('coordinator', `verify mismatch: merged ${mergedTotal} vs single ${singleTotal}`, 'err');
      }
      send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      for (const p of peers.values()) {
        if (p.status === 'online') send({ t: 'job-complete', from: selfId, jobId: job.id, job: jobSnapshot(job) });
      }
      lastJobLogKey = `${job.id}:completed`;
      renderAll();
    }

    function maybeLogJobProgress() {
      if (!job) return;
      const key = `${job.id}:${job.completed}`;
      if (key === lastJobLogKey) return;
      lastJobLogKey = key;
      if (job.completed === 0 || job.completed === job.shards.length || job.completed % Math.max(1, Math.ceil(job.shards.length / 8)) === 0) {
        log('coordinator', `job ${job.id} · ${job.completed}/${job.shards.length} shards`, '');
      }
    }

    function releasePeerShards(peerId) {
      if (!job) return;
      let changed = false;
      for (const s of job.shards) {
        if (s.worker === peerId && (s.state === 'running' || s.state === 'pending')) {
          s.state = 'pending';
          s.worker = null;
          s.progress = null;
          s.error = null;
          job.inFlight.set(peerId, Math.max(0, inFlightCount(peerId) - 1));
          changed = true;
          log('coordinator', `released shard ${s.index + 1} from ${shortId(peerId)}`, 'warn');
        }
      }
      if (changed) {
        log('coordinator', `reassigning work from ${shortId(peerId)}`, 'warn');
        dispatchPending();
        renderAll();
      }
    }

    // ---------------------------------------------------------------- message handlers (coordinator)
    function ensurePeer(id, peerRole) {
      let p = peers.get(id);
      if (!p) {
        p = {
          id, role: peerRole || 'worker', lastSeen: now(), status: 'online',
          shardsDone: 0, shardsTotal: 0, latency: null, slow: false, jobId: null, processing: false,
        };
        peers.set(id, p);
        log('peer', `peer online · ${shortId(id)} (${p.role})`, '');
      } else {
        if (peerRole && peerRole !== p.role) {
          p.role = peerRole;
          log('peer', `peer ${shortId(id)} is now ${peerRole}`, '');
        }
        if (p.status !== 'online') {
          p.status = 'online';
          log('peer', `peer ${shortId(id)} online again`, '');
        }
      }
      return p;
    }

    function applyPeers(list) {
      if (!Array.isArray(list)) return;
      const seen = new Set();
      for (const raw of list) {
        if (!raw || !raw.id || raw.id === selfId) continue;
        seen.add(raw.id);
        const p = ensurePeer(raw.id, raw.role);
        p.lastSeen = raw.lastSeen || now();
        p.status = raw.status || 'online';
        p.shardsDone = raw.shardsDone || 0;
        p.shardsTotal = raw.shardsTotal || 0;
        p.latency = raw.latency != null ? raw.latency : null;
        p.slow = !!raw.slow;
        p.jobId = raw.jobId || null;
      }
      for (const id of [...peers.keys()]) {
        if (seen.has(id) || id === coordinatorId) continue;
        const p = peers.get(id);
        if (p && p.status !== 'offline') {
          p.status = 'offline';
          log('peer', `peer ${shortId(id)} missing from coordinator view · marked offline`, 'warn');
        }
      }
    }

    function peerListForWire() {
      return [...peers.values()].map((p) => ({
        id: p.id, role: p.role, lastSeen: p.lastSeen, status: p.status,
        shardsDone: p.shardsDone, shardsTotal: p.shardsTotal,
        latency: p.latency, slow: p.slow, jobId: p.jobId,
      }));
    }

    function sendWelcome(toId) {
      if (role !== 'coordinator' || !toId) return;
      send({
        t: 'welcome',
        from: selfId,
        you: toId,
        peers: peerListForWire(),
        job: jobSnapshot(job),
      });
    }

    function onHello(msg) {
      if (role === 'coordinator') {
        if (msg.role === 'coordinator' && msg.from !== selfId) {
          log('system', `another coordinator ${shortId(msg.from)} sent hello · keeping this coordinator`, 'warn');
          send({ t: 'who-resp', from: selfId, coordinatorId: selfId, job: jobSnapshot(job) });
          return;
        }
        const p = peers.get(msg.from);
        if (p && p.status === 'online' && p.role === 'worker') {
          // Hello after a welcome/heartbeat: refresh liveness, do not re-welcome
          // (otherwise coordinator <-> worker hello/welcome ping-pongs).
          p.lastSeen = now();
          p.status = 'online';
          if (msg.jobId) p.jobId = msg.jobId;
          return;
        }
        const incomingRole = msg.role && msg.role !== 'none' ? msg.role : null;
        const peerRole = incomingRole || (p && p.role && p.role !== 'none' ? p.role : 'worker');
        ensurePeer(msg.from, peerRole);
        sendWelcome(msg.from);
        dispatchPending();
        return;
      }
      if (role === 'worker') {
        if (msg.role === 'coordinator') coordinatorId = msg.from;
        ensurePeer(msg.from, msg.role || 'worker');
        return;
      }
      // none: a hello from another coordinator? adopt it; otherwise ignore.
      if (msg.role === 'coordinator') {
        coordinatorId = msg.from;
        setRole('worker');
        send({ t: 'hello', from: selfId, role: 'worker', at: now() });
        log('worker', `coordinator discovered · ${shortId(msg.from)}`, '');
      }
    }

    function onHeartbeat(msg) {
      if (role === 'coordinator') {
        if (msg.role === 'coordinator' && msg.from !== selfId) {
          log('system', `another coordinator ${shortId(msg.from)} heartbeat · ignoring`, 'warn');
          return;
        }
        const p = ensurePeer(msg.from, msg.role || 'worker');
        p.lastSeen = now();
        p.status = 'online';
        p.jobId = msg.jobId || null;
        p.shardsDone = msg.shardsDone || 0;
        p.shardsTotal = msg.shardsTotal || 0;
        p.processing = !!msg.processing;
        if (msg.jobId && job && msg.jobId !== job.id) {
          log('system', `worker ${shortId(msg.from)} reported old job ${msg.jobId} · sending stop`, 'warn');
          send({ t: 'job-stop', from: selfId, jobId: msg.jobId, reason: 'superseded' });
        }
        return;
      }
      if (role === 'worker') {
        if (msg.role === 'coordinator') coordinatorId = msg.from;
        ensurePeer(msg.from, msg.role || 'worker');
      }
    }

    function onWelcome(msg) {
      if (role === 'coordinator' && msg.from !== selfId) {
        log('system', `unexpected welcome from ${shortId(msg.from)} · yielding`, 'warn');
        yieldToCoordinator(msg.from, msg.job);
        return;
      }
      setRole('worker');
      coordinatorId = msg.from;
      ensurePeer(msg.from, 'coordinator');
      applyPeers(msg.peers || []);
      if (msg.job) {
        if (!myJob || myJob.id !== msg.job.id) clearWorkerJob('new job');
        myJob = msg.job;
        if (msg.job.status === 'running' || msg.job.status === 'verifying') {
          log('worker', `joined cluster · coordinator ${shortId(msg.from)} · job ${msg.job.id} ${msg.job.completed}/${msg.job.total}`, 'ok');
        } else {
          log('worker', `joined cluster · coordinator ${shortId(msg.from)} · no active job`, '');
        }
      } else {
        log('worker', `joined cluster · coordinator ${shortId(msg.from)}`, '');
      }
      send({ t: 'hello', from: selfId, role: 'worker', at: now() });
      paused = false;
      workerAbandoned = false;
      lastCoordinatorMsg = now();
      renderAll();
    }

    function onJoin(msg) {
      if (role !== 'coordinator') return;
      if (msg.role === 'coordinator') {
        log('system', `join request from another coordinator ${shortId(msg.from)} · rejecting`, 'warn');
        send({ t: 'who-resp', from: selfId, coordinatorId: selfId, job: jobSnapshot(job) });
        return;
      }
      ensurePeer(msg.from, msg.role && msg.role !== 'none' ? msg.role : 'worker');
      sendWelcome(msg.from);
      dispatchPending();
    }

    function onWho(msg) {
      if (role !== 'coordinator') return;
      if (msg.role === 'coordinator') {
        send({ t: 'who-resp', from: selfId, coordinatorId: selfId, job: jobSnapshot(job) });
        return;
      }
      ensurePeer(msg.from, msg.role && msg.role !== 'none' ? msg.role : 'worker');
      send({ t: 'who-resp', from: selfId, coordinatorId: selfId, job: jobSnapshot(job) });
    }

    function onWhoResp(msg) {
      if (!msg.coordinatorId || msg.coordinatorId === selfId) return;
      setRole('worker');
      coordinatorId = msg.coordinatorId;
      ensurePeer(msg.coordinatorId, 'coordinator');
      if (msg.job) {
        if (!myJob || myJob.id !== msg.job.id) clearWorkerJob('job from who-resp');
        myJob = msg.job;
      }
      log('worker', `coordinator found · ${shortId(coordinatorId)} · joining`, 'ok');
      send({ t: 'hello', from: selfId, role: 'worker', at: now() });
      if (pendingStart && !pendingStart.resolved) pendingStart.resolve();
      renderAll();
    }

    function onAnnounce(msg) {
      if (msg.role === 'coordinator') {
        if (role === 'coordinator' && msg.from !== selfId) {
          log('system', `yielding to coordinator ${shortId(msg.from)}`, 'warn');
          yieldToCoordinator(msg.from, msg.job);
          return;
        }
        if (role === 'none') {
          setRole('worker');
          coordinatorId = msg.from;
          ensurePeer(msg.from, 'coordinator');
          log('worker', `coordinator discovered · ${shortId(msg.from)}`, 'ok');
          send({ t: 'hello', from: selfId, role: 'worker', at: now() });
          renderAll();
          return;
        }
        if (role === 'worker') {
          if (paused) {
            paused = false;
            log('worker', `coordinator ${shortId(msg.from)} back · resyncing`, 'ok');
          }
          coordinatorId = msg.from;
          ensurePeer(msg.from, 'coordinator');
          applyPeers(msg.peers || []);
          if (msg.job) {
            if (!myJob || myJob.id !== msg.job.id) {
              clearWorkerJob('new job announced');
              myJob = {
                id: msg.job.id,
                status: msg.job.status,
                config: msg.job.config,
                completed: msg.job.completed || 0,
                total: msg.job.total || 0,
                shards: [],
                result: msg.job.result || null,
                verify: msg.job.verify || null,
                startedAt: msg.job.startedAt || 0,
              };
              log('worker', `new job ${msg.job.id} announced · resyncing`, '');
              send({ t: 'hello', from: selfId, role: 'worker', at: now() });
            } else {
              myJob.status = msg.job.status;
              myJob.completed = msg.job.completed;
              myJob.total = msg.job.total;
              if (msg.job.config) myJob.config = msg.job.config;
              if (msg.job.result) myJob.result = msg.job.result;
              if (msg.job.verify) myJob.verify = msg.job.verify;
            }
          }
          lastCoordinatorMsg = now();
          renderAll();
        }
        return;
      }
      // A non-coordinator announce: not actionable; ignore.
    }

    function yieldToCoordinator(coordId, jobSnapshotMsg) {
      if (role === 'coordinator') {
        if (job && (job.status === 'running' || job.status === 'verifying')) {
          log('coordinator', `stopping job ${job.id} · coordinator conflict`, 'warn');
          for (const p of peers.values()) {
            if (p.status === 'online') send({ t: 'job-stop', from: selfId, jobId: job.id, reason: 'coordinator conflict' });
          }
        }
        job = null;
        coordinatorCorpus = null;
        coordinatorCorpusJob = null;
      }
      setRole('worker');
      coordinatorId = coordId;
      if (jobSnapshotMsg) {
        myJob = {
          id: jobSnapshotMsg.id, status: jobSnapshotMsg.status, config: jobSnapshotMsg.config,
          completed: jobSnapshotMsg.completed || 0, total: jobSnapshotMsg.total || 0,
          shards: jobSnapshotMsg.shards || [], result: jobSnapshotMsg.result || null,
          verify: jobSnapshotMsg.verify || null, startedAt: jobSnapshotMsg.startedAt || 0,
        };
        lastJobLogKey = '';
      } else {
        clearWorkerJob('yielded to coordinator');
      }
      paused = false;
      workerAbandoned = false;
      lastCoordinatorMsg = now();
      send({ t: 'hello', from: selfId, role: 'worker', at: now() });
      log('system', `yielded to coordinator ${shortId(coordId)}`, 'warn');
      renderAll();
    }

    // ---------------------------------------------------------------- message handlers (worker)
    function onAssign(msg) {
      if (role !== 'worker') return;
      if (!msg.jobId || (myJob && myJob.id !== msg.jobId)) {
        log('system', `ignoring assign for ${shortId(msg.jobId || '?')} (no matching job)`, 'warn');
        return;
      }
      if (!myJob) {
        myJob = {
          id: msg.jobId, status: 'running',
          config: { tokens: msg.tokens, shards: msg.shardCount, seed: msg.seed },
          completed: 0, total: msg.shardCount, shards: [],
          result: null, verify: null, startedAt: now(),
        };
      }
      const s = msg.shard;
      if (!s || typeof s.index !== 'number' || typeof s.start !== 'number' || typeof s.end !== 'number') return;
      myJob.total = msg.shardCount || myJob.total;
      if (!Array.isArray(myJob.shards)) myJob.shards = [];
      const existing = myJob.shards.find((x) => x.index === s.index);
      if (existing && existing.state === 'done') return;
      if (workerQueue.some((q) => q.index === s.index && q.attempt === s.attempt)) return;
      if (workerCurrent && workerCurrent.index === s.index && workerCurrent.attempt === s.attempt) return;
      if (existing && existing.attempt !== s.attempt) {
        // A new attempt replaced the old one: drop stale queue entries and
        // abort the old current if it was this shard.
        workerQueue = workerQueue.filter((q) => !(q.index === s.index && q.attempt === existing.attempt));
        if (workerCurrent && workerCurrent.index === s.index && workerCurrent.attempt === existing.attempt) {
          workerAbandoned = true;
          log('worker', `shard ${s.index + 1} reassigned to a new attempt · aborting old work`, 'warn');
        }
      }
      if (!existing || existing.attempt !== s.attempt || existing.worker !== selfId || existing.state !== 'running') {
        myJob.shards = myJob.shards.filter((x) => x.index !== s.index);
        myJob.shards.push({
          index: s.index, start: s.start, end: s.end, worker: selfId,
          attempt: s.attempt, state: 'running', ms: null, words: s.end - s.start,
          error: null, progress: null,
        });
      }
      workerQueue.push({ index: s.index, start: s.start, end: s.end, attempt: s.attempt });
      log('worker', `assigned shard ${s.index + 1}/${myJob.total} (attempt ${s.attempt})`, '');
      drainWorkerQueue();
      renderAll();
    }

    // ---------------------------------------------------------------- coordinator results
    async function onMapResult(msg) {
      if (role !== 'coordinator') return;
      if (!job || msg.jobId !== job.id) return;
      const shard = job.shards.find((s) => s.index === msg.shardIndex && s.attempt === msg.attempt && s.worker === msg.from);
      if (!shard || shard.state !== 'running') return; // duplicate/stale/late result
      if (!msg.counts || typeof msg.counts !== 'object') return;
      mergeCounts(job.merged, msg.counts);
      const pp = peers.get(msg.from);
      if (pp) pp.shardsDone = (pp.shardsDone || 0) + 1;
      shard.state = 'done';
      shard.ms = msg.ms;
      shard.words = msg.tokens;
      shard.progress = 1;
      job.completed++;
      job.inFlight.set(msg.from, Math.max(0, inFlightCount(msg.from) - 1));
      log('coordinator', `merged shard ${shard.index + 1}/${job.shards.length} from ${shortId(msg.from)} (${fmtMs(msg.ms)} · ${fmtInt(msg.tokens)} tokens)`);
      maybeLogJobProgress();
      send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      if (job.completed >= job.shards.length) {
        await finishJob();
      } else {
        dispatchPending();
      }
      renderAll();
    }

    function onMapError(msg) {
      if (role !== 'coordinator' || !job || msg.jobId !== job.id) return;
      const shard = job.shards.find((s) => s.index === msg.shardIndex && s.attempt === msg.attempt && s.worker === msg.from);
      if (!shard || shard.state !== 'running') return;
      shard.state = 'pending';
      shard.worker = null;
      shard.progress = null;
      job.inFlight.set(msg.from, Math.max(0, inFlightCount(msg.from) - 1));
      log('coordinator', `shard ${shard.index + 1} failed on ${shortId(msg.from)}: ${msg.message || 'unknown'} · requeueing`, 'warn');
      send({ t: 'job-update', from: selfId, job: jobSnapshot(job) });
      dispatchPending();
      renderAll();
    }

    function handleMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.t) {
        case 'hello': onHello(msg); break;
        case 'heartbeat': onHeartbeat(msg); break;
        case 'welcome': onWelcome(msg); break;
        case 'join': onJoin(msg); break;
        case 'who': onWho(msg); break;
        case 'who-resp': onWhoResp(msg); break;
        case 'announce': onAnnounce(msg); break;
        case 'assign': onAssign(msg); break;
        case 'map-result': onMapResult(msg); break;
        case 'map-error': onMapError(msg); break;
        case 'job-update': onJobUpdate(msg); break;
        case 'job-complete': onJobComplete(msg); break;
        case 'job-stop': onJobStop(msg); break;
        case 'job-error': onJobError(msg); break;
        case 'ping': onPing(msg); break;
        case 'pong': onPong(msg); break;
        case 'leave':
        case 'bye': onLeave(msg); break;
        default:
          log('system', `unknown message ${msg.t || '?'} from ${shortId(msg.from || '?')}`, 'warn');
      }
    }

    function getWorkerCorpus(job) {
      if (!job) return null;
      if (workerCorpus.has(job.id)) return workerCorpus.get(job.id);
      const corpus = makeCorpus(job.config.seed, job.config.tokens);
      workerCorpus.set(job.id, corpus);
      return corpus;
    }

    function drainWorkerQueue() {
      if (disposed || role !== 'worker' || workerProcessing || !workerQueue.length || paused) return;
      const job = myJob;
      if (!job) return;
      const item = workerQueue.shift();
      workerCurrent = item;
      workerProcessing = true;
      workerAbandoned = false;
      const corpus = getWorkerCorpus(job);
      if (!corpus) { workerProcessing = false; workerCurrent = null; return; }
      log('worker', `processing shard ${item.index + 1}/${job.total} (${fmtInt(item.end - item.start)} tokens)`, '');
      const stillMine = () => {
        if (!myJob || myJob.id !== job.id) return false;
        const s = (myJob.shards || []).find((x) => x.index === item.index);
        return !!(s && s.worker === selfId && s.attempt === item.attempt && s.state === 'running');
      };
      processRange(corpus, item.start, item.end, {
        lag: els.lag.checked ? LAG_MS : 0,
        onProgress: (done, total) => {
          if (workerCurrent !== item) return;
          item.progress = total ? done / total : 0;
          scheduleRender();
        },
        shouldStop: () => workerAbandoned || !stillMine(),
      }).then((res) => {
        workerProcessing = false;
        if (workerCurrent === item) workerCurrent = null;
        if (res.cancelled) {
          log('worker', `abandoned shard ${item.index + 1} (reassigned/completed elsewhere)`, 'warn');
          renderAll();
          drainWorkerQueue();
          return;
        }
        myDone++;
        send({
          t: 'map-result',
          from: selfId,
          jobId: job.id,
          shardIndex: item.index,
          attempt: item.attempt,
          counts: res.counts,
          tokens: item.end - item.start,
          ms: res.ms,
        });
        log('worker', `sent map-result shard ${item.index + 1} (${fmtMs(res.ms)} · ${fmtInt(item.end - item.start)} tokens)`, 'ok');
        scheduleRender();
        drainWorkerQueue();
      }).catch((err) => {
        workerProcessing = false;
        if (workerCurrent === item) workerCurrent = null;
        log('worker', `shard ${item.index + 1} failed: ${err.message}`, 'err');
        send({ t: 'map-error', from: selfId, jobId: job.id, shardIndex: item.index, attempt: item.attempt, message: err.message });
        drainWorkerQueue();
      });
    }

    function syncWorkerJob(snapshot) {
      if (!snapshot) return;
      const prevStatus = myJob ? myJob.status : null;
      if (!myJob || myJob.id !== snapshot.id) {
        clearWorkerJob('job changed');
        myJob = snapshot;
        lastJobLogKey = '';
        log('worker', `job ${snapshot.id} ${snapshot.status} · ${snapshot.completed}/${snapshot.total}`, '');
      } else {
        myJob = snapshot;
        // Drop queued/current work the coordinator no longer owns.
        workerQueue = workerQueue.filter((q) => {
          const s = (myJob.shards || []).find((x) => x.index === q.index);
          const ok = !!(s && s.worker === selfId && s.attempt === q.attempt && s.state === 'running');
          if (!ok) log('worker', `dropping queued shard ${q.index + 1} (no longer assigned)`, 'warn');
          return ok;
        });
        if (workerCurrent) {
          const s = (myJob.shards || []).find((x) => x.index === workerCurrent.index);
          const ok = !!(s && s.worker === selfId && s.attempt === workerCurrent.attempt && s.state === 'running');
          if (ok) workerAbandoned = false;
          else {
            workerAbandoned = true;
            log('worker', `current shard ${workerCurrent.index + 1} was reassigned/completed elsewhere · aborting`, 'warn');
          }
        }
        // If the coordinator faded and cleared our current, resume it when the
        // snapshot shows it still running on us. If it was reassigned, stay
        // idle and wait for a fresh assign.
        if (!workerCurrent && !workerProcessing && !paused && snapshot.status === 'running') {
          const mine = (snapshot.shards || []).find((s) => s.worker === selfId && s.state === 'running');
          if (mine && !workerQueue.some((q) => q.index === mine.index && q.attempt === mine.attempt)) {
            workerQueue.push({ index: mine.index, start: mine.start, end: mine.end, attempt: mine.attempt });
            drainWorkerQueue();
          }
        }
        if (snapshot.status !== prevStatus) lastJobLogKey = '';
      }
      lastCoordinatorMsg = now();
      renderAll();
    }

    function onJobUpdate(msg) {
      if (role !== 'worker' || !msg.job) return;
      if (msg.from !== coordinatorId) {
        log('system', `ignoring job-update from non-coordinator ${shortId(msg.from)}`, 'warn');
        return;
      }
      if (!myJob || myJob.id !== msg.job.id) {
        clearWorkerJob('new job');
        myJob = msg.job;
        lastJobLogKey = '';
        log('worker', `job ${msg.job.id} ${msg.job.status} · ${msg.job.completed}/${msg.job.total}`, 'ok');
      } else {
        if (paused) {
          paused = false;
          log('worker', `coordinator ${shortId(coordinatorId)} back · resyncing`, 'ok');
        }
        syncWorkerJob(msg.job);
        const key = `${msg.job.id}:${msg.job.status}:${msg.job.completed}`;
        if (key !== lastJobLogKey) {
          lastJobLogKey = key;
          log('worker', `job ${msg.job.id} · ${msg.job.completed}/${msg.job.total} shards`, '');
        }
      }
      renderAll();
    }

    function onJobComplete(msg) {
      if (role !== 'worker') return;
      const jobId = msg.jobId || (msg.job && msg.job.id);
      if (!myJob || jobId !== myJob.id) {
        log('system', `ignoring job-complete for ${shortId(jobId || '?')}`, 'warn');
        return;
      }
      myJob = msg.job;
      workerQueue = [];
      workerCurrent = null;
      workerProcessing = false;
      workerAbandoned = false;
      const ok = msg.job.verify && msg.job.verify.pass;
      log('worker', `job complete · ${msg.job.verify ? (ok ? 'verify PASS' : 'verify FAIL') : 'no verify'} · ${fmtInt(msg.job.result ? msg.job.result.total : 0)} tokens`, ok ? 'ok' : 'err');
      lastJobLogKey = `${msg.job.id}:completed`;
      renderAll();
    }

    function onJobStop(msg) {
      if (role !== 'worker') return;
      if (!myJob || msg.jobId !== myJob.id) return;
      clearWorkerJob('job stopped by coordinator');
      log('worker', `job stopped by coordinator`, 'warn');
      renderAll();
    }

    function onJobError(msg) {
      if (role !== 'worker') return;
      if (!myJob || msg.jobId !== myJob.id) return;
      clearWorkerJob('job error');
      log('worker', `job error: ${msg.message || 'unknown'}`, 'err');
      renderAll();
    }

    function onPing(msg) {
      if (msg.to !== selfId) return;
      if (msg.from === coordinatorId && role === 'worker') noteCoordinatorMessage();
      send({ t: 'pong', from: selfId, to: msg.from, sentAt: msg.sentAt, now: now() });
      if (role === 'worker' && msg.from === coordinatorId) {
        const p = peers.get(msg.from);
        if (p) p.latency = now() - msg.sentAt;
      }
    }

    function onPong(msg) {
      if (msg.to !== selfId) return;
      const p = peers.get(msg.from);
      if (p) p.latency = now() - msg.sentAt;
    }

    function onLeave(msg) {
      if (msg.from === selfId) return;
      if (role === 'coordinator') {
        const p = peers.get(msg.from);
        if (p) {
          p.status = 'offline';
          p.lastSeen = now();
          log('peer', `peer ${shortId(msg.from)} left`, 'warn');
          releasePeerShards(msg.from);
        }
        renderAll();
      } else if (role === 'worker') {
        const p = peers.get(msg.from);
        if (p) {
          p.status = 'offline';
          p.lastSeen = now();
          log('peer', `peer ${shortId(msg.from)} left`, 'warn');
        }
        if (msg.from === coordinatorId) coordinatorFaded();
        renderAll();
      }
    }

    function noteCoordinatorMessage() {
      lastCoordinatorMsg = now();
      if (role === 'worker' && paused) {
        paused = false;
        workerAbandoned = false;
        workerQueue = [];
        workerCurrent = null;
        workerProcessing = false;
        log('worker', `coordinator ${shortId(coordinatorId)} back · resyncing`, 'ok');
        send({ t: 'hello', from: selfId, role: 'worker', at: now() });
        renderAll();
      }
    }

    function coordinatorFaded() {
      if (role !== 'worker' || !coordinatorId) return;
      if (paused) return;
      paused = true;
      workerQueue = [];
      workerCurrent = null;
      workerProcessing = false;
      workerAbandoned = true;
      if (myJob && (myJob.status === 'running' || myJob.status === 'verifying')) {
        myJob.status = 'paused';
        log('worker', `coordinator ${shortId(coordinatorId)} offline · job paused`, 'warn');
      }
      renderAll();
    }

    // ---------------------------------------------------------------- coordinator stale check
    function staleCheck() {
      if (disposed) return;
      const t = now();
      if (role === 'coordinator') {
        let changed = false;
        for (const [id, p] of peers) {
          if (t - p.lastSeen > STALE_MS) {
            p.status = 'offline';
            p.lastSeen = t;
            log('peer', `peer ${shortId(id)} stale · releasing shards`, 'warn');
            releasePeerShards(id);
            changed = true;
          }
        }
        if (changed) renderAll();
      } else if (role === 'worker') {
        if (coordinatorId && myJob && (myJob.status === 'running' || myJob.status === 'verifying')) {
          if (t - lastCoordinatorMsg > STALE_MS) coordinatorFaded();
        }
      }
    }

    // ---------------------------------------------------------------- timers / channel
    function tick() {
      if (disposed) return;
      if (role === 'coordinator') {
        send({ t: 'announce', from: selfId, role: 'coordinator', peers: peerListForWire(), job: jobSnapshot(job) });
      } else if (role === 'worker') {
        send({
          t: 'heartbeat', from: selfId, role: 'worker',
          jobId: myJob ? myJob.id : null,
          shardsDone: myDone,
          shardsTotal: myAssignedCount(),
          processing: workerProcessing,
        });
      } else {
        send({ t: 'hello', from: selfId, role: 'none', at: now() });
      }
    }

    function broadcastPings() {
      if (role !== 'coordinator') return;
      for (const p of peers.values()) {
        if (p.status === 'online') send({ t: 'ping', from: selfId, to: p.id, sentAt: now() });
      }
    }

    function send(msg) {
      if (disposed || !channel) return;
      try {
        channel.postMessage(Object.assign({}, msg, { from: selfId, ts: now() }));
      } catch (e) {
        log('system', `send failed: ${e.message}`, 'err');
      }
    }

    function startTimers() {
      if (tickTimer) clearInterval(tickTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (staleTimer) clearInterval(staleTimer);
      if (uiTimer) clearInterval(uiTimer);
      tickTimer = setInterval(tick, TICK_MS);
      pingTimer = setInterval(broadcastPings, PING_MS);
      staleTimer = setInterval(staleCheck, 1000);
      uiTimer = setInterval(() => { if (!document.hidden) renderAll(); }, 1000);
      tick();
    }

    function handlePageHide() {
      if (leaving || disposed) return;
      leaving = true;
      if (role === 'coordinator' && job && (job.status === 'running' || job.status === 'verifying')) {
        for (const p of peers.values()) {
          if (p.status === 'online') send({ t: 'job-stop', from: selfId, jobId: job.id, reason: 'page hidden' });
        }
      }
      send({ t: 'leave', from: selfId, role, at: now() });
    }

    function destroy() {
      if (disposed) return;
      disposed = true;
      if (tickTimer) clearInterval(tickTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (staleTimer) clearInterval(staleTimer);
      if (uiTimer) clearInterval(uiTimer);
      if (renderTimer) clearTimeout(renderTimer);
      if (pageHideHandler) window.removeEventListener('pagehide', pageHideHandler);
      if (channel) {
        try { send({ t: 'leave', from: selfId, role, at: now() }); } catch (e) { /* ignore */ }
        try { channel.close(); } catch (e) { /* ignore */ }
      }
      channel = null;
      rootEl = null;
      els = {};
      logScroll = null;
    }

    // ---------------------------------------------------------------- mount
    function mount(body, win) {
      if (!body) return;
      buildUI();
      body.appendChild(rootEl);
      els.lag.checked = false;
      pageHideHandler = handlePageHide;
      window.addEventListener('pagehide', pageHideHandler);
      if ('BroadcastChannel' in window) {
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (event) => handleMessage(event.data);
        log('system', `channel ${CHANNEL_NAME} open`, '');
      } else {
        log('system', 'BroadcastChannel unavailable · solo mode', 'err');
      }
      startTimers();
      // Give the other tabs a moment to announce before the first hello.
      setTimeout(() => { if (!disposed) send({ t: 'hello', from: selfId, role, at: now() }); }, 50);
      window.__qminskyCluster = {
        status: () => ({
          role, selfId, coordinatorId,
          peers: [...peers.values()].map((p) => ({ ...p })),
          job: job ? publicJob(job) : null,
          myJob: myJob ? publicJob(myJob) : null,
          queue: workerQueue.length,
          processing: workerProcessing,
          paused,
          tab,
        }),
        launch: () => launch('cluster'),
        openNodeWindow,
      };
      renderAll();
      log('system', `node ${shortId(selfId)} ready · channel ${CHANNEL_NAME}`, '');
    }

    function onPageHideFn() { handlePageHide(); }

    function openNodeWindow() {
      if (location.protocol === 'file:') {
        toastLocal('Serve the OS over http:// … BroadcastChannel needs an origin');
        return;
      }
      let url;
      try {
        const u = new URL(location.href);
        u.searchParams.set('cluster', '1');
        url = u.toString();
      } catch (e) {
        url = location.origin + location.pathname + '?cluster=1';
      }
      let win = null;
      try { win = window.open(url, '_blank', 'width=1100,height=760'); } catch (e) { win = null; }
      if (!win) {
        toastLocal(`Open this URL in a second OS window: ${url}`);
      } else {
        log('system', `opened a node window for this cluster`);
      }
    }

    function toastLocal(msg) {
      // The OS provides a global toast; fall back to the log if not.
      if (typeof toast === 'function') toast(msg, 'warn');
      else log('system', msg, 'warn');
    }

    return {
      label: 'Cluster',
      icon: '⬡',
      defaultWidth: 1080,
      defaultHeight: 740,
      baseMem: 8192,
      mount,
      destroy,
    };
  }

  // ---------------------------------------------------------------- registration
  if (typeof appRegistry !== 'undefined' && appRegistry) {
    appRegistry.set('cluster', {
      name: 'cluster',
      label: 'Cluster',
      icon: '⬡',
      kind: 'app',
      priority: 1,
      baseMem: 8192,
      desc: 'multi-tab distributed map-reduce · BroadcastChannel · simulated nodes',
      create: (opts) => makeCluster(opts),
    });

    if (typeof DESKTOP_APPS !== 'undefined' && DESKTOP_APPS) {
      if (!DESKTOP_APPS.some((a) => a.name === 'cluster')) {
        DESKTOP_APPS.push({ name: 'cluster', label: 'Cluster', icon: '⬡' });
      }
      if (typeof buildDesktopIcons === 'function') buildDesktopIcons();
    }
    if (typeof buildStartMenu === 'function') buildStartMenu();

    if (typeof OS !== 'undefined' && OS.commands) {
      Object.assign(OS.commands, {
        cluster: (tokens) => {
          if (tokens && tokens[1] === 'status') {
            const st = window.__qminskyCluster && window.__qminskyCluster.status();
            if (!st) return ['cluster: no app in this window'];
            const jobTxt = st.job ? ` · job ${st.job.id} ${st.job.completed}/${st.job.total}` : '';
            return [`cluster: ${st.role} · ${st.peers.length} peer(s)${jobTxt}`];
          }
          launch('cluster');
          return [];
        },
      });
    }

    if (typeof HELP !== 'undefined' && HELP) {
      HELP.cluster = 'open the multi-tab cluster app: cluster [status] · BroadcastChannel, simulated nodes';
    }
  }

  // Auto-launch in a node window opened by the app (?cluster=1).
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(location.search);
    if (params.get('cluster') === '1') {
      const tryLaunch = () => {
        if (typeof launch === 'function' && appRegistry && appRegistry.get('cluster')) launch('cluster');
      };
      if (document.readyState === 'complete') setTimeout(tryLaunch, 60);
      else window.addEventListener('load', () => setTimeout(tryLaunch, 60), { once: true });
    }
  }
})();