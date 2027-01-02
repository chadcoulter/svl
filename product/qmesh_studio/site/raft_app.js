/* ============================================================
   QMinSky OS — Raft consensus lab
   ----------------------------------------------------------------
   A multi-tab Raft demo. Each OS window/tab is one simulated node;
   nodes discover each other over BroadcastChannel, elect a leader with
   randomized timeouts, replicate an append-only log, commit on a
   majority, and apply entries to a tiny key-value state machine.

   Job: set key=value / inc key.  The leader appends a client entry,
   replicates it, commits once a majority has it, and every node applies
   the same entry in index order.  Fault buttons kill or partition the
   leader/follower; healing rebalances the cluster.

   This is a teaching/lab implementation, not a production Raft: there
   is no persistence, snapshots, membership changes beyond the fixed
   1–3 node demo, or linearized read-index lease across partitions.
   Nodes are simulated in this browser.
   ============================================================ */
(function () {
  'use strict';

  const CHANNEL_NAME = 'qminsky-raft-v1';
  const TICK_MS = 100;
  const HEARTBEAT_MS = 150;
  const ELECTION_MIN_MS = 1200;
  const ELECTION_MAX_MS = 2400;
  const STALE_MS = 5000;
  const READ_LEASE_MS = 3000;
  const LOG_MAX = 400;

  // ---------------------------------------------------------------- utils
  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const now = () => Date.now();
  const shortId = (id) => String(id == null ? '—' : id).replace(/^node-/, '').slice(0, 8);
  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
  const fmtMs = (ms) => ms == null ? '—' : (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
  const fmtAge = (ms) => ms == null ? '—' : (ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`);
  const randElection = () => ELECTION_MIN_MS + Math.random() * (ELECTION_MAX_MS - ELECTION_MIN_MS);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function randomId() {
    try {
      if (window.crypto && crypto.randomUUID) return crypto.randomUUID().slice(0, 8);
    } catch (e) { /* ignore */ }
    return Math.random().toString(36).slice(2, 10);
  }
  function parseCommand(cmd) {
    const s = String(cmd || '').trim();
    let m = /^set\s+([A-Za-z0-9_.-]+)\s*=\s*(.*)$/s.exec(s);
    if (m) return { kind: 'set', key: m[1], value: m[2].trim() };
    m = /^inc\s+([A-Za-z0-9_.-]+)(?:\s*=\s*(-?\d+))?\s*$/s.exec(s);
    if (m) return { kind: 'inc', key: m[1], by: m[2] == null ? 1 : Number(m[2]) };
    return { kind: 'raw', value: s };
  }
  function applyCommand(kv, cmd) {
    if (String(cmd).trim() === '__noop') return kv;
    const p = parseCommand(cmd);
    if (p.kind === 'set') kv[p.key] = p.value;
    else if (p.kind === 'inc') kv[p.key] = String(Number(kv[p.key] || 0) + p.by);
    else kv['__log'] = (kv['__log'] || '') + cmd + '\n';
    return kv;
  }
  function visibleKv(kv) {
    const out = [];
    for (const k of Object.keys(kv)) if (!k.startsWith('__')) out.push([k, kv[k]]);
    return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
  function kvText(kv) {
    const rows = visibleKv(kv);
    return rows.length ? rows.map(([k, v]) => `${k}=${v}`).join(' · ') : '(empty)';
  }
  function escapeHtml(s) { return esc(s); }

  // ---------------------------------------------------------------- app
  function makeRaft(opts) {
    opts = opts || {};
    let rootEl = null;
    let channel = null;
    let disposed = false;
    let tab = 'consensus';
    let els = {};
    let logScroll = null;
    let tickTimer = null, uiTimer = null, renderTimer = null;
    let pageHideHandler = null;
    let lastRender = 0;

    const params = new URLSearchParams(location.search);
    const selfId = params.get('raft') || ('n' + randomId());
    const queryId = params.get('raft');

    let term = 0;
    let votedFor = null;
    let role = 'follower';               // follower | candidate | leader
    let leaderId = null;
    let raftLog = [];                        // [{index, term, command}]
    let commitIndex = 0;
    let lastApplied = 0;
    let kv = {};
    let dead = false;
    let partitioned = false;
    let electionDeadline = now() + randElection();
    let votes = new Set();
    let nextIndex = new Map();
    let matchIndex = new Map();
    let lastHeartbeatSent = 0;
    let lastHelloSent = 0;
    let lastQuorumAck = now();
    let heartbeatAcks = new Set();
    let knownSize = 1;
    let peers = new Map();               // id -> peer metadata
    let pendingWrites = new Map();       // writeId -> {command,index,status,from}
    let writeSeq = 0;
    let clientStatus = { text: 'idle · submit a write from the leader tab', kind: 'idle', writeId: null };
    let leaving = false;

    // ---------------------------------------------------------------- helpers
    function quorum() { return Math.floor(knownSize / 2) + 1; }
    function ensurePeer(id) {
      if (!id || id === selfId) return null;
      let p = peers.get(id);
      if (!p) {
        p = {
          id, lastSeen: 0, role: 'unknown', term: 0, leaderId: null,
          logLen: 0, commitIndex: 0, dead: false, partitioned: false,
        };
        peers.set(id, p);
        knownSize = Math.max(knownSize, peers.size + 1);
      }
      return p;
    }
    function peerAlive(id) {
      const p = peers.get(id);
      if (!p) return false;
      return !p.dead && !p.partitioned && (now() - p.lastSeen) < STALE_MS;
    }
    function aliveCount() {
      let n = 1; // self
      for (const p of peers.values()) if (peerAlive(p.id)) n++;
      return n;
    }
    function peerList() {
      return [...peers.values()].map((p) => ({
        id: p.id, lastSeen: p.lastSeen, role: p.role, term: p.term,
        leaderId: p.leaderId, logLen: p.logLen, commitIndex: p.commitIndex,
        alive: peerAlive(p.id),
      }));
    }
    function send(msg) {
      if (disposed || !channel) return;
      if (dead || partitioned) {
        // Control messages must be able to reach the rest of the cluster so a
        // killed/partitioned node can be healed; normal traffic cannot.
        const control = (msg.t === 'fault' && msg.mode === 'heal') || msg.t === 'reset';
        if (!control) return;
      }
      try {
        channel.postMessage(Object.assign({}, msg, { from: selfId, ts: now() }));
      } catch (e) {
        log('system', `send failed: ${e.message}`, 'err');
      }
    }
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
    function updateLogCount() {
      const n = logScroll ? logScroll.childElementCount : 0;
      if (els.logCount) els.logCount.textContent = String(n);
      if (els.logCount2) els.logCount2.textContent = `${n} msgs`;
    }
    function scheduleRender() {
      if (renderTimer) return;
      renderTimer = setTimeout(() => { renderTimer = null; renderAll(); }, 50);
    }
    function renderAll() {
      if (disposed || !rootEl) return;
      lastRender = now();
      const isLeader = role === 'leader';
      const isCandidate = role === 'candidate';
      rootEl.classList.toggle('is-leader', isLeader);
      rootEl.classList.toggle('is-candidate', isCandidate);
      rootEl.classList.toggle('is-dead', dead);
      rootEl.classList.toggle('is-partitioned', partitioned);

      els.roleDot.className = 'cluster-dot ' + (dead ? 'offline' : partitioned ? 'warn' : isLeader ? 'coordinator' : isCandidate ? 'warn' : 'worker');
      els.roleText.textContent = dead ? 'dead' : partitioned ? 'partitioned' : isLeader ? 'leader' : isCandidate ? 'candidate' : 'follower';
      els.nodeText.textContent = shortId(selfId);
      els.termText.textContent = `term ${term}`;
      els.clusterText.textContent = `${knownSize} node${knownSize === 1 ? '' : 's'} · quorum ${quorum()}`;
      els.peerText.textContent = `${peers.size} peer${peers.size === 1 ? '' : 's'}`;
      els.summary.textContent = dead ? 'this node is dead' :
        partitioned ? 'this node is partitioned' :
        isLeader ? `leader · term ${term} · ${aliveCount()}/${knownSize} alive` :
        isCandidate ? `candidate · term ${term} · voting…` :
        `follower · term ${term} · leader ${leaderId ? shortId(leaderId) : 'none'}`;

      renderNodes();
      renderTopology();
      renderLogTable();
      renderKv();
      renderClient();
      renderControls();
      updateLogCount();
    }

    // ---------------------------------------------------------------- UI
    function buildUI() {
      rootEl = document.createElement('div');
      rootEl.className = 'cluster-app raft-app';
      rootEl.innerHTML = `
        <div class="cluster-head">
          <div class="cluster-id">
            <div class="cluster-title">Raft <span class="cluster-sub">consensus lab · BroadcastChannel · simulated nodes</span></div>
            <div class="cluster-meta">
              <span class="cluster-dot offline" data-role-dot></span>
              <span data-role-text>follower</span>
              <span class="cluster-sep">·</span>
              <span data-term-text>term 0</span>
              <span class="cluster-sep">·</span>
              <span data-node-text>n-…</span>
              <span class="cluster-sep">·</span>
              <span data-cluster-text>1 node · quorum 1</span>
              <span class="cluster-sep">·</span>
              <span data-peer-text>0 peers</span>
            </div>
          </div>
          <div class="cluster-actions">
            <button class="btn" data-add-node type="button">Add node window</button>
            <button class="btn danger" data-kill-leader type="button" disabled>Kill leader</button>
            <button class="btn danger" data-kill-follower type="button" disabled>Kill follower</button>
            <button class="btn warn" data-partition-leader type="button" disabled>Partition leader</button>
            <button class="btn warn" data-partition-follower type="button" disabled>Partition follower</button>
            <button class="btn ghost" data-heal type="button" disabled>Heal</button>
            <button class="btn ghost" data-reset type="button">Reset</button>
          </div>
        </div>
        <div class="cluster-toolbar">
          <div class="cluster-tabs" role="tablist" aria-label="Raft views">
            <button class="cluster-tab active" data-tab="consensus" type="button" role="tab">Consensus</button>
            <button class="cluster-tab" data-tab="log" type="button" role="tab">Message log <span class="cluster-tab-count" data-log-count>0</span></button>
          </div>
          <div class="cluster-toolbar-right">
            <span class="cluster-job-summary" data-summary>single node · electing leader…</span>
            <button class="btn ghost sm" data-clear-log type="button" title="Clear message log">Clear</button>
          </div>
        </div>
        <div class="cluster-body">
          <section class="cluster-panel active" data-panel="consensus" role="tabpanel">
            <div class="raft-consensus">
              <div class="raft-nodes" data-node-cards></div>
              <div class="raft-lower">
                <div class="raft-panel">
                  <div class="cluster-panel-k">live topology</div>
                  <div class="raft-topo">
                    <svg class="raft-topo-svg" data-topo-svg viewBox="0 0 620 340" role="img" aria-label="Raft topology"></svg>
                    <div class="raft-peer-list" data-peer-list></div>
                  </div>
                  <div class="raft-legend">
                    <span><i class="raft-line live"></i>live link</span>
                    <span><i class="raft-line stale"></i>stale/offline</span>
                    <span><i class="raft-line partition"></i>partition</span>
                    <span class="dim">nodes are simulated in this browser</span>
                  </div>
                </div>
                <div class="raft-panel">
                  <div class="cluster-panel-k">consensus log</div>
                  <div class="raft-log-table" data-log-table></div>
                  <div class="raft-kv-head"><span>state machine</span><span class="dim" data-kv-count></span></div>
                  <div class="raft-kv" data-kv></div>
                </div>
              </div>
            </div>
          </section>
          <section class="cluster-panel" data-panel="log" role="tabpanel">
            <div class="cluster-log-head"><span>message log</span><span class="dim" data-log-count2>0 msgs</span></div>
            <div class="cluster-log" data-log-scroll></div>
          </section>
        </div>
        <div class="raft-client-bar">
          <div class="raft-client-form">
            <span class="raft-client-k">client write</span>
            <input class="input" data-client-input value="set alpha=42" aria-label="Raft command" />
            <button class="btn primary" data-client-submit type="button">Submit to leader</button>
            <button class="btn" data-client-read type="button">Linearizable read</button>
          </div>
          <div class="raft-client-status" data-client-status>idle · submit a write from the leader tab</div>
        </div>
      `;

      els = {
        root: rootEl,
        roleDot: $('[data-role-dot]', rootEl),
        roleText: $('[data-role-text]', rootEl),
        nodeText: $('[data-node-text]', rootEl),
        termText: $('[data-term-text]', rootEl),
        clusterText: $('[data-cluster-text]', rootEl),
        peerText: $('[data-peer-text]', rootEl),
        summary: $('[data-summary]', rootEl),
        addNode: $('[data-add-node]', rootEl),
        killLeader: $('[data-kill-leader]', rootEl),
        killFollower: $('[data-kill-follower]', rootEl),
        partitionLeader: $('[data-partition-leader]', rootEl),
        partitionFollower: $('[data-partition-follower]', rootEl),
        heal: $('[data-heal]', rootEl),
        reset: $('[data-reset]', rootEl),
        nodeCards: $('[data-node-cards]', rootEl),
        topoSvg: $('[data-topo-svg]', rootEl),
        peerList: $('[data-peer-list]', rootEl),
        logTable: $('[data-log-table]', rootEl),
        kv: $('[data-kv]', rootEl),
        kvCount: $('[data-kv-count]', rootEl),
        clientInput: $('[data-client-input]', rootEl),
        clientSubmit: $('[data-client-submit]', rootEl),
        clientRead: $('[data-client-read]', rootEl),
        clientStatus: $('[data-client-status]', rootEl),
        logScroll: $('[data-log-scroll]', rootEl),
        logCount: $('[data-log-count]', rootEl),
        logCount2: $('[data-log-count2]', rootEl),
        clearLog: $('[data-clear-log]', rootEl),
      };

      els.addNode.addEventListener('click', openNodeWindow);
      els.killLeader.addEventListener('click', () => kill('leader'));
      els.killFollower.addEventListener('click', () => kill('follower'));
      els.partitionLeader.addEventListener('click', () => partition('leader'));
      els.partitionFollower.addEventListener('click', () => partition('follower'));
      els.heal.addEventListener('click', heal);
      els.reset.addEventListener('click', resetCluster);
      els.clientSubmit.addEventListener('click', submitClient);
      els.clientRead.addEventListener('click', readClient);
      els.clientInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitClient(); });
      els.clearLog.addEventListener('click', clearLog);
      rootEl.querySelectorAll('[data-tab]').forEach((btn) => {
        btn.addEventListener('click', () => setTab(btn.dataset.tab));
      });
      logScroll = els.logScroll;
    }

    function setTab(next) {
      tab = next;
      rootEl.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      rootEl.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('active', p.dataset.panel === tab));
      if (tab === 'log' && logScroll) logScroll.scrollTop = logScroll.scrollHeight;
      scheduleRender();
    }

    function clearLog() {
      if (!logScroll) return;
      logScroll.innerHTML = '';
      updateLogCount();
      log('system', 'log cleared');
    }

    // ---------------------------------------------------------------- rendering
    function allNodes() {
      const nodes = [{
        id: selfId, role, term, leaderId, logLen: raftLog.length, commitIndex,
        lastSeen: now(), alive: !dead && !partitioned, self: true,
        dead, partitioned, isLeader: role === 'leader', isCandidate: role === 'candidate',
      }];
      for (const p of peers.values()) {
        if (p.id === selfId) continue;
        const alive = peerAlive(p.id);
        nodes.push({
          id: p.id, role: p.role, term: p.term, leaderId: p.leaderId,
          logLen: p.logLen, commitIndex: p.commitIndex, lastSeen: p.lastSeen,
          alive, self: false, dead: !alive, partitioned: false,
          isLeader: p.role === 'leader', isCandidate: p.role === 'candidate',
        });
      }
      return nodes;
    }

    function renderNodes() {
      if (!els.nodeCards) return;
      const nodes = allNodes();
      const sorted = nodes.slice().sort((a, b) => {
        if (a.self && !b.self) return -1;
        if (!a.self && b.self) return 1;
        if (a.isLeader && !b.isLeader) return -1;
        if (!a.isLeader && b.isLeader) return 1;
        return String(a.id).localeCompare(String(b.id));
      });
      els.nodeCards.innerHTML = sorted.map((n) => {
        const cls = [
          'raft-node-card',
          n.self ? 'is-me' : '',
          n.dead ? 'is-dead' : '',
          !n.dead && n.partitioned ? 'is-partitioned' : '',
          n.isLeader ? 'is-leader' : '',
          n.isCandidate ? 'is-candidate' : '',
          !n.isLeader && !n.isCandidate && !n.dead ? 'is-follower' : '',
        ].filter(Boolean).join(' ');
        const state = n.dead ? 'dead' : n.partitioned ? 'partitioned' : n.isLeader ? 'leader' : n.isCandidate ? 'candidate' : 'follower';
        const age = n.self ? 0 : Math.max(0, now() - n.lastSeen);
        const commitPct = n.logLen ? clamp((n.commitIndex / n.logLen) * 100, 0, 100) : 0;
        const leader = n.leaderId && n.leaderId !== n.id ? shortId(n.leaderId) : (n.isLeader ? 'self' : '—');
        return `<div class="${cls}">
          <div class="raft-node-top">
            <span class="raft-node-id">${esc(shortId(n.id))}</span>
            <span class="raft-role ${n.isLeader ? 'leader' : n.isCandidate ? 'candidate' : n.dead ? 'dead' : 'follower'}">${esc(state)}</span>
          </div>
          <div class="raft-node-meta">term ${n.term} · log ${n.logLen} · commit ${n.commitIndex}</div>
          <div class="raft-node-bar"><i style="width:${commitPct}%"></i></div>
          <div class="raft-node-foot">
            <span>leader ${esc(leader)}</span>
            <span>${n.self ? 'you' : age > STALE_MS ? 'offline ' + fmtAge(age) : 'alive ' + fmtAge(age)}</span>
          </div>
        </div>`;
      }).join('');
    }

    function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

    function renderTopology() {
      if (!els.topoSvg || !els.peerList) return;
      const nodes = allNodes();
      els.topoSvg.innerHTML = topologySVG(nodes);
      els.peerList.innerHTML = nodes.map((n) => {
        const state = n.dead ? 'offline' : n.partitioned ? 'partitioned' : n.isLeader ? 'leader' : n.isCandidate ? 'candidate' : 'follower';
        return `<div class="raft-peer ${n.dead ? 'is-dead' : ''}">
          <span class="raft-dot ${n.isLeader ? 'leader' : n.isCandidate ? 'candidate' : 'follower'}"></span>
          <span class="raft-peer-id">${esc(shortId(n.id))}${n.self ? ' (you)' : ''}</span>
          <span class="raft-peer-state">${esc(state)}</span>
          <span class="raft-peer-meta">t${n.term} · L${n.logLen}</span>
        </div>`;
      }).join('');
    }

    function topologySVG(nodes) {
      const pos = new Map();
      const w = 620, h = 340;
      const self = nodes.find((n) => n.self) || nodes[0];
      pos.set(self.id, { x: w / 2, y: h / 2 });
      const others = nodes.filter((n) => !n.self);
      const angles = [Math.PI * 0.18, Math.PI * 0.82, Math.PI * 1.18, Math.PI * 0.5, Math.PI * 1.5];
      others.slice(0, 4).forEach((n, i) => {
        const a = angles[i % angles.length] + (i > 1 ? 0.18 : 0);
        pos.set(n.id, { x: w / 2 + Math.cos(a) * 210, y: h / 2 + Math.sin(a) * 115 });
      });
      let edges = '';
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i], b = nodes[j];
          const pa = pos.get(a.id), pb = pos.get(b.id);
          if (!pa || !pb) continue;
          const bad = a.dead || b.dead;
          const part = a.partitioned || b.partitioned;
          const cls = bad ? 'stale' : part ? 'partition' : 'live';
          edges += `<line class="raft-edge ${cls}" x1="${pa.x}" y1="${pa.y}" x2="${pb.x}" y2="${pb.y}" />`;
        }
      }
      let circles = '';
      for (const n of nodes) {
        const p = pos.get(n.id);
        if (!p) continue;
        const r = n.isLeader ? 27 : n.isCandidate ? 23 : 21;
        const fill = n.dead ? '#2a1a1e' : n.partitioned ? '#3a2a16' : n.isLeader ? 'rgba(77,208,225,0.22)' : n.isCandidate ? 'rgba(255,184,107,0.18)' : 'rgba(99,230,162,0.12)';
        const stroke = n.dead ? '#ff6b8a' : n.partitioned ? '#ffb86b' : n.isLeader ? '#4dd0e1' : n.isCandidate ? '#ffb86b' : '#63e6a2';
        circles += `<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${n.isLeader ? 3 : 2}" />
          <text x="${p.x}" y="${p.y + 4}" text-anchor="middle" class="raft-node-label">${esc(shortId(n.id))}</text>
          <text x="${p.x}" y="${p.y + r + 15}" text-anchor="middle" class="raft-node-sub">t${n.term} · ${n.dead ? 'offline' : n.isLeader ? 'leader' : n.isCandidate ? 'candidate' : 'follower'}</text>`;
      }
      return `<defs>
          <marker id="raft-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#4dd0e1" />
          </marker>
        </defs>${edges}${circles}`;
    }

    function renderLogTable() {
      if (!els.logTable) return;
      if (!raftLog.length) {
        els.logTable.innerHTML = '<div class="raft-empty">No log entries yet. The leader appends a no-op when elected, then client writes.</div>';
        return;
      }
      const rows = raftLog.slice(-14).reverse().map((e) => {
        const committed = e.index <= commitIndex;
        const applied = e.index <= lastApplied;
        const replicas = [selfId].concat([...peers.keys()].filter((id) => peerAlive(id) && (peers.get(id).logLen || 0) >= e.index));
        const label = e.command === '__noop' ? '(no-op)' : esc(e.command);
        return `<tr class="${committed ? 'is-committed' : 'is-uncommitted'}">
          <td>${e.index}</td>
          <td>${e.term}</td>
          <td class="raft-cmd">${label}</td>
          <td><span class="raft-state ${committed ? 'ok' : 'warn'}">${committed ? 'committed' : 'uncommitted'}</span></td>
          <td class="raft-reps">${replicas.map((id) => esc(shortId(id))).join(' ')}${applied ? ' ✓' : ''}</td>
        </tr>`;
      }).join('');
      els.logTable.innerHTML = `<table class="raft-table">
        <thead><tr><th>#</th><th>term</th><th>command</th><th>state</th><th>replicas</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    }

    function renderKv() {
      if (!els.kv) return;
      const leader = role === 'leader' ? kv : (leaderId && peers.get(leaderId) ? kv : kv);
      const rows = visibleKv(kv);
      const logLines = kv['__log'] ? String(kv['__log']).trim() : '';
      els.kv.innerHTML = `
        <div class="raft-kv-grid">
          <div class="raft-kv-col">
            <div class="raft-mini-k">${role === 'leader' ? 'leader kv' : 'this node kv'}</div>
            <div class="raft-kv-list">${rows.length ? rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') : '<span class="dim">(empty)</span>'}</div>
          </div>
          <div class="raft-kv-col">
            <div class="raft-mini-k">progress</div>
            <div class="raft-progress-text">applied ${lastApplied}/${raftLog.length} · commit ${commitIndex} · term ${term}</div>
            ${logLines ? `<div class="raft-raw-log">${esc(logLines)}</div>` : ''}
          </div>
        </div>`;
      els.kvCount.textContent = `${rows.length} key${rows.length === 1 ? '' : 's'} · ${lastApplied}/${raftLog.length} applied`;
    }

    function renderClient() {
      if (!els.clientStatus) return;
      els.clientStatus.className = 'raft-client-status ' + (clientStatus.kind || 'idle');
      els.clientStatus.textContent = clientStatus.text;
      const canWrite = role === 'leader' && !dead && !partitioned;
      els.clientSubmit.disabled = !canWrite;
      els.clientRead.disabled = !(role === 'leader' && !dead && !partitioned);
      if (document.activeElement !== els.clientInput) {
        // Keep the user's text unless they are not editing; default remains useful.
        if (!els.clientInput.value || els.clientInput.value === '') els.clientInput.value = 'set alpha=42';
      }
    }

    function renderControls() {
      const hasLeader = role === 'leader' || [...peers.values()].some((p) => p.role === 'leader' && peerAlive(p.id));
      const anyDead = dead || partitioned || [...peers.values()].some((p) => !peerAlive(p.id));
      const canKillLeader = role === 'leader' && !dead && !partitioned;
      const canKillFollower = (role === 'follower' && !dead && !partitioned) ||
        (role === 'leader' && [...peers.values()].some((p) => peerAlive(p.id) && p.role === 'follower'));
      const canPartitionLeader = role === 'leader' && !dead && !partitioned;
      const canPartitionFollower = (role === 'follower' && !dead && !partitioned) ||
        (role === 'leader' && [...peers.values()].some((p) => peerAlive(p.id) && p.role === 'follower'));
      els.killLeader.disabled = !canKillLeader;
      els.killFollower.disabled = !canKillFollower;
      els.partitionLeader.disabled = !canPartitionLeader;
      els.partitionFollower.disabled = !canPartitionFollower;
      els.heal.disabled = !(dead || partitioned || [...peers.values()].some((p) => !peerAlive(p.id)));
      els.addNode.disabled = knownSize >= 3;
      els.addNode.title = knownSize >= 3 ? '3-node demo limit' : 'Open another OS window/tab as a Raft node';
    }

    // ---------------------------------------------------------------- Raft core
    function setTerm(t, reason) {
      if (t <= term) return;
      const wasLeader = role === 'leader';
      term = t;
      votedFor = null;
      if (role !== 'follower') {
        role = 'follower';
        leaderId = null;
        votes.clear();
        electionDeadline = now() + randElection();
        if (wasLeader) {
          for (const [wid, pw] of [...pendingWrites.entries()]) {
            if (pw.status === 'waiting') {
              pw.status = 'unknown';
              if (pw.from) send({ t: 'client-status', from: selfId, to: pw.from, writeId: wid, status: 'unknown', text: 'leader change · outcome unknown' });
            }
          }
          clientStatus = { text: 'leader lost · outcome unknown · resubmit after a new leader', kind: 'bad' };
        }
      }
      log('election', `term ${term}${reason ? ' · ' + reason : ''}`, 'warn');
      scheduleRender();
    }

    function becomeCandidate() {
      if (dead || partitioned) return;
      term += 1;
      votedFor = selfId;
      role = 'candidate';
      leaderId = null;
      votes = new Set([selfId]);
      electionDeadline = now() + randElection();
      const last = raftLog.length ? raftLog[raftLog.length - 1] : null;
      log('election', `term ${term}: candidate ${shortId(selfId)}`, 'warn');
      send({
        t: 'vote-request', term, candidateId: selfId,
        lastLogIndex: raftLog.length, lastLogTerm: last ? last.term : 0,
      });
      // BroadcastChannel does not echo to the sender; count our own vote here.
      if (votes.size >= quorum()) becomeLeader();
      scheduleRender();
    }

    function becomeLeader() {
      if (role !== 'candidate') return;
      role = 'leader';
      leaderId = selfId;
      votes = new Set([selfId]);
      electionDeadline = now() + 600000;
      lastHeartbeatSent = 0;
      lastQuorumAck = now();
      heartbeatAcks = new Set();
      for (const p of peers.values()) {
        if (p.id === selfId) continue;
        nextIndex.set(p.id, raftLog.length + 1);
        matchIndex.set(p.id, 0);
      }
      // A current-term no-op forces followers to truncate any stale tail and
      // lets the leader commit prior entries indirectly, like real Raft.
      raftLog.push({ index: raftLog.length + 1, term, command: '__noop' });
      log('election', `leader elected: ${shortId(selfId)} · term ${term}`, 'ok');
      clientStatus = { text: `leader elected · term ${term} · no-op appended`, kind: 'ok' };
      sendHeartbeats(true);
      advanceCommit();
      scheduleRender();
    }

    function sendHeartbeats(force) {
      if (role !== 'leader') return;
      if (!force && now() - lastHeartbeatSent < HEARTBEAT_MS) return;
      lastHeartbeatSent = now();
      heartbeatAcks = new Set();
      let any = false;
      for (const p of peers.values()) {
        if (p.id === selfId) continue;
        if (!peerAlive(p.id)) continue;
        any = true;
        sendAppend(p.id, true);
      }
      if (!any) lastQuorumAck = now();
      if (heartbeatAcks.size + 1 >= quorum()) lastQuorumAck = now();
    }

    function sendAppend(peerId, heartbeat) {
      if (role !== 'leader') return;
      const p = peers.get(peerId);
      if (!p || !peerAlive(peerId)) return;
      let next = nextIndex.get(peerId) || raftLog.length + 1;
      next = Math.max(1, Math.min(next, raftLog.length + 1));
      const prev = next - 1;
      const prevEntry = prev > 0 ? raftLog[prev - 1] : null;
      const entries = raftLog.slice(prev);
      send({
        t: 'append-entries', term, leaderId: selfId,
        prevLogIndex: prev, prevLogTerm: prevEntry ? prevEntry.term : 0,
        entries, leaderCommit: commitIndex,
        leaderLogLen: raftLog.length, heartbeat: !!heartbeat,
      });
    }

    function handleAppend(msg) {
      if (msg.term < term) {
        send({ t: 'append-response', from: selfId, to: msg.leaderId, term, success: false, matchIndex: raftLog.length, heartbeat: !!msg.heartbeat });
        return;
      }
      if (msg.term > term) setTerm(msg.term, 'append from higher term');
      if (role === 'leader' && msg.leaderId && msg.leaderId !== selfId) {
        // Same-term leader conflict should not happen in a correct vote;
        // ignore it rather than corrupt this node's raftLog.
        send({ t: 'append-response', from: selfId, to: msg.leaderId, term, success: false, matchIndex: raftLog.length, heartbeat: !!msg.heartbeat });
        return;
      }
      if (role !== 'follower') {
        role = 'follower';
        leaderId = msg.leaderId;
        votes.clear();
      }
      leaderId = msg.leaderId;
      electionDeadline = now() + randElection();
      const lp = ensurePeer(msg.leaderId);
      if (lp) {
        lp.lastSeen = now();
        lp.role = 'leader';
        lp.term = msg.term;
        lp.leaderId = msg.leaderId;
        lp.logLen = typeof msg.leaderLogLen === 'number' ? msg.leaderLogLen : raftLog.length;
        lp.commitIndex = typeof msg.leaderCommit === 'number' ? msg.leaderCommit : commitIndex;
      }

      const prevLogIndex = Number(msg.prevLogIndex) || 0;
      if (prevLogIndex > raftLog.length) {
        send({ t: 'append-response', from: selfId, to: msg.leaderId, term, success: false, matchIndex: raftLog.length, heartbeat: !!msg.heartbeat });
        return;
      }
      if (prevLogIndex > 0) {
        const prev = raftLog[prevLogIndex - 1];
        if (!prev || prev.term !== msg.prevLogTerm) {
          send({ t: 'append-response', from: selfId, to: msg.leaderId, term, success: false, matchIndex: raftLog.length, heartbeat: !!msg.heartbeat });
          return;
        }
      }
      let pos = prevLogIndex; // array position of the next entry
      for (const e of msg.entries || []) {
        const arrPos = e.index - 1;
        if (arrPos < raftLog.length) {
          if (raftLog[arrPos].term !== e.term) {
            raftLog.length = arrPos;
            raftLog.push(e);
          }
        } else {
          raftLog.push(e);
        }
        pos = arrPos + 1;
      }
      const last = raftLog.length;
      if (msg.leaderCommit > commitIndex) {
        commitIndex = Math.min(msg.leaderCommit, last);
        applyCommitted();
      }
      send({
        t: 'append-response', from: selfId, to: msg.leaderId, term,
        success: true, matchIndex: last, commitIndex, logLen: last,
        heartbeat: !!msg.heartbeat,
      });
      if (msg.entries && msg.entries.length) {
        log('replication', `${shortId(selfId)} appended ${msg.entries.length} · commit ${commitIndex}`, 'ok');
      }
      scheduleRender();
    }

    function handleAppendResponse(msg) {
      if (msg.term > term) { setTerm(msg.term, 'append response higher term'); return; }
      if (role !== 'leader' || msg.to !== selfId) return;
      const p = ensurePeer(msg.from);
      if (!p) return;
      p.lastSeen = now();
      if (msg.success) {
        matchIndex.set(msg.from, msg.matchIndex);
        nextIndex.set(msg.from, Math.max(nextIndex.get(msg.from) || 1, msg.matchIndex + 1));
        p.logLen = msg.logLen || msg.matchIndex;
        p.commitIndex = typeof msg.commitIndex === 'number' ? msg.commitIndex : p.commitIndex;
        p.role = 'follower';
        if (msg.heartbeat) {
          heartbeatAcks.add(msg.from);
          if (heartbeatAcks.size + 1 >= quorum()) lastQuorumAck = now();
        }
      } else {
        const cur = nextIndex.get(msg.from) || raftLog.length + 1;
        nextIndex.set(msg.from, Math.max(1, cur - 1));
        sendAppend(msg.from, false);
      }
      advanceCommit();
      scheduleRender();
    }

    function advanceCommit() {
      if (role !== 'leader') return;
      const majority = quorum();
      for (let n = raftLog.length; n > commitIndex; n--) {
        const e = raftLog[n - 1];
        if (!e || e.term !== term) continue; // commit current-term entries; old ones follow indirectly
        let reps = 1; // self
        for (const p of peers.values()) {
          if (p.id === selfId) continue;
          if (!peerAlive(p.id)) continue;
          if ((matchIndex.get(p.id) || 0) >= n) reps++;
        }
        if (reps >= majority) {
          commitIndex = n;
          applyCommitted();
          return;
        }
      }
    }

    function applyCommitted() {
      let changed = false;
      let resolvedWrite = null;
      while (lastApplied < commitIndex) {
        const e = raftLog[lastApplied];
        if (!e) break;
        applyCommand(kv, e.command);
        lastApplied++;
        changed = true;
        log('apply', `idx ${e.index} · term ${e.term} · ${e.command === '__noop' ? '(no-op)' : e.command}`, 'ok');
        for (const [wid, pw] of [...pendingWrites.entries()]) {
          if (pw.status === 'waiting' && pw.index <= commitIndex) {
            pw.status = 'committed';
            resolvedWrite = pw;
            if (pw.from) {
              send({
                t: 'client-status', from: selfId, to: pw.from, writeId: wid,
                status: 'committed', index: e.index, term, kv: { ...kv },
              });
            }
          }
        }
      }
      if (changed) {
        if (resolvedWrite) {
          clientStatus = { text: `committed & applied · index ${resolvedWrite.index} · term ${term}`, kind: 'ok', writeId: resolvedWrite.id };
        } else if (clientStatus.kind !== 'ok' || !clientStatus.writeId) {
          clientStatus = { text: `committed through ${commitIndex} · applied ${lastApplied}/${raftLog.length}`, kind: 'ok' };
        }
        scheduleRender();
      }
    }

    function handleVoteRequest(msg) {
      if (msg.term < term) return;
      if (msg.term > term) setTerm(msg.term, 'vote request higher term');
      if (dead || partitioned) return;
      if (role === 'leader') return; // already leader in this term
      if (role === 'candidate' && votedFor !== selfId && votedFor !== msg.from) return;
      const last = raftLog.length ? raftLog[raftLog.length - 1] : null;
      const cp = ensurePeer(msg.candidateId);
      if (cp) {
        cp.lastSeen = now();
        cp.role = 'candidate';
        cp.term = msg.term;
        cp.logLen = msg.lastLogIndex;
        cp.commitIndex = msg.commitIndex || 0;
        cp.leaderId = null;
      }
      const upToDate = !last || (msg.lastLogTerm > last.term) ||
        (msg.lastLogTerm === last.term && msg.lastLogIndex >= raftLog.length);
      let granted = false;
      if ((votedFor === null || votedFor === msg.from) && upToDate) {
        votedFor = msg.from;
        granted = true;
        electionDeadline = now() + randElection();
        log('vote', `grant vote to ${shortId(msg.from)} · term ${msg.term}`, 'ok');
      }
      send({
        t: 'vote-response', from: selfId, to: msg.candidateId, term,
        granted,
        lastLogIndex: raftLog.length,
        lastLogTerm: last ? last.term : 0,
        commitIndex, role: 'follower',
      });
      scheduleRender();
    }

    function handleVoteResponse(msg) {
      if (msg.term > term) { setTerm(msg.term, 'vote response higher term'); return; }
      if (role !== 'candidate' || msg.term !== term) return;
      if (msg.granted) votes.add(msg.from);
      const vp = ensurePeer(msg.from);
      if (vp) {
        vp.lastSeen = now();
        vp.role = 'follower';
        vp.term = msg.term;
        vp.logLen = msg.lastLogIndex || 0;
        vp.commitIndex = msg.commitIndex || 0;
        vp.leaderId = null;
      }
      if (votes.size >= quorum()) becomeLeader();
      scheduleRender();
    }

    function handleMessage(msg) {
      if (disposed || !msg || !msg.from || msg.from === selfId) return;
      if (msg.to && msg.to !== selfId) return;
      // A partitioned/dead node still has to receive control messages so it
      // can be healed; normal replication/votes must not cross the fault.
      const control = (msg.t === 'fault' && msg.mode === 'heal') || msg.t === 'reset';
      if (dead || partitioned) {
        if (!control) return;
      }
      if (typeof msg.term === 'number') {
        const p = ensurePeer(msg.from);
        if (p) { p.lastSeen = now(); p.term = msg.term; }
        if (msg.term > term) setTerm(msg.term, 'message from higher term');
      }
      switch (msg.t) {
        case 'hello': {
          const p = ensurePeer(msg.from);
          if (p) {
            p.lastSeen = now();
            p.role = msg.role || p.role;
            p.leaderId = msg.leaderId || null;
            p.logLen = typeof msg.logLen === 'number' ? msg.logLen : p.logLen;
            p.commitIndex = typeof msg.commitIndex === 'number' ? msg.commitIndex : p.commitIndex;
          }
          send({ t: 'peer-list', from: selfId, term, peers: [...peers.keys()] });
          scheduleRender();
          break;
        }
        case 'peer-list': {
          for (const id of msg.peers || []) ensurePeer(id);
          scheduleRender();
          break;
        }
        case 'leave': {
          const p = ensurePeer(msg.from);
          if (p) { p.dead = true; p.lastSeen = now(); }
          if (leaderId === msg.from) leaderId = null;
          log('peer', `${shortId(msg.from)} left · marked offline`, 'warn');
          scheduleRender();
          break;
        }
        case 'vote-request': handleVoteRequest(msg); break;
        case 'vote-response': handleVoteResponse(msg); break;
        case 'append-entries': handleAppend(msg); break;
        case 'append-response': handleAppendResponse(msg); break;
        case 'client-request': handleClientRequest(msg); break;
        case 'client-status': handleClientStatus(msg); break;
        case 'fault': handleFault(msg); break;
        case 'reset': resetCluster(); break;
        default: break;
      }
    }

    function handleClientRequest(msg) {
      if (msg.to !== selfId) return;
      if (role !== 'leader') {
        send({ t: 'client-response', from: selfId, to: msg.from, writeId: msg.writeId, ok: false, text: 'not the leader · resubmit to the leader', term });
        return;
      }
      const r = clientWrite(msg.command, msg.from);
      send({
        t: 'client-response', from: selfId, to: msg.from, writeId: msg.writeId,
        ok: r.ok, text: r.text, term, index: r.index || null,
      });
      scheduleRender();
    }

    function handleClientStatus(msg) {
      if (msg.to !== selfId) return;
      const pw = pendingWrites.get(msg.writeId);
      if (pw) pw.status = msg.status;
      if (msg.status === 'committed') {
        clientStatus = { text: `committed & applied · index ${msg.index} · term ${msg.term}`, kind: 'ok', writeId: msg.writeId };
      } else if (msg.status === 'unknown') {
        clientStatus = { text: msg.text || 'leader change · outcome unknown', kind: 'bad', writeId: msg.writeId };
      } else {
        clientStatus = { text: msg.text || 'write accepted · awaiting quorum', kind: 'warn', writeId: msg.writeId };
      }
      scheduleRender();
    }

    function markPeerFault(id, deadFlag, partitionedFlag) {
      const p = ensurePeer(id);
      if (p) { p.dead = !!deadFlag; p.partitioned = !!partitionedFlag; }
    }

    function handleFault(msg) {
      if (msg.mode === 'heal') {
        dead = false;
        partitioned = false;
        for (const p of peers.values()) { p.dead = false; p.partitioned = false; }
        log('system', 'fault injection healed · node revived', 'ok');
      } else if (msg.mode === 'kill') {
        if (msg.targetId && msg.targetId === selfId) {
          dead = true;
          log('fault', 'kill received · this node is dead', 'warn');
        } else if (msg.targetId) {
          markPeerFault(msg.targetId, true, false);
          log('fault', `kill received for ${shortId(msg.targetId)}`, 'warn');
        } else if (msg.target === 'leader' && role === 'leader') {
          dead = true;
          log('fault', 'leader killed · this node is dead', 'warn');
        }
      } else if (msg.mode === 'partition') {
        if (msg.targetId && msg.targetId === selfId) {
          partitioned = true;
          log('fault', 'partition received · this node is isolated', 'warn');
        } else if (msg.targetId) {
          markPeerFault(msg.targetId, false, true);
          log('fault', `partition received for ${shortId(msg.targetId)}`, 'warn');
        } else if (msg.target === 'leader' && role === 'leader') {
          partitioned = true;
          log('fault', 'this leader is partitioned · cannot reach a majority', 'warn');
        } else if (msg.target === 'follower' && msg.followerId && msg.followerId === selfId) {
          partitioned = true;
          log('fault', 'this follower is partitioned', 'warn');
        }
      }
      scheduleRender();
    }

    function kill(target) {
      if (dead) return;
      if (target === 'leader') {
        if (role !== 'leader') { log('system', 'only the leader can be killed from this tab', 'warn'); return; }
        send({ t: 'fault', from: selfId, target: 'leader', targetId: selfId, mode: 'kill' });
        dead = true;
        log('fault', 'leader killed · stopping all sends', 'warn');
        clientStatus = { text: 'leader killed · this tab is dead', kind: 'bad' };
      } else if (target === 'follower') {
        let victim = null;
        if (role === 'follower' && !dead && !partitioned) victim = selfId;
        else {
          for (const p of peers.values()) {
            if (peerAlive(p.id) && p.role === 'follower') { victim = p.id; break; }
          }
        }
        if (!victim) { log('system', 'no follower to kill', 'warn'); return; }
        send({ t: 'fault', from: selfId, target: 'follower', followerId: victim, targetId: victim, mode: 'kill' });
        if (victim === selfId) {
          dead = true;
          log('fault', 'follower killed · this tab is dead', 'warn');
        } else {
          const p = ensurePeer(victim);
          if (p) p.dead = true;
          log('fault', `follower ${shortId(victim)} killed`, 'warn');
        }
      }
      scheduleRender();
    }

    function partition(target) {
      if (dead) return;
      if (target === 'leader') {
        if (role !== 'leader') { log('system', 'only the leader can be partitioned from this tab', 'warn'); return; }
        send({ t: 'fault', from: selfId, target: 'leader', targetId: selfId, mode: 'partition' });
        partitioned = true;
        log('fault', 'leader partitioned · losing quorum', 'warn');
        clientStatus = { text: 'leader partitioned · no quorum writes', kind: 'warn' };
      } else if (target === 'follower') {
        let victim = null;
        if (role === 'follower' && !dead && !partitioned) victim = selfId;
        else {
          for (const p of peers.values()) {
            if (peerAlive(p.id) && p.role === 'follower') { victim = p.id; break; }
          }
        }
        if (!victim) { log('system', 'no follower to partition', 'warn'); return; }
        send({ t: 'fault', from: selfId, target: 'follower', followerId: victim, targetId: victim, mode: 'partition' });
        if (victim === selfId) {
          partitioned = true;
          log('fault', 'follower partitioned · this tab is isolated', 'warn');
        } else {
          const p = ensurePeer(victim);
          if (p) p.partitioned = true;
          log('fault', `follower ${shortId(victim)} partitioned`, 'warn');
        }
      }
      scheduleRender();
    }

    function heal() {
      if (!dead && !partitioned && ![...peers.values()].some((p) => !peerAlive(p.id))) {
        log('system', 'cluster already healthy', 'ok');
        return;
      }
      dead = false;
      partitioned = false;
      for (const p of peers.values()) { p.dead = false; p.partitioned = false; }
      send({ t: 'fault', from: selfId, target: 'none', mode: 'heal' });
      log('system', 'heal requested · reviving local and peer fault flags', 'ok');
      clientStatus = { text: 'healing · waiting for heartbeats/election', kind: 'warn' };
      scheduleRender();
    }

    function resetCluster() {
      term = 0; votedFor = null; role = 'follower'; leaderId = null;
      raftLog = []; commitIndex = 0; lastApplied = 0; kv = {};
      dead = false; partitioned = false;
      nextIndex.clear(); matchIndex.clear(); pendingWrites.clear();
      peers.clear(); knownSize = 1;
      heartbeatAcks.clear(); lastHeartbeatSent = 0; lastQuorumAck = now();
      electionDeadline = now() + randElection();
      clientStatus = { text: 'cluster reset · re-electing…', kind: 'warn' };
      log('system', 'cluster reset · logs/state cleared', 'warn');
      send({ t: 'reset', from: selfId, term: 0 });
      scheduleRender();
    }

    function submitClient() {
      if (!els.clientInput) return;
      const command = els.clientInput.value.trim();
      if (!command) return;
      if (role !== 'leader' || dead || partitioned) {
        const leader = leaderId && peerAlive(leaderId) ? leaderId : [...peers.values()].find((p) => p.role === 'leader' && peerAlive(p.id));
        clientStatus = {
          text: leader ? `not leader · send to ${shortId(leader)}` : 'no leader · wait for an election',
          kind: 'warn',
        };
        scheduleRender();
        return;
      }
      const r = clientWrite(command, null);
      if (!r.ok) clientStatus = { text: r.text, kind: 'bad' };
      scheduleRender();
    }

    function clientWrite(command, from) {
      if (role !== 'leader' || dead || partitioned) return { ok: false, text: 'not the leader' };
      const cmd = String(command || '').trim();
      if (!cmd) return { ok: false, text: 'empty command' };
      const p = parseCommand(cmd);
      if (p.kind === 'raw') {
        // Accept arbitrary entries too; the state machine records them under __log.
      }
      const entry = { index: raftLog.length + 1, term, command: cmd };
      raftLog.push(entry);
      const id = 'w' + (++writeSeq);
      pendingWrites.set(id, { command: cmd, index: entry.index, status: 'waiting', from: from || null });
      for (const p of peers.values()) if (peerAlive(p.id)) sendAppend(p.id, false);
      advanceCommit();
      clientStatus = { text: `accepted · index ${entry.index} · term ${term} · awaiting quorum`, kind: 'warn', writeId: id };
      log('client', `write ${cmd} · index ${entry.index} · term ${term}`, 'ok');
      scheduleRender();
      return { ok: true, id, index: entry.index, term };
    }

    function readClient() {
      if (role !== 'leader' || dead || partitioned) {
        const leader = leaderId && peerAlive(leaderId) ? leaderId : [...peers.values()].find((p) => p.role === 'leader' && peerAlive(p.id));
        clientStatus = {
          text: leader ? `not leader · read from ${shortId(leader)}` : 'no leader · no read',
          kind: 'warn',
        };
        scheduleRender();
        return { ok: false, text: clientStatus.text };
      }
      if (now() - lastQuorumAck > READ_LEASE_MS) {
        clientStatus = { text: 'stale leader · no quorum lease · read refused', kind: 'warn' };
        scheduleRender();
        return { ok: false, text: clientStatus.text };
      }
      const snap = { ...kv };
      clientStatus = { text: `read OK · term ${term} · ${kvText(snap)}`, kind: 'ok' };
      log('read', `linearizable read · term ${term} · ${kvText(snap)}`, 'ok');
      scheduleRender();
      return { ok: true, kv: snap };
    }

    // ---------------------------------------------------------------- timers / wire
    function tick() {
      if (disposed) return;
      if (dead || partitioned) return;
      const t = now();
      if (role === 'leader') {
        if (t - lastHeartbeatSent >= HEARTBEAT_MS) sendHeartbeats(false);
        if (peers.size === 0) lastQuorumAck = t;
      } else {
        if (t >= electionDeadline) becomeCandidate();
        // Followers also announce themselves; otherwise a follower cannot tell
        // that another follower is alive, and the topology shows stale peers.
        if (t - lastHelloSent > 2000) {
          lastHelloSent = t;
          send({ t: 'hello', from: selfId, term, role, leaderId, logLen: raftLog.length, commitIndex });
        }
      }
      if (t - lastRender > 250) { lastRender = t; renderAll(); }
    }

    function startTimers() {
      if (tickTimer) clearInterval(tickTimer);
      if (uiTimer) clearInterval(uiTimer);
      tickTimer = setInterval(tick, TICK_MS);
      uiTimer = setInterval(() => { if (!document.hidden) renderAll(); }, 1000);
      tick();
    }

    function handlePageHide() {
      if (leaving || disposed) return;
      leaving = true;
      send({ t: 'leave', from: selfId, term, role, logLen: raftLog.length, commitIndex });
    }

    function destroy() {
      if (disposed) return;
      disposed = true;
      if (tickTimer) clearInterval(tickTimer);
      if (uiTimer) clearInterval(uiTimer);
      if (renderTimer) clearTimeout(renderTimer);
      if (pageHideHandler) window.removeEventListener('pagehide', pageHideHandler);
      if (channel) {
        try { send({ t: 'leave', from: selfId, term, role, logLen: raftLog.length, commitIndex }); } catch (e) { /* ignore */ }
        try { channel.close(); } catch (e) { /* ignore */ }
      }
      channel = null;
      rootEl = null;
      els = {};
      logScroll = null;
    }

    function openNodeWindow() {
      if (location.protocol === 'file:') {
        log('system', 'Serve the OS over http:// … BroadcastChannel needs an origin', 'err');
        return;
      }
      const id = 'n' + randomId();
      let url;
      try {
        const u = new URL(location.href);
        u.searchParams.set('raft', id);
        url = u.toString();
      } catch (e) {
        url = location.origin + location.pathname + '?raft=' + encodeURIComponent(id);
      }
      let win = null;
      try { win = window.open(url, '_blank', 'width=1120,height=800'); } catch (e) { win = null; }
      if (!win) {
        log('system', `open this URL in a second OS window: ${url}`, 'warn');
      } else {
        log('system', `opened node window ${shortId(id)}`);
      }
    }

    // ---------------------------------------------------------------- mount
    function mount(body, win) {
      if (!body) return;
      buildUI();
      body.appendChild(rootEl);
      pageHideHandler = handlePageHide;
      window.addEventListener('pagehide', pageHideHandler);
      if ('BroadcastChannel' in window) {
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (event) => handleMessage(event.data);
        log('system', `channel ${CHANNEL_NAME} open · node ${shortId(selfId)}`, '');
      } else {
        log('system', 'BroadcastChannel unavailable · solo mode', 'err');
      }
      electionDeadline = now() + randElection();
      startTimers();
      setTimeout(() => { if (!disposed) send({ t: 'hello', from: selfId, term, role, leaderId, logLen: raftLog.length, commitIndex }); }, 80);
      window.__qminskyRaft = {
        status: () => ({
          selfId, term, role, leaderId, logLength: raftLog.length, commitIndex, lastApplied,
          kv: { ...kv }, dead, partitioned, knownSize, quorum: quorum(),
          aliveCount: aliveCount(), clients: [...pendingWrites.entries()].map(([id, p]) => ({ id, ...p })),
          clientStatus, peers: peerList(), log: raftLog.map((e) => ({ ...e })),
        }),
        submit: (cmd) => clientWrite(cmd, null),
        read: () => readClient(),
        killLeader: () => kill('leader'),
        killFollower: () => kill('follower'),
        partitionLeader: () => partition('leader'),
        partitionFollower: () => partition('follower'),
        heal,
        reset: resetCluster,
        openNodeWindow,
      };
      renderAll();
      log('system', `node ${shortId(selfId)} ready · waiting for peers/elections`, '');
    }

    return {
      label: 'Raft',
      icon: '⚖',
      defaultWidth: 1120,
      defaultHeight: 800,
      baseMem: 8192,
      mount,
      destroy,
    };
  }

  // ---------------------------------------------------------------- registration
  if (typeof appRegistry !== 'undefined' && appRegistry) {
    appRegistry.set('raft', {
      name: 'raft',
      label: 'Raft',
      icon: '⚖',
      kind: 'app',
      priority: 1,
      baseMem: 8192,
      desc: 'multi-tab Raft consensus lab · leader election + log replication · simulated nodes',
      create: (opts) => makeRaft(opts),
    });

    if (typeof DESKTOP_APPS !== 'undefined' && DESKTOP_APPS) {
      if (!DESKTOP_APPS.some((a) => a.name === 'raft')) {
        DESKTOP_APPS.push({ name: 'raft', label: 'Raft', icon: '⚖' });
      }
      if (typeof buildDesktopIcons === 'function') buildDesktopIcons();
    }
    if (typeof buildStartMenu === 'function') buildStartMenu();

    if (typeof OS !== 'undefined' && OS.commands) {
      Object.assign(OS.commands, {
        raft: (tokens) => {
          if (tokens && tokens[1] === 'status') {
            const st = window.__qminskyRaft && window.__qminskyRaft.status();
            if (!st) return ['raft: no app in this window'];
            return [`raft: ${st.role} · term ${st.term} · ${st.logLength} log / commit ${st.commitIndex} · ${st.knownSize} node${st.knownSize === 1 ? '' : 's'}`];
          }
          launch('raft');
          return [];
        },
      });
    }

    if (typeof HELP !== 'undefined' && HELP) {
      HELP.raft = 'open the Raft consensus lab: raft [status] · BroadcastChannel, simulated nodes, kill/partition/heal';
    }
  }

  // Auto-launch in a node window opened by the app (?raft=<id>).
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(location.search);
    if (params.has('raft')) {
      const tryLaunch = () => {
        if (typeof launch === 'function' && appRegistry && appRegistry.get('raft')) launch('raft');
      };
      if (document.readyState === 'complete') setTimeout(tryLaunch, 60);
      else window.addEventListener('load', () => setTimeout(tryLaunch, 60), { once: true });
    }
  }
})();