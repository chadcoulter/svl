/* QMinSky QKD chat — simulated BB84 key agreement with an eavesdropper toggle,
 * real AES-256-GCM messaging, key rotation, and an old-key rejection check.
 *
 * The photon source/channel is simulated. The symmetric crypto is real WebCrypto.
 */
(function () {
  if (window.makeQkdApp) return;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function b64(bytes) {
    let s = '';
    const u = new Uint8Array(bytes);
    for (let i = 0; i < u.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }
  function unb64(s) {
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }
  function hex(bytes, n) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    const end = n == null ? u.length : Math.min(u.length, n);
    for (let i = 0; i < end; i++) s += u[i].toString(16).padStart(2, '0');
    return s;
  }
  function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }
  async function sha256(bytes) {
    const buf = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes));
    return new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  }
  function randomBits(n) {
    const bytes = new Uint8Array(Math.ceil(n / 8));
    crypto.getRandomValues(bytes);
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = (bytes[i >> 3] >> (i & 7)) & 1;
    return out;
  }
  function bitsString(bits) { return bits.join(''); }

  async function importAesKey(raw) {
    return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }
  async function encryptMessage(key, text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function decryptMessage(key, ivB64, ctB64) {
    const pt = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(ivB64) },
      key,
      unb64(ctB64)
    ));
    return new TextDecoder().decode(pt);
  }
  function receipt(action, meta, inputs, outputs) {
    if (!window.QMSAudit || typeof window.QMSAudit.append !== 'function') return { ok: false, error: 'audit core unavailable' };
    try { return window.QMSAudit.append(action, meta || {}, inputs || [], outputs || []); }
    catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  }

  function makeQkdApp(opts) {
    opts = opts || {};
    const app = {
      label: 'QKD Chat',
      icon: '⚔',
      defaultWidth: 1180,
      defaultHeight: 820,
      baseMem: 3072,

      mount: function (body, win) {
        const self = this;
        this.win = win;
        this.body = body;

        const state = {
          mode: 'idle',
          n: 1024,
          eve: false,
          sifted: 0,
          qber: null,
          key: null,
          keyHash: null,
          keyFp: null,
          messages: [],
          lastCipher: null,
          lastQber: null,
          busy: false,
        };

        body.innerHTML = '<div class="lab-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">QKD Chat</div>' +
            '<div class="lab-sub">simulated BB84 key agreement · real AES-256-GCM · eavesdropper toggle · key rotation</div></div>' +
            '<div class="lab-actions">' +
              '<button class="lab-btn primary" data-act="ceremony">Run ceremony (no Eve)</button>' +
              '<button class="lab-btn" data-act="ceremony-eve">Run with Eve</button>' +
              '<button class="lab-btn" data-act="rotate">Rotate key</button>' +
              '<button class="lab-btn danger" data-act="clear">Clear chat</button>' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Idle. Run a ceremony to establish a key.</div>' +
          '<div class="lab-grid">' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">BB84 ceremony</div><span class="lab-mono lab-dim" data-counts>—</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Protocol</dt><dd>BB84 (simulated photons)</dd>' +
                '<dt>Basis agreement</dt><dd data-sifted>—</dd>' +
                '<dt>Observed QBER</dt><dd data-qber>—</dd>' +
                '<dt>Security threshold</dt><dd>11%</dd>' +
                '<dt>Key fingerprint</dt><dd data-keyfp>—</dd>' +
                '<dt>Key length</dt><dd>256-bit AES key</dd>' +
                '<dt>Last result</dt><dd data-last>—</dd>' +
              '</dl>' +
              '<div class="lab-muted" style="margin-top:8px">Alice and Bob generate random bits/bases, sift on matching bases, estimate the QBER, and derive a 256-bit key by hashing the sifted string. With Eve intercept-resending, the QBER rises above the threshold and the protocol aborts.</div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Channel</div><span class="lab-pill lab-mono" data-channel>no key</span></div>' +
              '<div class="lab-chat" data-chat></div>' +
              '<div class="lab-inputrow" style="margin-top:7px">' +
                '<input data-input placeholder="Alice sends an encrypted message…" autocomplete="off" />' +
                '<button class="lab-btn primary" data-act="send" disabled>Send</button>' +
              '</div>' +
              '<div class="lab-muted" style="margin-top:6px">Messages are AES-256-GCM encrypted with the current key. Rotate to replace the key; the old ciphertext must fail to decrypt.</div>' +
            '</div>' +
          '</div>' +
          '<div class="lab-panel">' +
            '<div class="lab-panel-head"><div class="lab-panel-title">Event log</div><span class="lab-mono lab-dim">receipts appended to the audit ledger</span></div>' +
            '<pre class="lab-log" data-log></pre>' +
          '</div>' +
        '</div>';

        const $ = (sel) => body.querySelector(sel);
        const statusEl = $('[data-status]');
        const countsEl = $('[data-counts]');
        const siftedEl = $('[data-sifted]');
        const qberEl = $('[data-qber]');
        const keyfpEl = $('[data-keyfp]');
        const lastEl = $('[data-last]');
        const channelEl = $('[data-channel]');
        const chatEl = $('[data-chat]');
        const logEl = $('[data-log]');
        const inputEl = $('[data-input]');
        const sendBtn = $('[data-act="send"]');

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
        function renderChat() {
          chatEl.innerHTML = state.messages.length
            ? state.messages.map((m) => {
                const cls = m.from === 'Alice' ? 'from-alice' : 'from-bob';
                return '<div class="lab-msg ' + cls + '"><div>' + esc(m.text) + '</div>' +
                  '<div class="m-meta">' + esc(m.from) + ' · ' + esc(m.time) + ' · ' + esc(m.meta || '') + '</div></div>';
              }).join('')
            : '<div class="lab-muted">No messages yet. Establish a key, then send from Alice.</div>';
        }
        function renderKey() {
          keyfpEl.textContent = state.keyFp || '—';
          channelEl.textContent = state.key ? 'key established' : 'no key';
          inputEl.disabled = !state.key || state.busy;
          sendBtn.disabled = !state.key || state.busy;
        }
        function renderCounts() {
          countsEl.textContent = state.mode === 'idle' ? '—' :
            'sent ' + state.n + ' · sifted ' + state.sifted + ' · QBER ' + (state.qber == null ? '—' : (state.qber * 100).toFixed(1) + '%');
        }
        function setBusy(busy) {
          state.busy = busy;
          document.querySelectorAll('[data-act="ceremony"], [data-act="ceremony-eve"], [data-act="rotate"]').forEach((b) => { b.disabled = busy; });
          renderKey();
        }

        async function runCeremony(withEve) {
          if (state.busy) return;
          setBusy(true);
          setStatus('Running BB84…', 'warn');
          const n = state.n;
          const aliceBits = randomBits(n);
          const aliceBases = randomBits(n);
          const bobBases = randomBits(n);
          const siftedIdx = [];
          for (let i = 0; i < n; i++) if (aliceBases[i] === bobBases[i]) siftedIdx.push(i);
          const bobBits = siftedIdx.map((i) => aliceBits[i]);
          let errors = 0;
          if (withEve) {
            for (let j = 0; j < siftedIdx.length; j++) {
              if (Math.random() < 0.5) {
                // Eve intercepts in a random basis and re-sends; when her basis
                // differs, the resent bit is effectively random, so flip 50%.
                if (Math.random() < 0.5) bobBits[j] ^= 1;
              }
            }
          }
          const sifted = siftedIdx.map((i) => aliceBits[i]);
          for (let j = 0; j < sifted.length; j++) if (bobBits[j] !== sifted[j]) errors++;
          const qber = sifted.length ? errors / sifted.length : 0;
          state.sifted = sifted.length;
          state.qber = qber;
          state.lastQber = qber;
          state.eve = !!withEve;
          siftedEl.textContent = sifted.length + ' of ' + n;
          qberEl.textContent = (qber * 100).toFixed(2) + '%';
          countsEl.textContent = 'sent ' + n + ' · sifted ' + sifted.length + ' · errors ' + errors;
          renderCounts();

          if (qber > 0.11) {
            state.mode = 'aborted';
            state.key = null;
            state.keyHash = null;
            state.keyFp = null;
            renderKey();
            lastEl.textContent = 'ABORTED: QBER above threshold';
            setStatus('QBER ' + (qber * 100).toFixed(2) + '% exceeds the 11% threshold. Eve is suspected; no key is derived and no message can be sent.', 'bad');
            logLine('bad', 'BB84 aborted: QBER ' + (qber * 100).toFixed(2) + '% > 11% (' + errors + '/' + sifted.length + ' errors). No key issued.');
            receipt('qkd.abort', { n, eve: true, sifted: sifted.length, errors, qber }, [], []);
            setBusy(false);
            return;
          }

          const material = bitsString(sifted) + '::qminsky-qkd-v1';
          const hash = new Uint8Array(await sha256(material));
          const keyRaw = hash.slice(0, 32);
          const keyHash = new Uint8Array(await sha256(keyRaw));
          const keyFp = hex(keyHash, 12);
          const key = await importAesKey(keyRaw);
          state.mode = 'ok';
          state.key = key;
          state.keyHash = keyHash;
          state.keyFp = keyFp;
          renderKey();
          lastEl.textContent = 'key established · fp ' + keyFp;
          setStatus('BB84 accepted: QBER ' + (qber * 100).toFixed(2) + '% below threshold. A 256-bit AES key is derived; the channel is ready.', 'ok');
          logLine('ok', 'BB84 accepted: ' + sifted.length + ' sifted bits, QBER ' + (qber * 100).toFixed(2) + '%. Key fingerprint ' + keyFp + '.');
          receipt('qkd.ceremony', { n, eve: false, sifted: sifted.length, errors, qber, keyFp }, [], [{ stream: 'qkd.ceremony', sha256: keyFp }]);
          setBusy(false);
        }

        async function send() {
          if (!state.key || state.busy) return;
          const text = inputEl.value.trim();
          if (!text) return;
          setBusy(true);
          try {
            const { iv, ct } = await encryptMessage(state.key, text);
            const ctBytes = unb64(ct);
            const ctFp = hex(new Uint8Array(await sha256(ctBytes)), 12);
            const time = new Date().toLocaleTimeString();
            state.messages.push({ from: 'Alice', text, time, meta: 'AES-256-GCM · ct ' + ctFp });
            const plain = await decryptMessage(state.key, iv, ct);
            state.messages.push({ from: 'Bob', text: plain, time, meta: 'decrypted · same key' });
            state.lastCipher = { iv, ct };
            renderChat();
            logLine('ok', 'Alice sent ' + text.length + ' bytes; Bob decrypted. ct fp ' + ctFp + '.');
            inputEl.value = '';
            receipt('qkd.message', { bytes: text.length, ctFp }, [], [{ stream: 'qkd.message', sha256: ctFp }]);
          } catch (e) {
            logLine('bad', 'Encryption/decryption failed: ' + (e && e.message ? e.message : e));
            setStatus('Message failed: ' + (e && e.message ? e.message : e), 'bad');
          } finally {
            setBusy(false);
          }
        }

        async function rotate() {
          if (state.busy) return;
          const oldCipher = state.lastCipher;
          await runCeremony(false);
          if (!state.key) return;
          if (!oldCipher) {
            logLine('warn', 'No old ciphertext to test; rotate anyway.');
            return;
          }
          let rejected = false;
          try {
            await decryptMessage(state.key, oldCipher.iv, oldCipher.ct);
          } catch (e) {
            rejected = true;
          }
          logLine(rejected ? 'ok' : 'bad', rejected
            ? 'Key rotation: old ciphertext rejected by the new key.'
            : 'Key rotation: old ciphertext unexpectedly decrypts with the new key.');
          receipt('qkd.rotate', { oldRejected: rejected }, [], [{ stream: 'qkd.rotation', sha256: rejected ? 'old-key-rejected' : 'old-key-accepted' }]);
        }

        function clearChat() {
          state.messages = [];
          state.lastCipher = null;
          renderChat();
          logLine('dim', 'Chat cleared. The current key and audit ledger are untouched.');
        }

        body.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-act]');
          if (!btn) return;
          const act = btn.dataset.act;
          if (act === 'ceremony') runCeremony(false);
          else if (act === 'ceremony-eve') runCeremony(true);
          else if (act === 'rotate') rotate();
          else if (act === 'clear') clearChat();
          else if (act === 'send') send();
        });
        body.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && e.target === inputEl) { e.preventDefault(); send(); }
        });
        inputEl.disabled = true;
        renderChat();
        renderKey();
        renderCounts();
        logLine('dim', 'QKD chat ready. Run a ceremony with or without Eve.');
      },
    };
    return app;
  }

  window.makeQkdApp = makeQkdApp;
})();