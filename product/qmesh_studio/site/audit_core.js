/* ================================================================
   QMinSky audit ledger — append-only, hash-chained receipts.

   Every receipt binds what happened: a command, a circuit run, a
   Vault write/repair/rotation, or an audit action itself.  Each entry
   hashes the canonical form of the previous entry plus its own body,
   so editing, reordering, dropping or replaying an entry breaks the
   chain.  Outputs may bind OS filesystem paths; the Auditor re-reads
   them and compares the SHA-256, which detects a file changed after
   the fact even when the receipt chain is intact.

   This is a browser-side evidence log, not a trusted timestamp authority.
   It protects against accidental/local tampering by the OS user; it does
   not defend against someone who can rewrite localStorage and the log
   together with a fresh chain.  The Auditor is a separate code path and
   the tamper drills show exactly what it catches.
   ================================================================ */
(function (root) {
  if (root.QMSAudit) return;

  var KEY = 'qminsky_audit_receipts_v1';
  var MAX = 2000;
  var GENESIS = '0'.repeat(64);
  var ENC = new TextEncoder();

  /* ---------- SHA-256 (sync, for receipts and chain checks) ---------- */
  function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

  var K = new Uint32Array([
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  ]);

  function sha256Hex(input) {
    var bytes = (typeof input === 'string') ? ENC.encode(input) : new Uint8Array(input);
    var len = bytes.length;
    var bitLen = len * 8;
    var padLen = (56 - ((len + 1) % 64) + 64) % 64;
    var total = len + 1 + padLen + 8;
    var msg = new Uint8Array(total);
    msg.set(bytes, 0);
    msg[len] = 0x80;
    var dv = new DataView(msg.buffer);
    dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000));
    dv.setUint32(total - 4, bitLen >>> 0);

    var H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,
      0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);

    for (var off = 0; off < total; off += 64) {
      var w = new Uint32Array(64);
      for (var i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (var i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3];
      var e = H[4], f = H[5], g = H[6], h = H[7];
      for (var i = 0; i < 64; i++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
      H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
      H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var hex = '';
    for (var i = 0; i < 8; i++) hex += H[i].toString(16).padStart(8, '0');
    return hex;
  }

  /* Deterministic JSON: object keys sorted, arrays in order. */
  function canonical(v) {
    if (v === undefined) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    var keys = Object.keys(v).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      parts.push(JSON.stringify(keys[i]) + ':' + canonical(v[keys[i]]));
    }
    return '{' + parts.join(',') + '}';
  }

  /* Drop undefined keys recursively so the stored JSON and the hashed body agree. */
  function clean(v) {
    if (v === undefined) return null;
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === 'object') {
      var out = {};
      Object.keys(v).forEach(function (k) {
        if (v[k] === undefined) return;
        out[k] = clean(v[k]);
      });
      return out;
    }
    return v;
  }

  function hashText(s) { return sha256Hex(ENC.encode(s)); }
  function hashBytes(b) { return sha256Hex(b); }

  function load() {
    try {
      var raw = root.localStorage.getItem(KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return null;
      return arr;
    } catch (e) {
      return null;
    }
  }

  function save(arr) {
    try {
      root.localStorage.setItem(KEY, JSON.stringify(arr));
      return true;
    } catch (e) {
      return false;
    }
  }

  function entryHash(e) {
    var body = {};
    var keys = Object.keys(e);
    for (var i = 0; i < keys.length; i++) if (keys[i] !== 'hash') body[keys[i]] = e[keys[i]];
    return sha256Hex('QMS1\n' + canonical(body));
  }

  function makeEntry(seq, action, meta, inputs, outputs, prev) {
    var body = {
      v: 1,
      seq: seq,
      ts: new Date().toISOString(),
      action: action,
      actor: (meta && meta.actor) || 'qminsky',
      process: (meta && meta.process) || 'qminsky',
      inputs: inputs || [],
      outputs: outputs || [],
      meta: meta || {},
      prev: prev
    };
    body = clean(body);
    body.hash = entryHash(body);
    return body;
  }

  function appendToLog(log, action, meta, inputs, outputs) {
    if (log.length >= MAX) return null;
    var e = makeEntry(log.length + 1, action, meta, inputs, outputs, log.length ? log[log.length - 1].hash : GENESIS);
    return log.concat([e]);
  }

  function verify(log, checkFiles, anchor, upto) {
  if (log === undefined) log = load();
  if (upto != null && Array.isArray(log) && upto < log.length) {
    var pref = verify(log.slice(0, upto), checkFiles, anchor, null);
    pref.totalCount = log.length;
    return pref;
  }
  if (log === null) return { ok: false, count: 0, error: 'audit log is corrupt or unreadable', errors: [] };
    if (!Array.isArray(log)) return { ok: false, count: 0, error: 'audit log is not an array', errors: [] };

    var errors = [];
    var prev = GENESIS;
    var chainOk = true;
    var fileOk = true;

    for (var i = 0; i < log.length; i++) {
      var e = log[i];
      if (!e || typeof e !== 'object') {
        errors.push({ seq: i + 1, action: '?', error: 'entry-not-object' });
        chainOk = false;
        continue;
      }
      if (e.seq !== i + 1) {
        errors.push({ seq: i + 1, action: e.action, error: 'seq-gap', expected: i + 1, actual: e.seq });
        chainOk = false;
      }
      if (e.prev !== prev) {
        errors.push({ seq: i + 1, action: e.action, error: 'prev-link', expected: prev, actual: e.prev });
        chainOk = false;
      }
      var got = entryHash(e);
      if (got !== e.hash) {
        errors.push({ seq: i + 1, action: e.action, error: 'hash-mismatch', expected: e.hash, actual: got });
        chainOk = false;
      }
      if (checkFiles && Array.isArray(e.outputs)) {
        for (var j = 0; j < e.outputs.length; j++) {
          var o = e.outputs[j];
          if (o && o.path && o.sha256) {
            var b = fileBinding(o.path);
            if (b.missing) {
              errors.push({ seq: i + 1, action: e.action, error: 'file-missing', path: o.path, expected: o.sha256, actual: null });
              fileOk = false;
            } else if (b.sha256 !== o.sha256) {
              errors.push({ seq: i + 1, action: e.action, error: 'file-modified', path: o.path, expected: o.sha256, actual: b.sha256 });
              fileOk = false;
            }
          }
        }
      }
      prev = e.hash;
    }

    var seqs = Object.create(null);
    var hashes = Object.create(null);
    for (var k = 0; k < log.length; k++) {
      var ee = log[k];
      if (!ee) continue;
      if (ee.seq in seqs) errors.push({ seq: ee.seq, action: ee.action, error: 'duplicate-seq' });
      else seqs[ee.seq] = 1;
      if (ee.hash in hashes) errors.push({ seq: ee.seq, action: ee.action, error: 'duplicate-hash' });
      else hashes[ee.hash] = 1;
    }

    if (anchor) {
      if (anchor.count != null && log.length !== anchor.count) {
        errors.push({ seq: log.length + 1, action: '<anchor>', error: 'log-truncated', expected: anchor.count, actual: log.length });
        chainOk = false;
      }
      if (anchor.head && log.length && log[log.length - 1].hash !== anchor.head) {
        errors.push({ seq: log.length + 1, action: '<anchor>', error: 'head-mismatch', expected: anchor.head, actual: log[log.length - 1].hash });
        chainOk = false;
      }
    }

    var first = errors.length ? errors[0] : null;
    return {
      ok: errors.length === 0,
      count: log.length,
      totalCount: log.length,
      chainOk: chainOk,
      fileOk: fileOk,
      errors: errors.slice(0, 50),
      errorCount: errors.length,
      firstError: first,
      last: log.length ? log[log.length - 1] : null
    };
  }

  function fileBinding(path) {
    if (typeof root.readFile !== 'function') return { path: path, missing: true };
    var text = root.readFile(path);
    if (text === null || text === undefined) return { path: path, missing: true };
    var bytes = ENC.encode(text);
    return { path: path, sha256: sha256Hex(bytes), bytes: bytes.length };
  }

  function append(action, meta, inputs, outputs) {
    var log = load();
    if (log === null) return { ok: false, error: 'audit log is corrupt; refusing to append' };
    var chain = verify(log, false);
    if (!chain.ok) return { ok: false, error: 'audit log is not intact; refusing to append: ' + (chain.firstError && chain.firstError.error) };
    if (log.length >= MAX) return { ok: false, error: 'audit log is full (' + MAX + ' receipts); clear or export it first' };
    var next = appendToLog(log, action, meta, inputs, outputs);
    if (!next) return { ok: false, error: 'audit log is full' };
    if (!save(next)) return { ok: false, error: 'audit log write failed (storage full or blocked)' };
    return { ok: true, receipt: next[next.length - 1], count: next.length };
  }

  function status() {
    var log = load();
    if (log === null) return { ok: false, error: 'audit log is corrupt or unreadable', count: 0 };
    var v = verify(log, false);
    return {
      ok: v.ok,
      count: log.length,
      max: MAX,
      seq: log.length ? log[log.length - 1].seq : 0,
      lastHash: log.length ? log[log.length - 1].hash.slice(0, 16) : null,
      lastAction: log.length ? log[log.length - 1].action : null,
      lastTs: log.length ? log[log.length - 1].ts : null,
      error: v.firstError || null,
      key: KEY
    };
  }

  function drill(kind) {
    kind = kind || 'edit-output';
    var log = load();
    if (log === null) return { ok: false, error: 'audit log is corrupt; cannot drill' };
    if (log.length === 0) return { ok: false, error: 'audit log is empty; run a few commands first' };

    if (kind === 'modify-file') {
      var path = '/tmp/audit_target.txt';
      try {
        root.writeFile(path, 'original\n');
        var withBind = appendToLog(log, 'drill.target', { note: 'file binding drill' }, [{ path: path }], [fileBinding(path)]);
        if (!withBind) return { ok: false, error: 'audit log full' };
        root.writeFile(path, 'tampered\n');
        var bad = verify(withBind, true);
        root.writeFile(path, 'original\n');
        var good = verify(withBind, true);
        return {
          kind: kind,
          detected: !bad.ok,
          breakAt: bad.firstError,
          expected: bad.firstError && bad.firstError.expected,
          actual: bad.firstError && bad.firstError.actual,
          restored: true,
          goodAfterRestore: good.ok,
          detail: 'The receipt chain is valid; the bound file changed, so the Auditor caught the artifact modification and passed again after restoration.'
        };
      } catch (e) {
        return { ok: false, error: 'modify-file drill failed: ' + (e && e.message ? e.message : e) };
      }
    }

    var clone = log.map(function (e) { return JSON.parse(JSON.stringify(e)); });

    if (kind === 'edit-output') {
      var target = -1;
      for (var i = clone.length - 1; i >= 0; i--) {
        if (clone[i].outputs && clone[i].outputs.length) { target = i; break; }
      }
      if (target < 0) return { ok: false, error: 'no receipt with an output to edit' };
      clone[target].outputs[0].sha256 = 'f'.repeat(64);
      var v1 = verify(clone, false);
      return {
        kind: kind,
        detected: !v1.ok,
        breakAt: v1.firstError,
        expected: v1.firstError && v1.firstError.expected,
        actual: v1.firstError && v1.firstError.actual,
        detail: 'Changed an output hash in receipt ' + (target + 1) + '; the recomputed entry hash no longer matches.'
      };
    }

    if (kind === 'edit-meta') {
      var t2 = clone.length - 1;
      clone[t2].action = 'edited-after-the-fact';
      var v2 = verify(clone, false);
      return {
        kind: kind,
        detected: !v2.ok,
        breakAt: v2.firstError,
        expected: v2.firstError && v2.firstError.expected,
        actual: v2.firstError && v2.firstError.actual,
        detail: 'Changed the action of receipt ' + (t2 + 1) + '; the chain hash no longer matches.'
      };
    }

    if (kind === 'drop-entry') {
      if (clone.length < 3) return { ok: false, error: 'need at least three receipts to drop one from the middle' };
      var idx = Math.floor(clone.length / 2);
      clone.splice(idx, 1);
      var v3 = verify(clone, false);
      return {
        kind: kind,
        detected: !v3.ok,
        breakAt: v3.firstError,
        expected: v3.firstError && v3.firstError.expected,
        actual: v3.firstError && v3.firstError.actual,
        detail: 'Removed receipt ' + (idx + 1) + ' from the middle; the following receipt no longer points at it.'
      };
    }

    if (kind === 'truncate') {
      if (clone.length < 2) return { ok: false, error: 'need at least two receipts to truncate' };
      var head = log[log.length - 1].hash;
      var count = log.length;
      clone.pop();
      var v5 = verify(clone, false, { count: count, head: head });
      return {
        kind: kind,
        detected: !v5.ok,
        breakAt: v5.firstError,
        expected: v5.firstError && v5.firstError.expected,
        actual: v5.firstError && v5.firstError.actual,
        detail: 'Dropped the last receipt and checked the clone against the live head/count anchor. A log alone cannot detect tail truncation; the anchor is the external pin (the mission report carries the final head).'
      };
    }

    if (kind === 'replay') {
      clone.push(JSON.parse(JSON.stringify(clone[clone.length - 1])));
      var v4 = verify(clone, false);
      return {
        kind: kind,
        detected: !v4.ok,
        breakAt: v4.firstError,
        expected: v4.firstError && v4.firstError.expected,
        actual: v4.firstError && v4.firstError.actual,
        detail: 'Appended a copy of the last receipt; the verifier rejects the duplicate sequence/hash.'
      };
    }

    return { ok: false, error: 'unknown drill: ' + kind + ' (try edit-output, edit-meta, drop-entry, replay, modify-file)' };
  }

  function exportJson() {
    var log = load();
    if (log === null) return null;
    return JSON.stringify({ key: KEY, count: log.length, entries: log }, null, 2);
  }

  root.QMSAudit = {
    key: KEY,
    max: MAX,
    append: append,
    verify: verify,
    status: status,
    drill: drill,
    exportJson: exportJson,
    clear: function () {
      try { root.localStorage.removeItem(KEY); return true; } catch (e) { return false; }
    },
    fileBinding: fileBinding,
    hashText: hashText,
    hashBytes: hashBytes,
    canonical: canonical
  };
})(typeof window !== 'undefined' ? window : globalThis);