/* QMinSky two-window QKD link.
 *
 * Alice and Bob are separate windows (or separate browsers on the host relay)
 * of this app. They exchange simulated
 * qubit descriptions (bit + basis) through a BroadcastChannel or /collab room,
 * Bob measures with his own bases, they sift on matching bases, compare a
 * public sample, and derive an AES-256-GCM key locally. Eve, when enabled,
 * intercepts and re-sends with a random basis, which should produce a
 * detectable sifted-error rate. The key is never transmitted; only a
 * fingerprint is compared. Messages use real WebCrypto AES-256-GCM.
 *
 * This is a protocol demo, not a claim about photon hardware, detector
 * efficiency, or a real quantum channel.
 */
(function () {
  if (window.makeQkdLinkApp) return;

  var CHANNEL = 'qminsky-qkd-link-v1';
  var N = 64;
  var SAMPLE = 16;
  var THRESHOLD = 0.10;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function hex(buf) {
    return Array.from(new Uint8Array(buf)).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
  }
  function unhex(s) {
    var out = [];
    for (var i = 0; i < s.length; i += 2) out.push(parseInt(s.slice(i, i + 2), 16));
    return new Uint8Array(out);
  }
  function randomBits(n) {
    var arr = new Uint8Array(n);
    crypto.getRandomValues(arr);
    return Array.from(arr, function (b) { return b & 1; });
  }
  function randomBit() { return crypto.getRandomValues(new Uint8Array(1))[0] & 1; }
  function sha256Hex(text) {
    var bytes = new TextEncoder().encode(String(text));
    return crypto.subtle.digest('SHA-256', bytes).then(function (d) { return hex(d); });
  }
  function bytesToHex(bytes) {
    return Array.from(new Uint8Array(bytes)).map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
  }
  function makeQkdLinkApp(opts) {
    opts = opts || {};
    var app = {
      label: 'QKD Link',
      icon: '⚡',
      defaultWidth: 1180,
      defaultHeight: 860,
      baseMem: 3072,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.body = body;

        var myId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID().replace(/-/g, '').slice(0, 16) : ('w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
        var channel = null;
        try { channel = ('BroadcastChannel' in window) ? new BroadcastChannel(CHANNEL) : null; } catch (e) { channel = null; }
        var peerId = null;
        var peerRole = '';
        var bobRun = null;
        var role = 'auto'; // resolves once both windows announce
        var eveOn = false;
        var key = null; // CryptoKey
        var keyFingerprint = null;
        var peerFingerprint = null;
        var run = null;
        var lastTable = null;
        var logLines = [];
        var timers = [];
        var relay = null;
        var msgSeq = 0;
        var seen = {};

        body.innerHTML = '<div class="lab-app qkdlink-app">' +
          '<div class="lab-head">' +
            '<div><div class="lab-title">QKD Link — BB84 + AES-256-GCM</div>' +
            '<div class="lab-sub">Alice/Bob sessions · host relay or local tabs · simulated qubits · Eve intercept · sifting · public sample · locally derived key · real AES-GCM messages</div></div>' +
            '<div class="lab-actions">' +
              '<button class="lab-btn primary" data-act="peer">Open peer window</button>' +
              '<button class="lab-btn" data-act="run">Run link</button>' +
              '<button class="lab-btn" data-act="eve">Eve: OFF</button>' +
              '<button class="lab-btn" data-act="reset">Reset link</button>' +
            '</div>' +
          '</div>' +
          '<div class="lab-status" data-status>Waiting for a peer window…</div>' +
          '<div class="qkd-grid">' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Link</div><span class="lab-pill lab-mono" data-role-pill>waiting</span></div>' +
              '<dl class="lab-kv">' +
                '<dt>Role</dt><dd data-role>—</dd>' +
                '<dt>Peer role</dt><dd data-peer-role>—</dd>' +
                '<dt>Eve</dt><dd data-eve-state>off</dd>' +
                '<dt>Qubits</dt><dd>64</dd>' +
                '<dt>Sifted</dt><dd data-sifted-count>—</dd>' +
                '<dt>Sample error</dt><dd data-sample-error>—</dd>' +
                '<dt>Key fingerprint</dt><dd data-key-fp class="lab-mono">—</dd>' +
                '<dt>Peer fingerprint</dt><dd data-peer-fp class="lab-mono">—</dd>' +
                '<dt>Key match</dt><dd data-key-match>—</dd>' +
                '<dt>Message status</dt><dd data-msg-status>no key yet</dd>' +
              '</dl>' +
              '<div class="qkd-note" data-note>Open a second QKD Link window. The window with the smaller id becomes Alice; the other becomes Bob. Alice starts the link.</div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Qubit table (first 12)</div><span class="lab-mono lab-dim">simulated · bit + basis</span></div>' +
              '<div class="qkd-table-wrap"><table class="qkd-table" data-table><tr><th>#</th><th>A bit</th><th>A basis</th><th>B basis</th><th>B bit</th><th>Sift</th><th>Eve?</th></tr></table></div>' +
              '<div class="qkd-note" data-table-note>No run yet. Alice sends her bits/bases; Bob measures with his bases.</div>' +
            '</div>' +
            '<div class="lab-panel">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Encrypted message</div><span class="lab-pill lab-mono" data-msg-pill>locked</span></div>' +
              '<textarea data-msg class="qkd-msg" placeholder="Alice: type a message, then Send encrypted message."></textarea>' +
              '<div class="qkd-row">' +
                '<button class="lab-btn primary" data-act="send">Send encrypted message</button>' +
                '<span class="qkd-mono" data-cipher>—</span>' +
              '</div>' +
              '<div class="qkd-decrypt" data-decrypt>No message yet.</div>' +
              '<div class="qkd-note">Eve sees the ciphertext and IV, not the key. The AES key is derived locally from the sifted bits and never crosses the wire.</div>' +
            '</div>' +
            '<div class="lab-panel" style="grid-column:1 / -1">' +
              '<div class="lab-panel-head"><div class="lab-panel-title">Protocol log</div><span class="lab-mono lab-dim">BB84 · sifting · sample · AES-GCM</span></div>' +
              '<pre class="lab-log qkd-log" data-log></pre>' +
            '</div>' +
          '</div>' +
        '</div>';

        var $ = function (sel) { return body.querySelector(sel); };
        var statusEl = $('[data-status]');
        var rolePill = $('[data-role-pill]');
        var roleEl = $('[data-role]');
        var peerRoleEl = $('[data-peer-role]');
        var eveStateEl = $('[data-eve-state]');
        var siftedEl = $('[data-sifted-count]');
        var sampleEl = $('[data-sample-error]');
        var keyFpEl = $('[data-key-fp]');
        var peerFpEl = $('[data-peer-fp]');
        var keyMatchEl = $('[data-key-match]');
        var msgStatusEl = $('[data-msg-status]');
        var noteEl = $('[data-note]');
        var tableEl = $('[data-table]');
        var tableNoteEl = $('[data-table-note]');
        var msgPill = $('[data-msg-pill]');
        var msgEl = $('[data-msg]');
        var cipherEl = $('[data-cipher]');
        var decryptEl = $('[data-decrypt]');
        var logEl = $('[data-log]');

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
          if (!channel && !relay) return;
          var msg = Object.assign({ type: kind, linkId: 'main', windowId: myId, ts: Date.now(),
            msgId: myId + ':' + (++msgSeq) }, extra || {});
          if (channel) { try { channel.postMessage(msg); } catch (e) {} }
          if (relay && relay.status === 'live') {
            relay.publish(msg).catch(function () { /* quota/network: status line shows relay state */ });
          }
        }
        function roleText() { return role === 'auto' ? 'auto' : role; }
        function updateLinkUI() {
          roleEl.textContent = roleText();
          peerRoleEl.textContent = peerId ? (peerRole || '—') : '—';
          eveStateEl.textContent = eveOn ? 'ON (intercept)' : 'off';
          rolePill.textContent = role === 'auto' ? 'auto' : role;
          rolePill.className = 'lab-pill lab-mono ' + (role === 'Alice' ? 'ok' : (role === 'Bob' ? 'warn' : 'dim'));
          if (key) {
            keyFpEl.textContent = keyFingerprint ? short(keyFingerprint, 24) : '—';
            peerFpEl.textContent = peerFingerprint ? short(peerFingerprint, 24) : '—';
            keyMatchEl.textContent = keyFingerprint && peerFingerprint ? (keyFingerprint === peerFingerprint ? 'yes — key established' : 'no — key mismatch') : 'awaiting peer';
            msgPill.textContent = 'aes-256-gcm';
            msgStatusEl.textContent = 'key ready';
          } else {
            keyFpEl.textContent = '—';
            peerFpEl.textContent = '—';
            keyMatchEl.textContent = 'no key';
            msgPill.textContent = 'locked';
            msgStatusEl.textContent = 'no key yet';
          }
          renderTable();
        }
        function short(s, n) { return s ? String(s).slice(0, n || 16) + '…' : '—'; }
        function renderTable() {
          if (!lastTable) {
            tableEl.innerHTML = '<tr><th>#</th><th>A bit</th><th>A basis</th><th>B basis</th><th>B bit</th><th>Sift</th><th>Eve?</th></tr>';
            tableNoteEl.textContent = 'No run yet. Alice sends her bits/bases; Bob measures with his bases.';
            return;
          }
          var rows = lastTable.rows.slice(0, 12).map(function (r) {
            return '<tr>' +
              '<td>' + r.i + '</td>' +
              '<td>' + r.ab + '</td>' +
              '<td>' + r.abasis + '</td>' +
              '<td>' + r.bbasis + '</td>' +
              '<td>' + r.bbit + '</td>' +
              '<td>' + (r.sift ? 'yes' : 'no') + '</td>' +
              '<td class="' + (r.eve && r.error ? 'bad' : '') + '">' + (r.eve ? (r.error ? 'error' : 'intercept') : '—') + '</td>' +
            '</tr>';
          }).join('');
          tableEl.innerHTML = '<tr><th>#</th><th>A bit</th><th>A basis</th><th>B basis</th><th>B bit</th><th>Sift</th><th>Eve?</th></tr>' + rows;
          tableNoteEl.textContent = 'Showing 12 of ' + lastTable.n + ' qubits. Sift = Alice and Bob bases matched. Eve? = interception and whether it produced a sifted error.';
        }
        function measure(aliceBit, aliceBasis, bobBasis, eve) {
          if (!eve) return bobBasis === aliceBasis ? aliceBit : randomBit();
          var eveBasis = randomBit();
          var eveBit = eveBasis === aliceBasis ? aliceBit : randomBit();
          return bobBasis === eveBasis ? eveBit : randomBit();
        }
        function sift(aliceBits, aliceBases, bobBits, bobBases) {
          var indices = [];
          for (var i = 0; i < aliceBits.length; i++) if (aliceBases[i] === bobBases[i]) indices.push(i);
          var aKey = indices.map(function (i) { return aliceBits[i]; });
          var bKey = indices.map(function (i) { return bobBits[i]; });
          var sampleA = aKey.slice(0, SAMPLE);
          var sampleB = bKey.slice(0, SAMPLE);
          var errors = 0;
          for (var j = 0; j < sampleA.length; j++) if (sampleA[j] !== sampleB[j]) errors++;
          var rows = [];
          for (var k = 0; k < aliceBits.length; k++) {
            rows.push({
              i: k, ab: aliceBits[k], abasis: aliceBases[k], bbasis: bobBases[k], bbit: bobBits[k],
              sift: aliceBases[k] === bobBases[k],
              eve: false, error: false
            });
          }
          return { indices: indices, aKey: aKey, bKey: bKey, sampleA: sampleA, sampleB: sampleB, errors: errors, sampleLength: sampleA.length, rows: rows };
        }
        async function deriveKey(bits, nonce) {
          var material = 'qminsky-qkd-v1:' + bits.join('') + ':' + nonce;
          var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
          return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
        }
        async function encrypt(text) {
          var iv = crypto.getRandomValues(new Uint8Array(12));
          var ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, new TextEncoder().encode(text));
          return { iv: hex(iv), ct: hex(ct) };
        }
        async function decrypt(ivHex, ctHex) {
          var pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(ivHex) }, key, unhex(ctHex));
          return new TextDecoder().decode(pt);
        }
        function setKeyFrom(bits, nonce, label) {
          return deriveKey(bits, nonce).then(function (k) {
            key = k;
            return sha256Hex('qminsky-key-fp:' + bits.join('') + ':' + nonce);
          }).then(function (fp) {
            keyFingerprint = fp;
            updateLinkUI();
            logLine(label + ' derived a local AES-256 key; fingerprint ' + short(fp, 24) + '. The key itself was not sent.', 'ok');
          });
        }
        function resetKey() {
          key = null; keyFingerprint = null; peerFingerprint = null; lastTable = null; run = null;
          updateLinkUI();
          decryptEl.textContent = 'No message yet.';
          cipherEl.textContent = '—';
          logLine('Link reset.', 'dim');
        }
        function startRun() {
          if (role !== 'Alice') { setStatus('Only Alice can start the link. Bob waits for Alice’s qubit message.', 'warn'); return; }
          if (!peerId) { setStatus('Waiting for Bob before starting the link.', 'warn'); return; }
          var aliceBits = randomBits(N);
          var aliceBases = randomBits(N);
          var nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
          run = { phase: 'sending', aliceBits: aliceBits, aliceBases: aliceBases, nonce: nonce, eve: eveOn, startedAt: Date.now() };
          setStatus('Alice generated ' + N + ' qubits and sent them to Bob…', 'warn');
          logLine('Alice: generated ' + N + ' random bits/bases; nonce ' + short(nonce, 12) + '. Eve=' + (eveOn ? 'ON' : 'off') + '.', 'local');
          send('qkd-alice', { bits: aliceBits, bases: aliceBases, nonce: nonce, eve: eveOn, n: N });
        }
        function onAliceMessage(d) {
          if (role !== 'Bob') return;
          var bobBases = randomBits(N);
          var bobBits = d.bits.map(function (b, i) { return measure(b, d.bases[i], bobBases[i], d.eve); });
          var s = sift(d.bits, d.bases, bobBits, bobBases);
          lastTable = { n: N, rows: s.rows.map(function (r) { r.eve = d.eve; r.error = d.eve && s.indices.indexOf(r.i) >= 0 && r.bbit !== r.ab; return r; }) };
          bobRun = { bKey: s.bKey, nonce: d.nonce, eve: d.eve };
          updateLinkUI();
          logLine('Bob: measured ' + N + ' qubits; sifted ' + s.indices.length + '; sample errors ' + s.errors + '/' + s.sampleLength + '.', d.eve ? 'warn' : 'ok');
          send('qkd-bob', { bobBits: bobBits, bobBases: bobBases, n: N, nonce: d.nonce, eve: d.eve });
        }
        function onBobMessage(d) {
          if (role !== 'Alice') return;
          var aBits = (run && run.aliceBits) || d.bits || [];
          var aBases = (run && run.aliceBases) || d.bases || [];
          var s = sift(aBits, aBases, d.bobBits, d.bobBases);
          var abort = s.sampleLength > 0 && s.errors / s.sampleLength > THRESHOLD;
          lastTable = { n: N, rows: s.rows.map(function (r) { r.eve = d.eve; r.error = d.eve && s.indices.indexOf(r.i) >= 0 && r.bbit !== r.ab; return r; }) };
          updateLinkUI();
          siftedEl.textContent = String(s.indices.length);
          sampleEl.textContent = s.sampleLength ? (s.errors / s.sampleLength).toFixed(3) : '—';
          if (abort) {
            setStatus('Eve detected: sifted sample error ' + (s.errors / s.sampleLength).toFixed(3) + ' > ' + THRESHOLD.toFixed(2) + '. Link aborted; no key derived.', 'bad');
            logLine('Alice: sample mismatch ' + s.errors + '/' + s.sampleLength + ' — aborting. Eve was likely intercepting.', 'bad');
            send('qkd-result', { abort: true, reason: 'eve-sample', sifted: s.indices.length, sampleErrors: s.errors, sampleLength: s.sampleLength, nonce: d.nonce });
            return;
          }
          setStatus('Alice: sifting complete; deriving key locally…', 'warn');
          setKeyFrom(s.aKey, d.nonce, 'Alice').then(function () {
            send('qkd-result', { abort: false, sifted: s.indices.length, sampleErrors: s.errors, sampleLength: s.sampleLength, fingerprint: keyFingerprint, nonce: d.nonce });
            logLine('Alice: key fingerprint ' + short(keyFingerprint, 24) + ' sent to Bob for comparison.', 'ok');
          });
        }
        function onResult(d) {
          if (d.abort) {
            peerFingerprint = null;
            key = null; keyFingerprint = null;
            updateLinkUI();
            setStatus('Link aborted by the peer: ' + (d.reason || 'eavesdropping suspected') + '. No key.', 'bad');
            logLine('Peer reported abort: ' + (d.reason || 'unknown') + '.', 'bad');
            return;
          }
          if (role === 'Bob' && bobRun && !keyFingerprint) {
            setKeyFrom(bobRun.bKey, bobRun.nonce, 'Bob').then(function () {
              finishResult(d);
              send('qkd-result', { abort: false, fingerprint: keyFingerprint, nonce: bobRun ? bobRun.nonce : null });
            });
            return;
          }
          finishResult(d);
          if (role === 'Bob' && !d.abort && keyFingerprint) {
            // Complete the handshake: Alice derived her key and sent her
            // fingerprint; echo ours so Alice can close the match.
            send('qkd-result', { abort: false, fingerprint: keyFingerprint, nonce: bobRun ? bobRun.nonce : null });
          }
        }
        function finishResult(d) {
          peerFingerprint = d.fingerprint;
          updateLinkUI();
          if (keyFingerprint && d.fingerprint && keyFingerprint === d.fingerprint) {
            setStatus('Key established: both windows independently derived the same AES-256 key. Fingerprint match.', 'ok');
            logLine('Key fingerprints match: ' + short(d.fingerprint, 24) + '. Messages can be encrypted/decrypted.', 'ok');
          } else if (keyFingerprint) {
            setStatus('Key mismatch: local ' + short(keyFingerprint, 16) + ' vs peer ' + short(d.fingerprint, 16) + '. Abort.', 'bad');
            logLine('Key fingerprints differ — aborting.', 'bad');
          }
        }
        function onMessage(ev) {
          var d = ev && ev.data ? ev.data : ev;
          if (!d || typeof d !== 'object' || d.windowId === myId || d.linkId !== 'main') return;
          if (d.msgId) {
            if (seen[d.msgId]) return;
            seen[d.msgId] = 1;
            var keys = Object.keys(seen);
            if (keys.length > 300) delete seen[keys[0]];
          }
          if (d.type === 'qkd-alice') onAliceMessage(d);
          else if (d.type === 'qkd-bob') onBobMessage(d);
          else if (d.type === 'qkd-result') onResult(d);
          else if (d.type === 'qkd-announce') {
            var firstContact = !peerId || peerId !== d.windowId;
            if (d.windowId !== myId) peerId = d.windowId;
            peerRole = d.role || '';
            if (role === 'auto' && peerId) role = myId < peerId ? 'Alice' : 'Bob';
            updateLinkUI();
            // Answer once per newly seen peer; answering every announce made
            // two windows ping-pong forever.
            if (firstContact) send('qkd-announce', { role: roleText() });
          } else if (d.type === 'qkd-eve') {
            eveOn = !!d.eve;
            updateLinkUI();
            logLine('Eve toggled ' + (eveOn ? 'ON' : 'OFF') + ' by the peer.', eveOn ? 'warn' : 'ok');
          } else if (d.type === 'qkd-msg') {
            if (!key) { decryptEl.textContent = 'No key yet — cannot decrypt.'; return; }
            decrypt(d.iv, d.ct).then(function (text) {
              decryptEl.textContent = 'Decrypted: ' + text;
              logLine('Decrypted message from ' + (d.senderRole || 'peer') + ': ' + text, 'ok');
            }).catch(function (e) {
              decryptEl.textContent = 'Decryption failed: ' + (e && e.message ? e.message : 'wrong key or corrupted ciphertext');
              logLine('Decryption failed.', 'bad');
            });
          } else if (d.type === 'qkd-reset') {
            resetKey();
          }
        }
        function boot() {
          if (!channel && !window.QMSBus) {
            setStatus('No collaboration transport: BroadcastChannel is unavailable and the host relay is not loaded. Serve QMinSky over http(s).', 'bad');
            return;
          }
          if (window.QMSBus) {
            relay = window.QMSBus.create({
              room: 'qkd-link',
              onEvent: function (ev) { onMessage(ev); },
              onStatus: function (st, detail, bus) {
                if (st === 'live') {
                  logLine('Host relay live · room qkd-link · ' + ((bus && bus.label) || 'user'), 'ok');
                  send('qkd-announce', { role: roleText() });
                } else if (st === 'offline') {
                  logLine('Host relay offline: ' + detail, 'warn');
                }
                updateLinkUI();
              }
            });
          }
          window.addEventListener('message', onMessage);
          if (channel) channel.addEventListener('message', onMessage);
          // Auto-role: the smaller window id is Alice, the larger is Bob.
          // Both windows learn the peer from the announce handshake, so the
          // choice is asymmetric even when they start at the same time.
          setTimeout(function () {
            if (role === 'auto' && peerId) role = myId < peerId ? 'Alice' : 'Bob';
            updateLinkUI();
            send('qkd-announce', { role: roleText() });
            if (!peerId) setStatus('Waiting for a peer (another window, or a second browser in the relay room)…', 'warn');
          }, 1500);
          timers.push(setInterval(function () {
            if (role === 'auto' && peerId) role = myId < peerId ? 'Alice' : 'Bob';
            updateLinkUI();
            if (peerId && role === 'Alice') {
              if (!key && !lastTable) setStatus('Alice ready. Click Run link to start the BB84 exchange.', 'ok');
            } else if (peerId && role === 'Bob') {
              if (!key && !lastTable) setStatus('Bob ready. Waiting for Alice to start the link.', 'ok');
            } else setStatus('Waiting for a peer (another window or a second browser)…', 'warn');
          }, 1200));
          send('qkd-announce', { role: roleText() });
        }
        body.addEventListener('click', function (e) {
          var btn = e.target.closest('[data-act]');
          if (!btn) return;
          if (btn.dataset.act === 'peer') {
            if (typeof launch === 'function') launch('qkdlink', { force: true });
            else setStatus('Cannot open a peer window: launch() is unavailable.', 'bad');
          } else if (btn.dataset.act === 'run') startRun();
          else if (btn.dataset.act === 'eve') {
            eveOn = !eveOn;
            updateLinkUI();
            logLine('Eve toggled ' + (eveOn ? 'ON' : 'OFF') + '. Future links will intercept and re-send.', eveOn ? 'warn' : 'ok');
            send('qkd-eve', { eve: eveOn });
          } else if (btn.dataset.act === 'reset') {
            resetKey();
            send('qkd-reset', {});
          } else if (btn.dataset.act === 'send') sendMessage();
        });
        async function sendMessage() {
          if (!key) { setStatus('No key yet. Run a QKD link with Eve off first.', 'warn'); return; }
          var text = msgEl.value;
          if (!text) { setStatus('Type a message first.', 'warn'); return; }
          var enc = await encrypt(text);
          cipherEl.textContent = 'iv ' + short(enc.iv, 12) + ' · ct ' + short(enc.ct, 24) + '…';
          send('qkd-msg', { iv: enc.iv, ct: enc.ct, senderRole: role });
          decryptEl.textContent = 'Sent. Waiting for the peer to decrypt…';
          logLine('Encrypted ' + text.length + ' chars with AES-256-GCM and sent the IV/ciphertext.', 'local');
        }
        boot();
        updateLinkUI();
        logLine('QKD link ready. Window ' + short(myId, 8) + ' role ' + roleText() + '.', 'ok');
        this._timers = timers;
        this._channel = channel;
        this._relay = relay;
      },

      destroy: function () {
        if (this._timers) this._timers.forEach(clearInterval);
        if (this._channel) { try { this._channel.close(); } catch (e) {} }
        if (this._relay) { try { this._relay.close(); } catch (e) {} }
      }
    };
    return app;
  }

  window.makeQkdLinkApp = makeQkdLinkApp;
})();
