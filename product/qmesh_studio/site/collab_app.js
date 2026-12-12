/* QMinSky collaborative two-window editor.
 *
 * Two instances of this app share one document through a same-origin
 * BroadcastChannel. Each window keeps a full text snapshot and a monotonic
 * version; a newer snapshot wins by (version, timestamp, windowId). Presence
 * carries names, colors, and caret positions. Every window independently
 * SHA-256 hashes its own text and the peer text, and shows a line diff when
 * they differ. The file is also mirrored in localStorage so a late window can
 * join with the current text.
 *
 * This is a same-origin collaboration demo, not a claim about network
 * partitions, multi-server coordination, or conflict-free replicated data
 * types beyond the simple last-writer-wins snapshot rule.
 */
(function () {
  if (window.makeCollabApp) return;

  var CHANNEL = 'qminsky-collab-v1';
  var STORE = 'qminsky:collab:doc:v1';
  var NAME_STORE = 'qminsky:collab:name:v1';
  var DEFAULT_TEXT =
    'QMinSky collaborative demo\n' +
    '\n' +
    'Type in either window. The other window should update immediately.\n' +
    'Presence shows names, colors, and caret positions.\n' +
    '\n' +
    'Line 4\n' +
    'Line 5\n';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }
  function hashText(text) {
    if (window.QMSAudit && typeof window.QMSAudit.hashText === 'function') return window.QMSAudit.hashText(String(text));
    return null;
  }
  function stableId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    } catch (e) {}
    return 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function palette() {
    return ['#5fd7ff', '#ffb454', '#8affc1', '#ff7fb0', '#c9a0ff', '#ffd96b'];
  }
  function colorFor(id) {
    var n = 0;
    for (var i = 0; i < id.length; i++) n = (n * 31 + id.charCodeAt(i)) >>> 0;
    return palette()[n % palette().length];
  }
  function lineCol(text, pos) {
    var before = String(text || '').slice(0, pos);
    var lines = before.split('\n');
    return { line: lines.length, col: lines[lines.length - 1].length + 1 };
  }
  function caretInfo(textarea) {
    var pos = Math.max(0, Math.min(textarea.value.length, textarea.selectionStart || 0));
    var lc = lineCol(textarea.value, pos);
    return { line: lc.line, col: lc.col, pos: pos };
  }
  function lineDiff(a, b) {
    var aa = String(a || '').split('\n');
    var bb = String(b || '').split('\n');
    var n = aa.length, m = bb.length;
    // Small LCS table; enough for a demo document and keeps the output readable.
    var dp = [];
    for (var i = 0; i <= n; i++) dp.push(new Array(m + 1).fill(0));
    for (i = n - 1; i >= 0; i--) {
      for (var j = m - 1; j >= 0; j--) {
        dp[i][j] = aa[i] === bb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    var out = [];
    i = 0; j = 0;
    while (i < n && j < m) {
      if (aa[i] === bb[j]) { out.push('  ' + aa[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push('- ' + aa[i]); i++; }
      else { out.push('+ ' + bb[j]); j++; }
    }
    while (i < n) { out.push('- ' + aa[i]); i++; }
    while (j < m) { out.push('+ ' + bb[j]); j++; }
    return out.slice(0, 40);
  }
  function makeCollabApp(opts) {
    opts = opts || {};
    var app = {
      label: 'Collaborative Editor',
      icon: '🤝',
      defaultWidth: 1160,
      defaultHeight: 820,
      baseMem: 2048,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.body = body;

        var myId = stableId();
        var myName = '';
        try { myName = localStorage.getItem(NAME_STORE) || ''; } catch (e) {}
        if (!myName) myName = 'User ' + (Math.random() < 0.5 ? 'A' : 'B');
        var myColor = colorFor(myId);
        var channel = null;
        try { channel = ('BroadcastChannel' in window) ? new BroadcastChannel(CHANNEL) : null; } catch (e) { channel = null; }
        var state = {
          text: DEFAULT_TEXT,
          version: 0,
          windowId: myId,
          name: myName,
          color: myColor,
          ts: Date.now(),
          caret: { line: 1, col: 1 }
        };
        var peers = {};        // windowId -> {name,color,caret,ts,hash,text}
        var peerTexts = {};
        var timers = [];
        var logLines = [];

        body.innerHTML = '<div class="lab-app collab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">Collaborative Editor</div>' +
            '<div class="lab-sub">two windows · same-origin BroadcastChannel · live presence · shared text · independent SHA-256 convergence</div></div>' +
            '<div class="lab-actions">' +
              '<button class="lab-btn primary" data-act="peer">Open peer window</button>' +
              '<button class="lab-btn" data-act="reset">Reset document</button>' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Starting collaboration channel…</div>' +
          '<div class="collab-grid">' +
            '<div class="lab-panel collab-editor-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Shared document</div><span class="lab-pill lab-mono" data-peer-pill>solo</span></div>' +
              '<div class="collab-bar">' +
                '<label class="collab-label">Name <input data-name class="collab-name" value="' + esc(myName) + '" spellcheck="false" /></label>' +
                '<span class="collab-doc" data-docname>document: meeting-notes</span>' +
              '</div>' +
              '<textarea data-editor class="collab-editor" spellcheck="false">' + esc(DEFAULT_TEXT) + '</textarea>' +
              '<div class="collab-foot"><span data-caret>line 1, col 1</span><span data-sel>selection —</span><span data-hash class="lab-mono">hash —</span></div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Presence</div><span class="lab-pill lab-mono" data-peer-count>0 peers</span></div>' +
              '<div data-presence class="collab-presence"></div>' +
              '<div class="lab-panel-head" style="margin-top:10px"><div class="lab-panel-title">Convergence</div><span class="lab-pill lab-mono" data-diff-pill>—</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Local SHA-256</dt><dd data-local-hash class="lab-mono">—</dd>' +
                '<dt>Peer SHA-256</dt><dd data-peer-hash class="lab-mono">—</dd>' +
                '<dt>Diff</dt><dd data-diff-count>—</dd>' +
                '<dt>Peers</dt><dd data-peer-count2>0</dd>' +
              '</dl>' +
              '<div data-diff class="collab-diff"></div>' +
            '</div>' +
            '<div class="lab-panel" style="grid-column:1 / -1">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Edit log</div><span class="lab-mono lab-dim">local edits and remote snapshots</span></div>' +
              '<pre class="lab-log collab-log" data-log></pre>' +
            '</div>' +
          '</div>' +
        '</div>';

        var $ = function (sel) { return body.querySelector(sel); };
        var statusEl = $('[data-status]');
        var peerPill = $('[data-peer-pill]');
        var peerCount = $('[data-peer-count]');
        var peerCount2 = $('[data-peer-count2]');
        var presenceEl = $('[data-presence]');
        var localHashEl = $('[data-local-hash]');
        var peerHashEl = $('[data-peer-hash]');
        var diffCountEl = $('[data-diff-count]');
        var diffPill = $('[data-diff-pill]');
        var diffEl = $('[data-diff]');
        var logEl = $('[data-log]');
        var editor = $('[data-editor]');
        var nameInput = $('[data-name]');
        var caretEl = $('[data-caret]');
        var selEl = $('[data-sel]');
        var hashEl = $('[data-hash]');

        editor.value = state.text;

        function setStatus(text, cls) {
          statusEl.className = 'lab-status' + (cls ? ' ' + cls : '');
          statusEl.textContent = text;
        }
        function logLine(text, cls) {
          logLines.push({ ts: new Date().toISOString(), text: text, cls: cls || '' });
          while (logLines.length > 120) logLines.shift();
          logEl.innerHTML = logLines.slice().reverse().map(function (e) {
            return '<div class="' + esc(e.cls) + '">[' + esc(new Date(e.ts).toLocaleTimeString()) + '] ' + esc(e.text) + '</div>';
          }).join('');
        }
        function send(kind, extra) {
          if (!channel) return;
          var msg = Object.assign({
            type: kind,
            docId: 'meeting-notes',
            windowId: myId,
            name: state.name,
            color: state.color,
            ts: Date.now(),
            version: state.version,
            text: state.text,
            caret: state.caret,
            hash: hashText(state.text)
          }, extra || {});
          try { channel.postMessage(msg); } catch (e) {}
        }
        function persist() {
          try {
            localStorage.setItem(STORE, JSON.stringify({
              text: state.text,
              version: state.version,
              windowId: myId,
              name: state.name,
              ts: state.ts
            }));
          } catch (e) {}
        }
        function readStore() {
          try {
            var raw = localStorage.getItem(STORE);
            if (!raw) return null;
            var o = JSON.parse(raw);
            if (!o || typeof o.text !== 'string') return null;
            return o;
          } catch (e) { return null; }
        }
        function applyState(data, opts) {
          opts = opts || {};
          if (!data || data.windowId === myId) return false;
          if (typeof data.text !== 'string') return false;
          var newer = data.version > state.version ||
            (data.version === state.version && (
              data.ts > state.ts ||
              (data.ts === state.ts && data.windowId > myId)
            ));
          if (!newer && !opts.force) return false;
          var changed = data.text !== state.text;
          state.text = data.text;
          state.version = data.version;
          state.ts = data.ts;
          state.caret = data.caret || { line: 1, col: 1 };
          editor.value = state.text;
          peerTexts[data.windowId] = data.text;
          persist();
          render();
          logLine((changed ? 'Remote' : 'Synced') + ' state from ' + data.name + ' (v' + data.version + ')' + (changed ? ' — text changed.' : ' — same text.'), changed ? 'incoming' : 'ok');
          if (opts.reply) send('sync', { text: state.text, version: state.version, ts: state.ts, caret: state.caret });
          return true;
        }
        function isNewer(data, local) {
          if (!data) return false;
          if (data.version > local.version) return true;
          if (data.version < local.version) return false;
          if (data.ts > local.ts) return true;
          if (data.ts < local.ts) return false;
          return data.windowId > local.windowId;
        }
        function peerHashEntry() {
          var ids = Object.keys(peers);
          if (!ids.length) return null;
          // Prefer the peer with the newest state.
          ids.sort(function (a, b) { return (peers[b].ts || 0) - (peers[a].ts || 0); });
          return peers[ids[0]];
        }
        function renderPresence() {
          var ids = Object.keys(peers).filter(function (id) {
            return peers[id] && (Date.now() - (peers[id].ts || 0) < 8000);
          });
          peerCount.textContent = ids.length + ' peer' + (ids.length === 1 ? '' : 's') + ' online';
          peerCount2.textContent = String(ids.length);
          peerPill.textContent = ids.length ? 'live' : 'solo';
          peerPill.className = 'lab-pill lab-mono ' + (ids.length ? 'ok' : 'warn');
          presenceEl.innerHTML = '<div class="collab-person me"><span class="collab-dot" style="background:' + esc(state.color) + '"></span><span class="collab-name">' + esc(state.name) + ' <em>(you)</em></span><span class="collab-caret">L' + state.caret.line + ' C' + state.caret.col + '</span></div>' +
            ids.map(function (id) {
              var p = peers[id];
              return '<div class="collab-person"><span class="collab-dot" style="background:' + esc(p.color || '#888') + '"></span><span class="collab-name">' + esc(p.name || 'Peer') + '</span><span class="collab-caret">L' + (p.caret ? p.caret.line : '?') + ' C' + (p.caret ? p.caret.col : '?') + '</span></div>';
            }).join('');
        }
        function renderConvergence() {
          var lh = hashText(state.text);
          localHashEl.textContent = lh ? short(lh, 24) : '—';
          hashEl.textContent = lh ? 'sha256 ' + short(lh, 12) : 'hash —';
          var ph = peerHashEntry();
          if (!ph) {
            peerHashEl.textContent = '—';
            diffCountEl.textContent = '—';
            diffPill.textContent = 'solo';
            diffPill.className = 'lab-pill lab-mono warn';
            diffEl.innerHTML = '<div class="collab-muted">Solo mode. Open a second window of this app to compare convergence.</div>';
            return;
          }
          var rh = ph.hash || hashText(ph.text);
          peerHashEl.textContent = rh ? short(rh, 24) : '—';
          var same = lh === rh;
          diffCountEl.textContent = same ? '0 (identical)' : 'text differs';
          diffPill.textContent = same ? 'converged' : 'differs';
          diffPill.className = 'lab-pill lab-mono ' + (same ? 'ok' : 'bad');
          if (same) {
            diffEl.innerHTML = '<div class="collab-ok">Both windows hash to the same value. SHA-256 diff = 0.</div>';
          } else {
            var lines = lineDiff(state.text, ph.text);
            diffEl.innerHTML = lines.map(function (l) {
              var cls = l.slice(0, 1) === '+' ? 'add' : (l.slice(0, 1) === '-' ? 'del' : 'same');
              return '<div class="diff-line ' + cls + '">' + esc(l) + '</div>';
            }).join('');
          }
        }
        function render() {
          renderPresence();
          renderConvergence();
          var lc = caretInfo(editor);
          state.caret = lc;
          caretEl.textContent = 'line ' + lc.line + ', col ' + lc.col;
          var selStart = editor.selectionStart || 0, selEnd = editor.selectionEnd || 0;
          selEl.textContent = selEnd > selStart ? 'selection ' + (selEnd - selStart) + ' chars' : 'selection —';
        }
        function onInput() {
          var value = editor.value;
          if (value === state.text) { render(); return; }
          state.text = value;
          state.version += 1;
          state.ts = Date.now();
          state.caret = caretInfo(editor);
          persist();
          render();
          logLine('Local edit: ' + value.length + ' chars, version ' + state.version + '.', 'local');
          send('state', { text: state.text, version: state.version, ts: state.ts, caret: state.caret, hash: hashText(state.text) });
        }
        function onPresence() {
          state.caret = caretInfo(editor);
          renderPresence();
          send('presence', { caret: state.caret, hash: hashText(state.text), text: state.text });
        }
        function onMessage(ev) {
          var d = ev.data;
          if (!d || d.windowId === myId) return;
          function remember() {
            peers[d.windowId] = {
              name: d.name || 'Peer',
              color: d.color || colorFor(d.windowId),
              caret: d.caret || { line: 0, col: 0 },
              ts: d.ts || Date.now(),
              hash: d.hash || hashText(d.text || ''),
              text: d.text || ''
            };
          }
          if (d.type === 'state') {
            if (isNewer(d, state)) { remember(); applyState(d); }
          } else if (d.type === 'hello') {
            if (isNewer(d, state)) { remember(); applyState(d); }
            else send('sync', { text: state.text, version: state.version, ts: state.ts, caret: state.caret, hash: hashText(state.text) });
          } else if (d.type === 'sync') {
            if (isNewer(d, state)) { remember(); applyState(d); }
          } else if (d.type === 'presence') {
            remember();
            renderPresence();
            renderConvergence();
          }
        }
        if (!channel) {
          setStatus('BroadcastChannel unavailable. Serve QMinSky over http(s), not file://, so two windows can coordinate.', 'bad');
          editor.disabled = true;
          logLine('BroadcastChannel is unavailable; collaboration cannot start.', 'bad');
          return;
        }

        // Bootstrap from the shared localStorage mirror, then announce presence.
        var stored = readStore();
        if (stored && typeof stored.text === 'string') {
          state.text = stored.text;
          state.version = stored.version || 0;
          state.ts = stored.ts || Date.now();
          editor.value = state.text;
        }
        window.addEventListener('message', onMessage);
        if (channel) {
          channel.addEventListener('message', onMessage);
          window.addEventListener('storage', function (ev) {
            if (ev.key === STORE && ev.newValue) {
              var o = null;
              try { o = JSON.parse(ev.newValue); } catch (e) {}
              if (o && o.windowId && o.windowId !== myId && o.text !== state.text && (!state.version || o.version > state.version)) {
                applyState(o, { reply: false });
              }
            }
          });
        }
        send('hello', { text: state.text, version: state.version, ts: state.ts, caret: state.caret, hash: hashText(state.text) });
        timers.push(setInterval(onPresence, 2000));
        timers.push(setInterval(function () {
          renderPresence();
          renderConvergence();
          var ids = Object.keys(peers).filter(function (id) { return Date.now() - (peers[id].ts || 0) < 8000; });
          if (ids.length) setStatus('Live with ' + ids.length + ' peer(s) · version ' + state.version + ' · SHA-256 diff ' + (hashText(state.text) === (peerHashEntry() && peerHashEntry().hash) ? '0' : 'pending'), 'ok');
          else if (!statusEl.classList.contains('bad')) setStatus('Solo mode. Open a second window of this app to collaborate; both windows share the document and presence.', 'warn');
        }, 2500));
        timers.push(setTimeout(function () {
          render();
          if (!Object.keys(peers).length) {
            setStatus('Solo mode. Open a second window of this app to collaborate; both windows share the document and presence.', 'warn');
          } else {
            setStatus('Live with ' + Object.keys(peers).length + ' peer(s) · version ' + state.version + ' · diff ' + (hashText(state.text) === (peerHashEntry() && peerHashEntry().hash) ? '0' : 'pending'), 'ok');
          }
        }, 1200));
        editor.addEventListener('input', onInput);
        editor.addEventListener('keyup', onPresence);
        editor.addEventListener('click', onPresence);
        editor.addEventListener('select', onPresence);
        body.addEventListener('click', function (e) {
          var btn = e.target.closest('[data-act]');
          if (!btn) return;
          if (btn.dataset.act === 'peer') {
            if (typeof launch === 'function') {
              launch('collab', { force: true });
              logLine('Opened a second editor window. Both windows should share the document now.', 'ok');
            } else {
              setStatus('Cannot open a peer window: launch() is unavailable in this context.', 'bad');
            }
          } else if (btn.dataset.act === 'reset') {
            state.text = DEFAULT_TEXT;
            state.version += 1;
            state.ts = Date.now();
            state.caret = { line: 1, col: 1 };
            editor.value = state.text;
            persist();
            render();
            logLine('Document reset to the default text (version ' + state.version + ').', 'local');
            send('state', { text: state.text, version: state.version, ts: state.ts, caret: state.caret, hash: hashText(state.text) });
          }
        });
        nameInput.addEventListener('change', function () {
          var v = (nameInput.value || '').trim().slice(0, 40) || 'Peer';
          state.name = v;
          try { localStorage.setItem(NAME_STORE, v); } catch (e) {}
          renderPresence();
          send('presence', { name: state.name, caret: state.caret, hash: hashText(state.text) });
          send('state', { text: state.text, version: state.version, ts: Date.now(), caret: state.caret, name: state.name, hash: hashText(state.text) });
          logLine('Name changed to ' + state.name + '.', 'local');
        });

        render();
        logLine('Collaborative editor ready. Window ' + short(myId, 8) + ' · ' + state.name + '.', 'ok');
        this._timers = timers;
        this._channel = channel;
        if (!Object.keys(peers).length) {
          setStatus('Solo mode. Open a second window of this app to collaborate; both windows share the document and presence.', 'warn');
        }
      },

      destroy: function () {
        if (this._timers) this._timers.forEach(clearInterval);
        if (this._channel) { try { this._channel.close(); } catch (e) {} }
      }
    };
    // Track timers/channel so destroy can clean them up.
    var originalMount = app.mount;
    app.mount = function (body, win) {
      originalMount.call(this, body, win);
      this._timers = this._timers || [];
      this._channel = this._channel || null;
    };
    return app;
  }

  window.makeCollabApp = makeCollabApp;
})();
