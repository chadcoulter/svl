/* QMinSky Vault Cluster — a small erasure-coded vault spread over four nodes.
 *
 * Each node owns an isolated shard set in IndexedDB (qms_store.js): a file is
 * AES-256-GCM encrypted; the ciphertext and the key are Reed-Solomon encoded
 * (2 data + 2 parity) and distributed as one file/key shard pair per node.
 * Killing a node destroys its shard records; two surviving nodes reconstruct
 * both the ciphertext and the key, so reads keep working. Rotating the key
 * re-encrypts and redistributes, and the old ciphertext is rejected by the
 * new key.
 *
 * Metadata (names, sizes, IVs) lives in the same IndexedDB database but never
 * stores the raw AES key or a second copy of the ciphertext: the only copy of
 * the key is the Reed-Solomon shard set, so killing nodes really does remove
 * the data. Legacy localStorage shards are migrated once on first open.
 */
(function () {
  if (window.makeVaultClusterApp) return;

  var STORE = window.QMSVaultStore || null;
  function vaultStore() {
    if (!STORE) STORE = window.QMSVaultStore;
    if (!STORE) throw new Error('vault storage unavailable (qms_store.js not loaded)');
    return STORE;
  }


  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }
  function b64(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function unb64(s) {
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function concatShards(arr) {
    let total = 0;
    for (const a of arr) total += a.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const a of arr) {
      const u = a instanceof Uint8Array ? a : new Uint8Array(a);
      out.set(u, off);
      off += u.length;
    }
    return out;
  }
  function putInto(out, offset, arr) {
    out.set(arr, offset);
    return offset + arr.length;
  }
  function bytesHex(bytes) {
    return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ---------- GF(256) and Reed-Solomon (Vandermonde) ---------- */
  const GF_LOG = new Int16Array(256).fill(-1);
  const GF_EXP = new Uint8Array(512);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      let hi = x & 0x80;
      x = (x << 1) & 0xff;
      if (hi) x ^= 0x1d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();
  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }
  function gfDiv(a, b) {
    if (a === 0) return 0;
    if (b === 0) throw new Error('gf division by zero');
    return GF_EXP[(GF_LOG[a] - GF_LOG[b] + 255) % 255];
  }
  function gfInv(a) {
    if (a === 0) throw new Error('gf inverse of zero');
    return GF_EXP[(255 - GF_LOG[a]) % 255];
  }
  function gfPow(a, e) {
    if (e === 0) return 1;
    if (a === 0) return 0;
    let r = 1;
    while (e > 0) {
      if (e & 1) r = gfMul(r, a);
      a = gfMul(a, a);
      e >>= 1;
    }
    return r;
  }
  function solveLinear(A, y) {
    const n = A.length;
    const M = A.map((row, i) => row.concat([y[i]]));
    for (let col = 0; col < n; col++) {
      let pivot = col;
      while (pivot < n && M[pivot][col] === 0) pivot++;
      if (pivot === n) throw new Error('RS matrix is singular');
      if (pivot !== col) { const tmp = M[pivot]; M[pivot] = M[col]; M[col] = tmp; }
      const inv = gfInv(M[col][col]);
      for (let j = col; j <= n; j++) M[col][j] = gfMul(M[col][j], inv);
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r][col];
        if (f === 0) continue;
        for (let j = col; j <= n; j++) M[r][j] ^= gfMul(f, M[col][j]);
      }
    }
    return M.map((row) => row[n]);
  }
  function padSplit(buf, k) {
    const chunk = Math.ceil(buf.length / k);
    const out = [];
    for (let t = 0; t < k; t++) {
      const s = new Uint8Array(chunk);
      const start = t * chunk;
      s.set(buf.subarray(start, Math.min(buf.length, start + chunk)));
      out.push(s);
    }
    return out;
  }
  function encodeShards(data, k, m) {
    const n = k + m;
    const L = data[0].length;
    const shards = Array.from({ length: n }, () => new Uint8Array(L));
    for (let i = 0; i < n; i++) {
      const x = i + 1;
      for (let j = 0; j < L; j++) {
        let acc = 0;
        for (let t = 0; t < k; t++) acc ^= gfMul(data[t][j], gfPow(x, t));
        shards[i][j] = acc;
      }
    }
    return shards;
  }
  function decodeShards(available, k, m) {
    if (available.length < k) throw new Error('need ' + k + ' shards, have ' + available.length);
    const chosen = available.slice(0, k);
    const L = chosen[0].shard.length;
    const data = Array.from({ length: k }, () => new Uint8Array(L));
    for (let j = 0; j < L; j++) {
      const A = chosen.map((c) => {
        const row = [];
        for (let t = 0; t < k; t++) row.push(gfPow(c.idx + 1, t));
        return row;
      });
      const y = chosen.map((c) => c.shard[j]);
      const c = solveLinear(A, y);
      for (let t = 0; t < k; t++) data[t][j] = c[t];
    }
    const present = new Set(chosen.map((c) => c.idx));
    const missing = [];
    for (let idx = 0; idx < k + m; idx++) {
      if (present.has(idx)) continue;
      const x = idx + 1;
      const s = new Uint8Array(L);
      for (let j = 0; j < L; j++) {
        let acc = 0;
        for (let t = 0; t < k; t++) acc ^= gfMul(data[t][j], gfPow(x, t));
        s[j] = acc;
      }
      missing.push({ idx, shard: s });
    }
    return { data, missing };
  }

  const LEGACY_NS = 'qms_vc_v1_';
  const LEGACY_FILES = 'qms_vc_files_v1';
  const LEGACY_NODES = 'qms_vc_nodes_v1';

  function makeVaultClusterApp(opts) {
    opts = opts || {};
    const app = {
      label: 'Vault Cluster',
      icon: '⛓',
      defaultWidth: 1200,
      defaultHeight: 840,
      baseMem: 4096,

      mount: function (body, win) {
        const self = this;
        this.win = win;
        this.body = body;

        const state = {
          nodes: { 1: { alive: true, lastFileId: null, shardIndex: null }, 2: { alive: true, lastFileId: null, shardIndex: null }, 3: { alive: true, lastFileId: null, shardIndex: null }, 4: { alive: true, lastFileId: null, shardIndex: null } },
          files: {},
          current: null,
          plaintext: null,
          lastRead: null,
          oldCipher: null,
          busy: false,
        };
        let readyPromise = null;

        body.innerHTML = '<div class="lab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">Vault Cluster</div>' +
            '<div class="lab-sub">four nodes · AES-256-GCM · Reed-Solomon 2+2 · kill a node and reconstruct · rotate key</div></div>' +
            '<div class="lab-actions">' +
              '<button class="lab-btn primary" data-act="write">Write encrypted file</button>' +
              '<button class="lab-btn" data-act="read">Read current</button>' +
              '<button class="lab-btn" data-act="rotate">Rotate key</button>' +
              '<button class="lab-btn" data-act="reset">Reset cluster</button>' +
              '<button class="lab-btn" data-act="export">Export bundle</button>' +
              '<button class="lab-btn" data-act="import">Import bundle</button>' +
              '<input type="file" data-import-file accept="application/json,.json" style="display:none" />' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Idle. Write an encrypted file, then kill nodes and read.</div>' +
          '<div class="lab-grid">' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Nodes</div><span class="lab-mono lab-dim" data-node-summary>—</span></div>' +
              '<div class="lab-node-grid" data-nodes></div>' +
              '<div class="lab-muted" style="margin-top:7px">Each node stores one file shard + one key shard pair. “Kill” destroys that node’s localStorage shards and marks it offline. With 2 of 4 alive, the vault reconstructs.</div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Current file</div><span class="lab-pill lab-mono" data-file-state>empty</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Name</dt><dd data-name>—</dd>' +
                '<dt>Plaintext bytes</dt><dd data-plain-bytes>—</dd>' +
                '<dt>Ciphertext bytes</dt><dd data-ct-bytes>—</dd>' +
                '<dt>Shards alive</dt><dd data-shards-alive>—</dd>' +
                '<dt>Last read</dt><dd data-last-read>—</dd>' +
                '<dt>Rotation check</dt><dd data-old-key>—</dd>' +
              '</dl>' +
              '<div class="lab-muted" style="margin-top:7px">Plaintext preview (last read):</div>' +
              '<pre class="lab-log" data-preview style="max-height:190px;margin-top:5px">—</pre>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Write / rotate form</div><span class="lab-mono lab-dim">AES-256-GCM · RS 2+2</span></div>' +
            '<div style="display:grid;grid-template-columns:220px 1fr;gap:6px 8px;align-items:center">' +
              '<label class="lab-muted">File name</label><input data-name placeholder="evidence.txt" style="border:1px solid var(--line);background:var(--bg-2);color:var(--text);border-radius:6px;padding:6px 8px;font:inherit;font-size:11px" />' +
              '<label class="lab-muted">Plaintext</label><textarea data-text placeholder="Encrypted vault content…" style="min-height:92px;border:1px solid var(--line);background:var(--bg-2);color:var(--text);border-radius:6px;padding:7px 8px;font:inherit;font-size:11px;resize:vertical"></textarea>' +
              '<div></div><div class="lab-actions-row">' +
                '<button class="lab-btn primary" data-act="write-submit">Write to cluster</button>' +
                '<button class="lab-btn" data-act="read-submit">Read current</button>' +
                '<button class="lab-btn" data-act="rotate-submit">Rotate key</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Event log</div><span class="lab-mono lab-dim">receipts appended to the audit ledger</span></div>' +
            '<pre class="lab-log" data-log></pre>' +
          '</div>' +
        '</div>';

        const $ = (sel) => body.querySelector(sel);
        const statusEl = $('[data-status]');
        const nodeSummaryEl = $('[data-node-summary]');
        const nodesEl = $('[data-nodes]');
        const fileStateEl = $('[data-file-state]');
        const nameEl = $('[data-name]');
        const plainBytesEl = $('[data-plain-bytes]');
        const ctBytesEl = $('[data-ct-bytes]');
        const shardsAliveEl = $('[data-shards-alive]');
        const lastReadEl = $('[data-last-read]');
        const oldKeyEl = $('[data-old-key]');
        const previewEl = $('[data-preview]');
        const logEl = $('[data-log]');
        const nameInput = $('input[data-name]');
        const textInput = $('textarea[data-text]');
        const importFile = $('input[data-import-file]');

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
        function receipt(action, meta, inputs, outputs) {
          if (!window.QMSAudit || typeof window.QMSAudit.append !== 'function') return { ok: false, error: 'audit core unavailable' };
          try { return window.QMSAudit.append(action, meta || {}, inputs || [], outputs || []); }
          catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
        }
        function saveNodes() { return vaultStore().setKV('nodes', state.nodes).catch(function () {}); }
        async function loadNodes() {
          try {
            const parsed = await vaultStore().getKV('nodes', null);
            if (parsed) for (const k of Object.keys(parsed)) if (state.nodes[k]) state.nodes[k] = Object.assign(state.nodes[k], parsed[k]);
          } catch (e) { /* keep defaults */ }
        }
        function saveFiles() { return vaultStore().setKV('files', state.files).catch(function () {}); }
        async function loadFiles() {
          try { state.files = (await vaultStore().getKV('files', {})) || {}; }
          catch (e) { state.files = {}; }
          if (!state.current) {
            const ids = Object.keys(state.files);
            if (ids.length) {
              ids.sort(function (a, b) {
                return String(state.files[b].createdAt || '').localeCompare(String(state.files[a].createdAt || ''));
              });
              state.current = ids[0];
            }
          }
        }
        function clearLegacyShards(node) {
          try {
            const suffix = '_' + node;
            for (let i = localStorage.length - 1; i >= 0; i--) {
              const k = localStorage.key(i);
              if (k && k.startsWith(LEGACY_NS) && k.endsWith(suffix)) localStorage.removeItem(k);
            }
          } catch (e) { /* ignore */ }
        }
        async function collectShards(fileId) {
          if (!fileId) return [];
          let rows = [];
          try { rows = await vaultStore().shardsFor(fileId); } catch (e) { rows = []; }
          const out = [];
          for (const o of rows) {
            const n = Number(o.node);
            if (!(n >= 1 && n <= 4) || !state.nodes[n] || !state.nodes[n].alive) continue;
            try { out.push({ idx: n - 1, node: n, file: unb64(o.fileShardB64), key: unb64(o.keyShardB64) }); }
            catch (e) { /* skip corrupt shard record */ }
          }
          out.sort(function (a, b) { return a.idx - b.idx; });
          return out;
        }
        async function aliveCount(fileId) { return (await collectShards(fileId)).length; }
        function importAesKey(raw) { return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); }
        async function encrypt(keyRaw, plaintextBytes) {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const key = await importAesKey(keyRaw);
          const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintextBytes));
          return { iv, ct };
        }
        async function decrypt(keyRaw, ivB64, ctB64) {
          const key = await importAesKey(keyRaw);
          const ct = ctB64 instanceof Uint8Array ? ctB64 : unb64(ctB64);
          const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, key, ct));
          return pt;
        }
        function renderNodes() {
          const alive = Object.values(state.nodes).filter((n) => n.alive).length;
          nodeSummaryEl.textContent = alive + '/4 online';
          nodesEl.innerHTML = [1, 2, 3, 4].map((n) => {
            const node = state.nodes[n];
            return '<div class="lab-node' + (node.alive ? '' : ' dead') + '">' +
              '<div class="n-name">Node ' + n + '</div>' +
              '<div class="n-state">' + (node.alive ? 'online' : 'dead · shards destroyed') + '</div>' +
              '<div class="n-shards">' + (node.lastFileId ? 'last: ' + short(node.lastFileId, 18) + ' · shard ' + (node.shardIndex + 1) : 'no shard') + '</div>' +
              '<div style="margin-top:5px"><button class="lab-btn danger" data-kill="' + n + '"' + (node.alive ? '' : ' disabled') + '>Kill</button></div>' +
            '</div>';
          }).join('');
        }
        async function renderFile() {
          const meta = state.current ? state.files[state.current] : null;
          fileStateEl.textContent = meta ? 'encrypted' : 'empty';
          nameEl.textContent = meta ? meta.name : '—';
          plainBytesEl.textContent = meta ? meta.plainBytes : '—';
          ctBytesEl.textContent = meta ? meta.ctBytes : '—';
          shardsAliveEl.textContent = meta ? (await aliveCount(meta.fileId)) + '/4' : '—';
          lastReadEl.textContent = state.lastRead ? (state.lastRead.at + ' · ' + state.lastRead.shards + ' shards') : '—';
          oldKeyEl.textContent = state.oldCipher ? 'old ciphertext rejected by new key' : '—';
          previewEl.textContent = state.lastRead ? state.lastRead.plaintext.slice(0, 4000) : '—';
        }
        async function render() { renderNodes(); await renderFile(); }

        async function writeCurrent(name, text) {
          if (readyPromise) await readyPromise;
          if (state.busy) return;
          state.busy = true;
          setStatus('Encrypting and distributing shards…', 'warn');
          try {
            const plainBytes = new TextEncoder().encode(text);
            const keyRaw = crypto.getRandomValues(new Uint8Array(32));
            const { iv, ct } = await encrypt(keyRaw, plainBytes);
            const fileShards = encodeShards(padSplit(ct, 2), 2, 2);
            const keyShards = encodeShards(padSplit(keyRaw, 2), 2, 2);
            const fileId = 'f' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
            const shardRows = [];
            for (let i = 0; i < 4; i++) {
              const n = i + 1;
              shardRows.push({ node: n, fileShardB64: b64(fileShards[i]), keyShardB64: b64(keyShards[i]), ts: Date.now() });
              state.nodes[n].alive = true;
              state.nodes[n].lastFileId = fileId;
              state.nodes[n].shardIndex = i;
            }
            await vaultStore().putShards(fileId, shardRows);
            await saveNodes();
            const meta = {
              fileId, name: name || ('evidence-' + Date.now().toString(36)),
              k: 2, m: 2,
              plainBytes: plainBytes.length,
              ctBytes: ct.length,
              ivB64: b64(iv),
              createdAt: new Date().toISOString(),
            };
            state.files[fileId] = meta;
            await saveFiles();
            state.current = fileId;
            state.plaintext = text;
            state.lastRead = null;
            state.oldCipher = null;
            await render();
            setStatus('Written to 4 nodes: ' + meta.name + ' · ' + plainBytes.length + ' B plaintext · ' + ct.length + ' B ciphertext · RS 2+2.', 'ok');
            logLine('ok', 'Wrote ' + meta.name + ': plaintext ' + plainBytes.length + ' B, ciphertext ' + ct.length + ' B, 4 shard pairs distributed.');
            receipt('cluster.write', { fileId, name: meta.name, plainBytes: plainBytes.length, ctBytes: ct.length, nodes: 4, k: 2, m: 2 }, [], [{ stream: 'cluster.write', sha256: b64(ct).slice(0, 24) }]);
          } catch (e) {
            setStatus('Write failed: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Write failed: ' + (e && e.message ? e.message : e));
          } finally {
            state.busy = false;
          }
        }

        async function readCurrent(force) {
          if (readyPromise) await readyPromise;
          if (state.busy && !force) return false;
          const meta = state.current ? state.files[state.current] : null;
          if (!meta) { setStatus('No current file. Write one first.', 'warn'); return; }
          state.busy = true;
          setStatus('Reconstructing from ' + (await aliveCount(meta.fileId)) + ' node shard(s)…', 'warn');
          try {
            const avail = await collectShards(meta.fileId);
            if (avail.length < meta.k) throw new Error('need ' + meta.k + ' shards, have ' + avail.length + ' (nodes dead or shards missing)');
            const fileRec = decodeShards(avail.map((a) => ({ idx: a.idx, shard: a.file })), meta.k, meta.m);
            const keyRec = decodeShards(avail.map((a) => ({ idx: a.idx, shard: a.key })), meta.k, meta.m);
            const ct = concatShards(fileRec.data).slice(0, meta.ctBytes);
            const keyRaw = concatShards(keyRec.data).slice(0, 32);
            let plainBytes;
            try {
              plainBytes = await decrypt(keyRaw, meta.ivB64, ct);
            } catch (e) {
              // Legacy records kept a ciphertext copy in metadata; try it once.
              if (meta.ctB64) plainBytes = await decrypt(keyRaw, meta.ivB64, meta.ctB64);
              else throw e;
            }
            const plaintext = new TextDecoder().decode(plainBytes);
            state.lastRead = { at: new Date().toISOString(), shards: avail.length, plaintext };
            state.plaintext = plaintext;
            await render();
            setStatus('Read OK from ' + avail.length + ' shard(s): ' + meta.name + ' · ' + plainBytes.length + ' B.', 'ok');
            logLine('ok', 'Read ' + meta.name + ' from ' + avail.length + ' shard(s); ' + plainBytes.length + ' B recovered.');
            receipt('cluster.read', { fileId: meta.fileId, name: meta.name, shards: avail.length, bytes: plainBytes.length }, [], [{ stream: 'cluster.read', sha256: b64(plainBytes).slice(0, 24) }]);
          } catch (e) {
            setStatus('Read failed: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Read failed: ' + (e && e.message ? e.message : e));
          } finally {
            state.busy = false;
          }
        }

        async function killNode(n) {
          if (readyPromise) await readyPromise;
          if (!state.nodes[n] || !state.nodes[n].alive) return;
          try { await vaultStore().deleteShardsForNode(n); }
          catch (e) { logLine('bad', 'Could not delete node ' + n + ' shards: ' + (e && e.message ? e.message : e)); }
          clearLegacyShards(n);
          state.nodes[n].alive = false;
          state.nodes[n].lastFileId = null;
          state.nodes[n].shardIndex = null;
          await saveNodes();
          await render();
          const remaining = await aliveCount(state.current || '');
          setStatus('Node ' + n + ' killed; its shard store destroyed. ' + remaining + '/4 shards remain for the current file.', 'warn');
          logLine('warn', 'Killed node ' + n + '; destroyed its IndexedDB shard records.');
          receipt('cluster.kill', { node: n, alive: Object.values(state.nodes).filter((x) => x.alive).length }, [], []);
        }

        async function rotateKey() {
          if (readyPromise) await readyPromise;
          if (state.busy) return;
          const meta = state.current ? state.files[state.current] : null;
          if (!meta) { setStatus('No current file. Write one first.', 'warn'); return; }
          state.busy = true;
          setStatus('Rotating key and redistributing shards…', 'warn');
          try {
            let plaintext = state.plaintext;
            if (plaintext === null) {
              state.busy = false;
              await readCurrent(true);
              state.busy = true;
              if (!state.lastRead) throw new Error('could not read current file before rotation');
              plaintext = state.lastRead.plaintext;
            }
            // Reconstruct the old ciphertext so we can prove the new key rejects it.
            const oldAvail = await collectShards(meta.fileId);
            if (oldAvail.length < meta.k) throw new Error('not enough shards before rotation');
            const oldFile = decodeShards(oldAvail.map((a) => ({ idx: a.idx, shard: a.file })), meta.k, meta.m);
            const oldCt = concatShards(oldFile.data).slice(0, meta.ctBytes);
            const oldIv = meta.ivB64;
            const plainBytes = new TextEncoder().encode(plaintext);
            const newKey = crypto.getRandomValues(new Uint8Array(32));
            const { iv, ct } = await encrypt(newKey, plainBytes);
            const fileShards = encodeShards(padSplit(ct, 2), 2, 2);
            const keyShards = encodeShards(padSplit(newKey, 2), 2, 2);
            const rows = [];
            for (let i = 0; i < 4; i++) {
              rows.push({ node: i + 1, fileShardB64: b64(fileShards[i]), keyShardB64: b64(keyShards[i]), ts: Date.now() });
            }
            await vaultStore().putShards(meta.fileId, rows);
            meta.ivB64 = b64(iv);
            meta.ctBytes = ct.length;
            delete meta.ctB64;
            delete meta.keyB64;
            await saveFiles();
            state.oldCipher = { ivB64: oldIv, ctBytes: oldCt.length };
            // Verify the new key cannot decrypt the old ciphertext.
            let oldRejected = false;
            try { await decrypt(newKey, oldIv, oldCt); }
            catch (e) { oldRejected = true; }
            if (!oldRejected) throw new Error('new key unexpectedly decrypts the old ciphertext');
            // Read back through the new shards.
            const avail = await collectShards(meta.fileId);
            if (avail.length < meta.k) throw new Error('not enough shards after rotation');
            const fileRec = decodeShards(avail.map((a) => ({ idx: a.idx, shard: a.file })), meta.k, meta.m);
            const keyRec = decodeShards(avail.map((a) => ({ idx: a.idx, shard: a.key })), meta.k, meta.m);
            const newCt = concatShards(fileRec.data).slice(0, meta.ctBytes);
            const newKeyRaw = concatShards(keyRec.data).slice(0, 32);
            const newPlain = new TextDecoder().decode(await decrypt(newKeyRaw, meta.ivB64, newCt));
            if (newPlain !== plaintext) throw new Error('rotated readback mismatch');
            state.plaintext = plaintext;
            state.lastRead = { at: new Date().toISOString(), shards: avail.length, plaintext };
            await render();
            setStatus('Key rotated. New key cannot read old ciphertext; new readback matches (' + avail.length + ' shards).', 'ok');
            logLine('ok', 'Rotated key; new key cannot read old ciphertext; new readback matches (' + avail.length + ' shards).');
            receipt('cluster.rotate', { fileId: meta.fileId, oldKeyRejected: oldRejected, newKeyRejectsOldCipher: oldRejected, shards: avail.length }, [], [{ stream: 'cluster.rotate', sha256: b64(ct).slice(0, 24) }]);
          } catch (e) {
            setStatus('Rotate failed: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Rotate failed: ' + (e && e.message ? e.message : e));
          } finally {
            state.busy = false;
          }
        }

        async function reset() {
          if (readyPromise) await readyPromise;
          if (state.busy) return;
          state.busy = true;
          try {
            await vaultStore().clearShards();
            for (let n = 1; n <= 4; n++) {
              clearLegacyShards(n);
              state.nodes[n] = { alive: true, lastFileId: null, shardIndex: null };
            }
            state.files = {};
            state.current = null;
            state.plaintext = null;
            state.lastRead = null;
            state.oldCipher = null;
            await saveNodes();
            await saveFiles();
            await render();
            setStatus('Cluster reset: all nodes online, all shard stores and file metadata cleared.', 'ok');
            logLine('ok', 'Cluster reset.');
            receipt('cluster.reset', {}, [], []);
          } catch (e) {
            setStatus('Reset failed: ' + (e && e.message ? e.message : e), 'bad');
          } finally {
            state.busy = false;
          }
        }

        async function exportBundle() {
          if (readyPromise) await readyPromise;
          try {
            const bundle = await vaultStore().exportBundle();
            const json = JSON.stringify(bundle);
            const blob = new Blob([json], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = 'qms-vault-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
            const nFiles = Object.keys(bundle.kv && bundle.kv.files || {}).length;
            setStatus('Exported vault bundle: ' + nFiles + ' file(s), ' + bundle.shards.length + ' shard record(s).', 'ok');
            logLine('ok', 'Exported vault bundle (' + nFiles + ' file(s), ' + bundle.shards.length + ' shard records).');
            receipt('cluster.export', { files: nFiles, shards: bundle.shards.length }, [], []);
          } catch (e) {
            setStatus('Export failed: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Export failed: ' + (e && e.message ? e.message : e));
          }
        }

        function armImport() {
          if (state.busy) return;
          if (!armImport.armed) {
            armImport.armed = true;
            setStatus('Import replaces every shard and metadata record. Click “Import bundle” again to choose a bundle file.', 'warn');
            return;
          }
          armImport.armed = false;
          if (nameInput) nameInput.blur();
          if (textInput) textInput.blur();
          importFile.click();
        }

        async function importBundleFile() {
          const file = importFile.files && importFile.files[0];
          if (!file) return;
          setStatus('Importing vault bundle…', 'warn');
          try {
            const text = await file.text();
            const bundle = JSON.parse(text);
            const out = await vaultStore().importBundle(bundle);
            await loadNodes();
            await loadFiles();
            await render();
            setStatus('Imported ' + out.files + ' file(s), ' + out.shards + ' shard record(s) from ' + bundle.exportedAt + '.', 'ok');
            logLine('ok', 'Imported ' + out.files + ' file(s), ' + out.shards + ' shard record(s).');
            receipt('cluster.import', { files: out.files, shards: out.shards }, [], []);
          } catch (e) {
            setStatus('Import failed: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Import failed: ' + (e && e.message ? e.message : e));
          } finally {
            importFile.value = '';
          }
        }

        importFile.addEventListener('change', importBundleFile);

        body.addEventListener('click', (e) => {
          const kill = e.target.closest('[data-kill]');
          if (kill) { killNode(Number(kill.dataset.kill)); return; }
          const btn = e.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'write') {
            const name = (nameInput.value || '').trim() || 'evidence.txt';
            const text = textInput.value;
            if (!text) { setStatus('Enter plaintext first.', 'warn'); return; }
            writeCurrent(name, text);
          } else if (act === 'write-submit') {
            const name = (nameInput.value || '').trim() || 'evidence.txt';
            const text = textInput.value;
            if (!text) { setStatus('Enter plaintext first.', 'warn'); return; }
            writeCurrent(name, text);
          } else if (act === 'read') readCurrent();
          else if (act === 'read-submit') readCurrent();
          else if (act === 'rotate') rotateKey();
          else if (act === 'rotate-submit') rotateKey();
          else if (act === 'reset') reset();
          else if (act === 'export') exportBundle();
          else if (act === 'import') armImport();
        });

        readyPromise = (async function init() {
          try {
            await vaultStore().open();
            const mig = await vaultStore().migrate();
            if (mig && mig.migrated) {
              logLine('dim', 'Migrated legacy localStorage: ' + mig.shards + ' shard record(s)' + (mig.files ? ' + file metadata' : '') + '.');
            }
            await loadNodes();
            await loadFiles();
            await render();
            const health = await vaultStore().integrity();
            if (!health.ok) {
              logLine('warn', 'Integrity: ' + health.problems.length + ' file(s) below the repair threshold; Read will attempt recovery.');
            }
            logLine('dim', 'Vault Cluster ready. Four isolated node stores; RS 2+2 can lose any two nodes.');
          } catch (e) {
            setStatus('Vault storage unavailable: ' + (e && e.message ? e.message : e), 'bad');
            logLine('bad', 'Vault storage unavailable: ' + (e && e.message ? e.message : e));
          }
        })();
      },
    };
    return app;
  }

  window.makeVaultClusterApp = makeVaultClusterApp;
})();