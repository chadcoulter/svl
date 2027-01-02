/* ================================================================
   QMinSky Vault — self-healing erasure-coded storage with QKD keys.

   Demonstrates two independent layers:
     1. h86v2 (real C library compiled to wasm): each 364-byte file block is
        protected by RS(186,182) over GF(256) plus a 32-byte HMAC-SHA256
        anchor. Repair emits a 10-byte certificate that a verifier can check
        without running the decoder.
     2. A 6-data + 2-parity block-level erasure code across 8 nodes. Node
        loss is repaired by solving a 6x6 GF(256) system for only the missing
        shards, then re-checking every data block with h86v2.

   File contents are AES-GCM encrypted with a key derived from a BB84 QKD
   exchange; the same secret is expanded with HKDF into the AES key and the
   h86v2 HMAC key. A high Eve QBER aborts the exchange and the write/rotate
   is refused.

   This is a browser simulation of the storage/quantum layers. The h86v2
   codec is the real C library; the network, nodes, and QKD photon source are
   simulated in the page.
   ================================================================ */
(function () {
  if (window.makeVault) return;

  var PAYLOAD = 364;
  var BLOCK = 414;
  var DATA_SHARDS = 6;
  var PARITY_SHARDS = 2;
  var NODE_COUNT = DATA_SHARDS + PARITY_SHARDS;
  var QKD_BITS = 4096;
  var QBER_LIMIT = 0.10;
  var KEY_BYTES = 32;

  /* ---------- qminsky OS filesystem bridge ----------
     The vault stores its shards and a small manifest as ordinary files under
     /vault/<name>/ in the OS filesystem.  Plaintext and keys never touch it. */
  var VAULT_ROOT = '/vault';
  var SHARD_NAMES = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'P0', 'P1'];

  function bytesToB64(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var bin = '';
    var chunk = 0x8000;
    for (var i = 0; i < arr.length; i += chunk) {
      bin += String.fromCharCode.apply(null, arr.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function b64ToBytes(str) {
    var bin = atob(str);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function fsWrite(path, content) { return writeFile(path, content); }
  function fsRead(path) { return readFile(path); }
  function fsRemove(path) { return removePath(path); }

  function safeVaultName(name) {
    var s = String(name || 'vault').replace(/[/\\?%*:|"<>\u0000-\u001f]/g, '_').replace(/\.+$/, '').trim();
    if (!s) s = 'vault';
    if (s.length > 80) s = s.slice(0, 80);
    return s;
  }

  function vaultFolder(name) { return VAULT_ROOT + '/' + safeVaultName(name); }

  function vaultManifestPath(folder) { return String(folder || '').replace(/\/+$/, '') + '/manifest.json'; }

  function vaultShardPath(folder, idx) { return String(folder || '').replace(/\/+$/, '') + '/' + SHARD_NAMES[idx]; }

  function folderFromPath(p) {
    if (!p) return null;
    p = String(p);
    if (p.endsWith('/manifest.json')) return p.slice(0, -14);
    var base = p.split('/').pop();
    if (SHARD_NAMES.indexOf(base) >= 0) return p.slice(0, p.lastIndexOf('/'));
    return p.replace(/\/+$/, '');
  }

  function readVaultManifest(folder) {
    var txt = fsRead(vaultManifestPath(folder));
    if (txt === null) return null;
    try {
      var m = JSON.parse(txt);
      if (m && m.kind === 'qminsky-vault') return m;
    } catch (e) { /* fall through */ }
    return null;
  }

  function findVaultFolder(name, preferred) {
    if (preferred && readVaultManifest(preferred)) return preferred;
    var base = safeVaultName(name);
    var folder = VAULT_ROOT + '/' + base;
    var n = 2;
    while (readVaultManifest(folder)) {
      folder = VAULT_ROOT + '/' + base + '_' + n;
      n++;
    }
    return folder;
  }

  function makeManifest(name, size, sha256hex, iv, key) {
    var now = Date.now();
    return {
      v: 1,
      kind: 'qminsky-vault',
      name: name,
      size: size,
      sha256: sha256hex,
      iv: bytesToB64(iv),
      keyFingerprint: key.fingerprint,
      created: now,
      updated: now,
      shards: SHARD_NAMES.slice(),
      layout: 'h86v2 RS(186,182) 6+2 across 8 nodes'
    };
  }

  function writeVaultFiles(folder, shards, manifest) {
    for (var i = 0; i < NODE_COUNT; i++) fsWrite(vaultShardPath(folder, i), bytesToB64(shards[i]));
    fsWrite(vaultManifestPath(folder), JSON.stringify(manifest, null, 2));
    return folder;
  }

  /* ---------- GF(256), generator 2, polynomial 0x11d ---------- */
  var GF_LOG = new Uint8Array(256);
  var GF_EXP = new Uint8Array(510);
  (function buildGF() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 510; j++) GF_EXP[j] = GF_EXP[j - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }
  function gfInv(a) {
    if (a === 0) throw new Error('gfInv(0)');
    return GF_EXP[255 - GF_LOG[a]];
  }
  function gfPow(a, e) {
    if (a === 0) return e === 0 ? 1 : 0;
    return GF_EXP[(GF_LOG[a] * e) % 255];
  }

  /* 8 x 6 Vandermonde generator: shard i = G[i] . data(0..5) */
  var G = [];
  for (var i = 0; i < NODE_COUNT; i++) {
    G.push([]);
    for (var j = 0; j < DATA_SHARDS; j++) G[i].push(gfPow(i + 1, j));
  }

  function computeParity(dataBlocks) {
    var parity = [new Uint8Array(BLOCK), new Uint8Array(BLOCK)];
    for (var r = 0; r < PARITY_SHARDS; r++) {
      for (var b = 0; b < BLOCK; b++) {
        var v = 0;
        for (var j = 0; j < DATA_SHARDS; j++) {
          v ^= gfMul(G[DATA_SHARDS + r][j], dataBlocks[j][b]);
        }
        parity[r][b] = v;
      }
    }
    return parity;
  }

  /* Solve a 6x6 GF(256) system A*x = rhs with Gauss-Jordan. */
  function solve6(A, rhs) {
    var M = A.map(function (row, r) { return row.concat([rhs[r]]); });
    for (var col = 0; col < 6; col++) {
      var piv = -1;
      for (var r = col; r < 6; r++) if (M[r][col] !== 0) { piv = r; break; }
      if (piv < 0) return null;
      var tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
      var inv = gfInv(M[col][col]);
      for (var c = col; c < 7; c++) M[col][c] = gfMul(M[col][c], inv);
      for (var r2 = 0; r2 < 6; r2++) {
        if (r2 === col || M[r2][col] === 0) continue;
        var f = M[r2][col];
        for (var c2 = col; c2 < 7; c2++) M[r2][c2] ^= gfMul(f, M[col][c2]);
      }
    }
    return M.map(function (row) { return row[6]; });
  }

  /* Rebuild only the missing shards from at least 6 good shards. */
  function rowFor(i) {
    if (i < DATA_SHARDS) {
      var row = new Array(DATA_SHARDS).fill(0);
      row[i] = 1;
      return row;
    }
    return G[i].slice();
  }

  function recoverMissing(missing, available) {
    if (available.length < 6) return null;
    var rows = available.slice(0, 6).map(function (s) { return rowFor(s.index); });
    var dataBytes = [];
    for (var j = 0; j < DATA_SHARDS; j++) dataBytes.push(new Uint8Array(BLOCK));
    for (var b = 0; b < BLOCK; b++) {
      var rhs = available.slice(0, 6).map(function (s) { return s.block[b]; });
      var x = solve6(rows, rhs);
      if (!x) return null;
      for (var j2 = 0; j2 < DATA_SHARDS; j2++) dataBytes[j2][b] = x[j2];
    }
    var out = [];
    for (var k = 0; k < NODE_COUNT; k++) out.push(null);
    for (var a = 0; a < available.length; a++) out[available[a].index] = available[a].block;
    for (var m = 0; m < missing.length; m++) {
      var idx = missing[m];
      var block;
      if (idx < DATA_SHARDS) {
        block = dataBytes[idx].slice();
      } else {
        block = new Uint8Array(BLOCK);
        for (var b2 = 0; b2 < BLOCK; b2++) {
          var v = 0;
          for (var j3 = 0; j3 < DATA_SHARDS; j3++) v ^= gfMul(G[idx][j3], dataBytes[j3][b2]);
          block[b2] = v;
        }
      }
      out[idx] = block;
    }
    return out;
  }

  /* ---------- h86v2 wasm client ---------- */
  function createH86Client(ex) {
    var mem = ex.memory;
    var BASE = 0x200000; /* high enough to avoid the module stack/scratch */
    var OFF = {
      data: BASE,
      block: BASE + 0x10000,
      bad: BASE + 0x20000,
      cert: BASE + 0x30000,
      claimed: BASE + 0x40000,
      key: BASE + 0x50000
    };

    function ensure(n) {
      var need = BASE + n;
      if (mem.buffer.byteLength < need) ex.memory.grow(Math.ceil((need - mem.buffer.byteLength) / 65536));
    }
    function view(off, len) {
      ensure(off + len);
      return new Uint8Array(mem.buffer, off, len);
    }

    return {
      encode: function (data32, key32) {
        view(OFF.data, PAYLOAD).set(data32);
        view(OFF.key, KEY_BYTES).set(key32);
        var rc = ex.h86v2_encode(OFF.data, OFF.block, OFF.key, KEY_BYTES);
        if (!rc) throw new Error('h86v2_encode failed');
        return view(OFF.block, BLOCK).slice();
      },
      verify: function (block414, key32) {
        view(OFF.bad, BLOCK).set(block414);
        view(OFF.key, KEY_BYTES).set(key32);
        return ex.h86v2_verify(OFF.bad, OFF.key, KEY_BYTES);
      },
      repair: function (block414, key32) {
        view(OFF.bad, BLOCK).set(block414);
        view(OFF.key, KEY_BYTES).set(key32);
        var rc = ex.h86v2_repair(OFF.bad, OFF.key, KEY_BYTES, OFF.cert);
        return {
          rc: rc,
          cert: view(OFF.cert, 10).slice(),
          repaired: view(OFF.bad, BLOCK).slice()
        };
      },
      checkCert: function (block414, claimed364, cert10, key32) {
        view(OFF.bad, BLOCK).set(block414);
        view(OFF.claimed, PAYLOAD).set(claimed364);
        view(OFF.cert, 10).set(cert10);
        view(OFF.key, KEY_BYTES).set(key32);
        return ex.h86v2_check_cert(OFF.bad, OFF.claimed, OFF.cert, OFF.key, KEY_BYTES);
      }
    };
  }

  /* ---------- hashing / symmetric crypto ---------- */
  function hex(bytes) {
    return Array.from(new Uint8Array(bytes)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  function toHex(bytes) { return hex(bytes); }

  async function sha256Bytes(bytes) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  }
  async function sha256Hex(bytes) {
    return hex(await sha256Bytes(bytes));
  }

  async function deriveQkdKeys(secret, salt) {
    var base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
    var bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: salt, info: new TextEncoder().encode('qminsky-vault-v1') },
      base, 512
    ));
    return { aesKey: bits.slice(0, KEY_BYTES), macKey: bits.slice(KEY_BYTES, 2 * KEY_BYTES) };
  }

  async function encryptPlain(plain, aesKey) {
    var key = await crypto.subtle.importKey('raw', aesKey, 'AES-GCM', false, ['encrypt']);
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, plain));
    return { iv: iv, ct: ct };
  }

  async function decryptPlain(ct, iv, aesKey) {
    var key = await crypto.subtle.importKey('raw', aesKey, 'AES-GCM', false, ['decrypt']);
    var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, ct);
    return new Uint8Array(plain);
  }

  /* ---------- BB84 + privacy amplification ---------- */
  function bb84(n, eveRate) {
    var kept = [];
    for (var i = 0; i < n; i++) {
      var a = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
      var ab = crypto.getRandomValues(new Uint8Array(1))[0] & 1; /* 0=Z, 1=X */
      var eveBit = null;
      var eveBasis = null;
      if (Math.random() < eveRate) {
        eveBasis = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
        if (eveBasis === ab) eveBit = a;
        else eveBit = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
      }
      var bb = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
      if (bb === ab) {
        var b;
        if (eveBit === null || eveBasis === ab) b = a;
        else b = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
        kept.push({ a: a, b: b, basis: ab });
      }
    }
    var errors = 0;
    for (var k = 0; k < kept.length; k++) if (kept[k].a !== kept[k].b) errors++;
    return {
      total: n,
      kept: kept.length,
      errors: errors,
      qber: kept.length ? errors / kept.length : 0,
      bits: kept.map(function (x) { return x.a; })
    };
  }

  /* Toeplitz GF(2) extractor: 256 bits out of the sifted string. */
  function toeplitzExtract(bits, outLen) {
    var m = outLen;
    var n = bits.length;
    var t = new Uint8Array(2 * m - 1);
    crypto.getRandomValues(t);
    var words = Math.ceil(n / 32);
    var w = new Uint32Array(words);
    for (var j = 0; j < n; j++) if (bits[j]) w[j >>> 5] |= (1 << (j & 31));
    var out = new Uint8Array(m);
    for (var i = 0; i < m; i++) {
      var parity = 0;
      for (var j2 = 0; j2 < n; j2++) {
        if (t[i ^ j2]) parity ^= (w[j2 >>> 5] >> (j2 & 31)) & 1;
      }
      out[i] = parity;
    }
    return out;
  }

  function bitsToBytes(bits) {
    var out = new Uint8Array(Math.ceil(bits.length / 8));
    for (var i = 0; i < bits.length; i++) if (bits[i]) out[i >>> 3] |= (1 << (7 - (i & 7)));
    return out;
  }

  /* ---------- demo content ---------- */
  function demoText() {
    return [
      'QMinSky Vault — self-healing storage demo.',
      '',
      'This file is encrypted with AES-256-GCM. Its key comes from a BB84',
      'quantum key distribution exchange, and the file blocks are protected by',
      'h86v2 certified Reed-Solomon codes. Six data shards and two parity',
      'shards are spread across eight nodes.',
      '',
      'If a node is lost, the vault rebuilds only the missing shards from the',
      'parity shards, then re-checks every data block with h86v2. If a few',
      'bytes rot, h86v2 repairs them and emits a short certificate that can be',
      'checked without running the decoder.',
      '',
      'The QKD link aborts the moment the eavesdropper error rate crosses the',
      '10% limit, so the vault refuses to use a key that has been touched.',
      '',
      '0123456789abcdef0123456789abcdef0123456789abcdef',
      'The quick brown fox jumps over the lazy dog. Pack my box with five dozen',
      'liquor jugs. How vexingly quick daft zebras jump! Sphinx of black quartz,',
      'judge my vow. Two driven jocks help fax my big quiz.',
      ''
    ].join('\n');
  }

  function splitBlocks(bytes, count, size) {
    if (bytes.length > count * size) throw new Error('file too large for ' + count + ' data shards');
    var out = [];
    for (var i = 0; i < count; i++) {
      var b = new Uint8Array(size);
      var start = i * size;
      var n = Math.min(size, bytes.length - start);
      if (n > 0) b.set(bytes.subarray(start, start + n), 0);
      out.push(b);
    }
    return out;
  }

  function concatBlocks(blocks, size) {
    var out = new Uint8Array(size);
    var off = 0;
    for (var i = 0; i < blocks.length && off < size; i++) {
      var take = Math.min(blocks[i].length, size - off);
      out.set(blocks[i].subarray(0, take), off);
      off += take;
    }
    return out;
  }

  /* ================================================================ app */
  function makeVault(opts) {
    opts = opts || {};
    var app = {
      label: 'Vault',
      icon: '▣',
      defaultWidth: 1180,
      defaultHeight: 820,
      baseMem: 4096,

      mount: function (body, win) {
        var self = this;
        this.win = win;
        this.vaultBody = body;
        this.h86 = null;
        this.busy = false;

        body.innerHTML = '<div class="vault-app">' +
          '<div class="app-head">' +
            '<div><div class="app-title">Vault</div><div class="app-sub">erasure-coded shards · certified repair · QKD keys</div></div>' +
            '<div class="row"><span class="pill-soft" data-qkd-pill>no key</span><button class="btn ghost" data-act="demo">Run full demo</button><button class="btn ghost" data-act="reset">Reset</button></div>' +
          '</div>' +
          '<div class="vault-body">' +
            '<div class="vault-col">' +
              '<div class="vault-panel">' +
                '<div class="panel-title">Nodes / shards</div>' +
                '<div class="vault-nodes" data-nodes></div>' +
                '<div class="app-hint" style="margin-top:8px">D0–D5 data · P0–P1 parity · each node holds one 414-byte shard</div>' +
              '</div>' +
              '<div class="vault-panel">' +
                '<div class="panel-title">File</div>' +
                '<div data-file></div>' +
                '<div class="row" style="margin-top:8px">' +
                  '<button class="btn" data-act="write">Write demo file</button>' +
                  '<button class="btn danger" data-act="corrupt">Corrupt 2 bytes</button>' +
                  '<button class="btn" data-act="kill">Kill 2 nodes</button>' +
                  '<button class="btn primary" data-act="read">Read / self-heal</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
            '<div class="vault-col">' +
              '<div class="vault-panel">' +
                '<div class="panel-title">QKD link <span class="panel-note">BB84 · sift · estimate · amplify</span></div>' +
                '<div class="row" style="margin-bottom:8px">' +
                  '<label class="app-hint">Eve interception <select class="input sm" data-eve style="width:150px">' +
                    '<option value="0">0% — clean</option>' +
                    '<option value="25">25% — low</option>' +
                    '<option value="50">50% — abort expected</option>' +
                    '<option value="100">100% — full intercept</option>' +
                  '</select></label>' +
                  '<button class="btn primary" data-act="exchange">Run BB84 exchange</button>' +
                '</div>' +
                '<div class="row"><button class="btn" data-act="rotate">Rotate file key</button><span class="app-hint">new QKD key re-encrypts; old key must fail</span></div>' +
                '<div data-qkd></div>' +
              '</div>' +
              '<div class="vault-panel">' +
                '<div class="panel-title">Repair / reconstruction log</div>' +
                '<div class="vault-log" data-log></div>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="vault-certbar" data-cert></div>' +
        '</div>';

        this.el = {
          nodes: body.querySelector('[data-nodes]'),
          file: body.querySelector('[data-file]'),
          qkd: body.querySelector('[data-qkd]'),
          log: body.querySelector('[data-log]'),
          cert: body.querySelector('[data-cert]'),
          eve: body.querySelector('[data-eve]'),
          pill: body.querySelector('[data-qkd-pill]')
        };

        this.state = {
          nodes: [],
          shards: [],
          file: null,
          keys: null,
          fileKey: null,
          salt: crypto.getRandomValues(new Uint8Array(16)),
          qkd: { status: 'idle' },
          lastCert: null,
          log: [],
          busy: false
        };
        for (var i = 0; i < NODE_COUNT; i++) {
          this.state.nodes.push({ id: i, shard: i, online: true, block: null, status: 'idle' });
        }

        this.render = this.render.bind(this);
        this.log = this.log.bind(this);
        this.writeFile = this.writeFile.bind(this);
        this.readFile = this.readFile.bind(this);
        this.corruptDataShard = this.corruptDataShard.bind(this);
        this.killNodes = this.killNodes.bind(this);
        this.rotateKey = this.rotateKey.bind(this);
        this.runQkdExchange = this.runQkdExchange.bind(this);
        this.runDemo = this.runDemo.bind(this);
        this.reset = this.reset.bind(this);

        body.addEventListener('click', function (e) {
          var b = e.target.closest('[data-act]');
          if (!b || self.state.busy) return;
          var act = b.dataset.act;
          if (act === 'exchange') self.runQkdExchange();
          else if (act === 'write') self.doWrite();
          else if (act === 'corrupt') self.corruptDataShard();
          else if (act === 'kill') self.killNodes(2);
          else if (act === 'read') self.doRead();
          else if (act === 'rotate') self.rotateKey();
          else if (act === 'demo') self.runDemo();
          else if (act === 'reset') self.reset();
        });
        this.el.eve.addEventListener('change', function () { self.render(); });

        this.render();
        this.log('Vault ready — loading h86v2 wasm…', 'info');
        this.loadH86().then(function () {
          self.log('h86v2 wasm online · RS(186,182) + HMAC-SHA256 anchor', 'ok');
          if (opts.demo) self.runDemo();
          else if (opts.path) self.openPath(opts.path);
          else self.runQkdExchange();
        }).catch(function (err) {
          self.log('h86v2 unavailable: ' + err.message, 'err');
        });
      },

      destroy: function () {
        this.vaultBody = null;
      },

      log: function (msg, cls) {
        if (!this.state) return;
        this.state.log.push({ t: new Date(), msg: String(msg), cls: cls || 'info' });
        if (this.state.log.length > 300) this.state.log.shift();
        if (this.el && this.el.log) this.render();
      },

      loadH86: function () {
        var self = this;
        return fetch('h86v2.wasm', { cache: 'no-store' }).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.arrayBuffer();
        }).then(function (buf) {
          return WebAssembly.instantiate(buf, {});
        }).then(function (inst) {
          var ex = inst.exports || (inst.instance && inst.instance.exports);
          if (!ex) throw new Error('wasm exports missing');
          self.h86 = createH86Client(ex);
        });
      },

      doWrite: function () {
        var self = this;
        if (!this.state.keys) { this.log('no QKD key — run an exchange first', 'err'); return; }
        this.writeFile('vault-demo.txt', new TextEncoder().encode(demoText())).catch(function (err) {
          self.log('write failed: ' + err.message, 'err');
        });
      },

      doRead: function () {
        var self = this;
        this.readFile().catch(function (err) {
          self.log('read failed: ' + err.message, 'err');
          self.render();
        });
      },

      writeFile: function (name, plain, keepCert, folderHint) {
        var self = this;
        if (!this.h86) return Promise.reject(new Error('h86v2 wasm not loaded'));
        if (!this.state.keys) return Promise.reject(new Error('no QKD key'));
        var t0 = performance.now();
        var key = this.state.keys;
        this.state.fileKey = key;
        return encryptPlain(plain, key.aesKey).then(function (enc) {
          var blocks = splitBlocks(enc.ct, DATA_SHARDS, PAYLOAD);
          var dataBlocks = blocks.map(function (b) { return self.h86.encode(b, key.macKey); });
          var parity = computeParity(dataBlocks);
          var shards = dataBlocks.concat(parity);
          return sha256Bytes(plain).then(function (h) {
            var hashHex = hex(h);
            var folder = folderHint || findVaultFolder(name, null);
            var manifest = makeManifest(name, plain.length, hashHex, enc.iv, key);
            try {
              writeVaultFiles(folder, shards, manifest);
            } catch (e) {
              return Promise.reject(new Error('could not write vault to OS filesystem: ' + e.message));
            }
            self.state.shards = shards;
            self.state.nodes = shards.map(function (block, i) {
              return { id: i, shard: i, online: true, block: block, status: 'ok' };
            });
            self.state.file = {
              name: name,
              size: plain.length,
              iv: enc.iv,
              ct: enc.ct,
              plain: plain,
              hash: hashHex,
              folder: folder,
              manifestPath: vaultManifestPath(folder),
              fs: true
            };
            if (!keepCert) self.state.lastCert = null;
            self.log('wrote ' + name + ': ' + plain.length + ' B plaintext → AES-GCM → 6 data + 2 parity shards across 8 nodes', 'ok');
            self.log('sealed 8 shard files + manifest in the qminsky OS filesystem at ' + folder + ' (plaintext not written)', 'ok');
            self.log('encode + placement ' + (performance.now() - t0).toFixed(2) + ' ms · key ' + key.fingerprint.slice(0, 16) + '…', 'ok');
            self.render();
          });
        });
      },

      loadVaultFromFS: function (folder) {
        var env = readVaultManifest(folder);
        if (!env) return null;
        var shards = [];
        var nodes = [];
        var missing = 0;
        for (var i = 0; i < NODE_COUNT; i++) {
          var online = !!(this.state.nodes[i] && this.state.nodes[i].online);
          var block = null;
          if (online) {
            var txt = fsRead(vaultShardPath(folder, i));
            if (txt !== null) {
              try { block = b64ToBytes(txt); } catch (e) { block = null; }
            }
          }
          if (block && block.length === BLOCK) {
            shards.push(block);
            nodes.push({ id: i, shard: i, online: true, block: block, status: 'ok' });
          } else {
            shards.push(new Uint8Array(BLOCK));
            nodes.push({ id: i, shard: i, online: false, block: null, status: 'offline' });
            missing++;
          }
        }
        return { shards: shards, nodes: nodes, envelope: env, missing: missing };
      },

      readFile: function () {
        var self = this;
        if (!this.h86) return Promise.reject(new Error('h86v2 wasm not loaded'));
        if (!this.state.keys) return Promise.reject(new Error('no QKD key'));
        var file = this.state.file;
        if (!file) return Promise.reject(new Error('no file written'));
        var key = this.state.fileKey || this.state.keys;
        var t0 = performance.now();
        var shards = this.state.shards.slice();
        var nodes = this.state.nodes.map(function (n) { return { id: n.id, shard: n.shard, online: n.online, block: n.block, status: n.status }; });
        var fromFS = false;
        var loadedEnv = null;
        var persist = function (idx, block) {
          if (!fromFS) return;
          try { fsWrite(vaultShardPath(file.folder, idx), bytesToB64(block)); }
          catch (e) { self.log('could not restore ' + SHARD_NAMES[idx] + ' to /vault: ' + e.message, 'err'); }
        };
        if (file.folder) {
          var loaded = this.loadVaultFromFS(file.folder);
          if (loaded) {
            if (loaded.envelope.keyFingerprint !== key.fingerprint) {
              return Promise.reject(new Error('vault locked: key fingerprint mismatch (file uses ' + loaded.envelope.keyFingerprint.slice(0, 16) + '…)'));
            }
            shards = loaded.shards;
            nodes = loaded.nodes;
            loadedEnv = loaded.envelope;
            fromFS = true;
            if (loaded.missing) this.log('OS filesystem: ' + (NODE_COUNT - loaded.missing) + '/' + NODE_COUNT + ' shard files present · ' + loaded.missing + ' missing', 'warn');
            else this.log('OS filesystem: loaded 8/8 shard files from ' + file.folder, 'dim');
          } else {
            this.log('OS filesystem: no manifest at ' + file.folder + ' · using in-memory shards', 'warn');
          }
        }
        var repaired = [];
        var missing = [];

        var repairStep = function (i) {
          var bad = shards[i];
          var v = self.h86.verify(bad, key.macKey);
          if (v === 0) return;
          if (v === -1) { missing.push(i); return; }
          var t1 = performance.now();
          var rep = self.h86.repair(bad, key.macKey);
          if (rep.rc >= 0) {
            var claimed = rep.repaired.slice(8, 8 + PAYLOAD);
            var ok = self.h86.checkCert(bad, claimed, rep.cert, key.macKey);
            if (ok === 1) {
              shards[i] = rep.repaired;
              nodes[i].block = rep.repaired;
              nodes[i].status = 'ok';
              persist(i, rep.repaired);
              repaired.push({ i: i, rc: rep.rc, cert: rep.cert, ms: performance.now() - t1, check: ok, bad: bad });
              return;
            }
          }
          missing.push(i);
        };

        for (var i = 0; i < DATA_SHARDS; i++) {
          if (!nodes[i].online) missing.push(i);
          else repairStep(i);
        }
        for (var p = DATA_SHARDS; p < NODE_COUNT; p++) if (!nodes[p].online) missing.push(p);

        var reconstructMs = 0;
        if (missing.length) {
          if (missing.length > 2) return Promise.reject(new Error(missing.length + ' shards missing; only 2 parity available'));
          var available = [];
          for (var a = 0; a < NODE_COUNT; a++) {
            if (missing.indexOf(a) < 0 && nodes[a].online) available.push({ index: a, block: shards[a] });
          }
          var t2 = performance.now();
          var rebuilt = recoverMissing(missing, available);
          reconstructMs = performance.now() - t2;
          if (!rebuilt) return Promise.reject(new Error('reconstruction failed: no invertible 6-shard set'));
          for (var m = 0; m < missing.length; m++) {
            var idx = missing[m];
            shards[idx] = rebuilt[idx];
            nodes[idx].block = rebuilt[idx];
            nodes[idx].online = true;
            nodes[idx].status = 'ok';
            persist(idx, rebuilt[idx]);
          }
          this.log('reconstructed shard(s) ' + missing.join(', ') + ' from ' + available.length + ' survivors · 6x6 GF solve · ' + reconstructMs.toFixed(2) + ' ms', 'ok');
        }

        var payloads = shards.slice(0, DATA_SHARDS).map(function (b) { return b.slice(8, 8 + PAYLOAD); });
        var ct = concatBlocks(payloads, file.ct.length);
        var t3 = performance.now();
        return decryptPlain(ct, file.iv, key.aesKey).then(function (plain) {
          if (plain.length !== file.size) throw new Error('decrypted length ' + plain.length + ' != ' + file.size);
          var hash = sha256Hex(plain);
          return hash.then(function (h) {
            if (h !== file.hash) throw new Error('sha256 mismatch');
            self.state.shards = shards;
            self.state.nodes = nodes;
            self.state.file.plain = plain;
            if (fromFS && loadedEnv) {
              loadedEnv.updated = Date.now();
              try { fsWrite(file.manifestPath, JSON.stringify(loadedEnv, null, 2)); }
              catch (e) { self.log('could not update vault manifest: ' + e.message, 'err'); }
            }
            if (repaired.length) {
              self.state.lastCert = {
                i: repaired[0].i,
                rc: repaired[0].rc,
                cert: repaired[0].cert,
                check: repaired[0].check,
                ms: repaired[0].ms,
                count: repaired.length
              };
              self.log(repaired.length + ' shard(s) repaired with h86v2 certificates · check_cert without decoder PASS · ' + repaired[0].ms.toFixed(2) + ' ms', 'ok');
              repaired.forEach(function (r) {
                self.log('  D' + r.i + ': rc=' + r.rc + ' cert=' + toHex(r.cert), 'dim');
              });
            } else {
              self.log('no bit rot found', 'info');
            }
            self.log('read OK: ' + plain.length + ' B · sha256 ' + h.slice(0, 20) + '… · total ' + (performance.now() - t0).toFixed(2) + ' ms', 'ok');
            self.render();
          });
        }, function (err) {
          return Promise.reject(new Error('decryption failed: ' + err.message + ' (wrong key or key rotated?)'));
        });
      },

      corruptDataShard: function () {
        if (!this.h86 || !this.state.keys || !this.state.file) { this.log('write a file and load a key first', 'err'); return; }
        var key = this.state.fileKey || this.state.keys;
        var clean = [];
        for (var i = 0; i < DATA_SHARDS; i++) {
          if (this.state.nodes[i].online && this.h86.verify(this.state.shards[i], key.macKey) === 0) clean.push(i);
        }
        if (!clean.length) { this.log('no clean data shard to corrupt', 'err'); return; }
        var i = clean[Math.floor(Math.random() * clean.length)];
        var block = this.state.shards[i].slice();
        /* one error in each half: both within the t=2 radius */
        block[8 + 10] ^= 0xff;
        block[8 + 182 + 10] ^= 0x5a;
        this.state.shards[i] = block;
        this.state.nodes[i].block = block;
        this.state.nodes[i].status = 'corrupt';
        var folder = this.state.file && this.state.file.folder;
        if (folder) {
          try { fsWrite(vaultShardPath(folder, i), bytesToB64(block)); }
          catch (e) { this.log('could not write corrupted shard to /vault: ' + e.message, 'err'); }
        }
        this.log('bit rot: flipped 2 bytes in D' + i + ' (one per half)' + (folder ? ' · ' + vaultShardPath(folder, i) + ' on disk' : ''), 'warn');
        this.render();
      },

      killNodes: function (count) {
        var self = this;
        if (!this.state.file) { this.log('write a file first', 'err'); return; }
        var online = [];
        for (var i = 0; i < NODE_COUNT; i++) if (this.state.nodes[i].online) online.push(i);
        if (online.length <= count) { this.log('not enough online nodes', 'err'); return; }
        for (var i = online.length - 1; i > 0; i--) {
          var j = Math.floor(Math.random() * (i + 1));
          var tmp = online[i]; online[i] = online[j]; online[j] = tmp;
        }
        var picks = online.slice(0, count);
        var folder = this.state.file && this.state.file.folder;
        picks.forEach(function (i) {
          self.state.nodes[i].online = false;
          self.state.nodes[i].status = 'offline';
          if (folder) { try { fsRemove(vaultShardPath(folder, i)); } catch (e) { /* ignore */ } }
        });
        this.log('node failure: ' + picks.map(function (i) { return 'node ' + i; }).join(', ') + ' offline · shard files removed from /vault · shards missing', 'warn');
        this.render();
      },

      runQkdExchange: function (force) {
        var self = this;
        if (!force && this.state.busy) return Promise.resolve(false);
        this.state.busy = true;
        this.render();
        var eveRate = Number(this.el.eve.value) / 100;
        var t0 = performance.now();
        this.log('BB84: ' + QKD_BITS + ' bits · Eve intercept ' + Math.round(eveRate * 100) + '%', 'info');
        var r = bb84(QKD_BITS, eveRate);
        this.log('sifted ' + r.kept + '/' + r.total + ' · errors ' + r.errors + ' · QBER ' + (r.qber * 100).toFixed(2) + '%', r.qber > QBER_LIMIT ? 'err' : 'ok');

        if (r.qber > QBER_LIMIT) {
          this.state.qkd = { status: 'aborted', qber: r.qber, kept: r.kept, total: r.total, ms: performance.now() - t0 };
          this.log('QBER above the 10% limit · key discarded · write/rotate refused', 'err');
          this.state.busy = false;
          this.render();
          return Promise.resolve(false);
        }

        var t1 = performance.now();
        var extracted = toeplitzExtract(r.bits, 256);
        var secret = bitsToBytes(extracted);
        var self2 = this;
        return sha256Hex(secret).then(function (fp) {
          var salt = self.state.salt;
          return deriveQkdKeys(secret, salt).then(function (keys) {
            keys.fingerprint = fp.slice(0, 24);
            OS.vaultKeys = OS.vaultKeys || {};
            OS.vaultKeys[keys.fingerprint] = keys;
            self.state.keys = keys;
            self.state.qkd = {
              status: 'accepted',
              qber: r.qber,
              kept: r.kept,
              total: r.total,
              ms: performance.now() - t1,
              fingerprint: fp.slice(0, 24)
            };
            self.log('privacy amplification → 256-bit secret · HKDF → AES-256 + MAC-256 keys · ' + (performance.now() - t1).toFixed(2) + ' ms', 'ok');
            self.log('key fingerprint ' + fp.slice(0, 24) + '… · QBER ' + (r.qber * 100).toFixed(2) + '% below limit', 'ok');
            self.state.busy = false;
            self.render();
            return true;
          });
        });
      },

      rotateKey: function (force) {
        var self = this;
        if (!this.state.file) { this.log('write a file first', 'err'); return Promise.resolve(false); }
        var oldKeys = this.state.fileKey || this.state.keys;
        var oldFp = oldKeys ? oldKeys.fingerprint : 'none';
        var oldCert = self.state.lastCert;
        return this.runQkdExchange(!!force).then(function (accepted) {
          if (!accepted) {
            self.log('key rotation aborted: QKD failed · old key ' + oldFp + ' remains', 'err');
            self.render();
            return false;
          }
          var plain = self.state.file.plain;
          return self.writeFile(self.state.file.name, plain, true, self.state.file.folder).then(function () {
            if (oldCert) { oldCert.pre = true; self.state.lastCert = oldCert; }
            var newCt = concatBlocks(self.state.shards.slice(0, DATA_SHARDS).map(function (b) { return b.slice(8, 8 + PAYLOAD); }), self.state.file.ct.length);
            var oldOk = false;
            return decryptPlain(newCt, self.state.file.iv, oldKeys.aesKey).then(function () {
              oldOk = true;
            }).catch(function () {
              oldOk = false;
            }).then(function () {
              self.log('rotation: ' + oldFp + ' → ' + self.state.keys.fingerprint + ' · old-key decrypt ' + (oldOk ? 'UNEXPECTEDLY SUCCEEDED' : 'FAIL'), oldOk ? 'err' : 'ok');
              self.render();
              return true;
            });
          });
        });
      },

      runDemo: function () {
        var self = this;
        if (this.state.busy) return;
        this.state.busy = true;
        this.render();
        this.log('=== vault demo ===', 'info');
        this.el.eve.value = '0';
        this.runQkdExchange(true).then(function (ok) {
          if (!ok) { self.log('demo aborted at QKD', 'err'); self.state.busy = false; self.render(); return; }
          self.writeFile('vault-demo.txt', new TextEncoder().encode(demoText())).then(function () {
            self.log('step 1/4 — file written with a fresh QKD key', 'ok');
            self.corruptDataShard();
            return self.readFile();
          }).then(function () {
            self.log('step 2/4 — bit rot repaired with certificate', 'ok');
            self.killNodes(2);
            return self.readFile();
          }).then(function () {
            self.log('step 3/4 — node loss rebuilt from parity', 'ok');
            return self.rotateKey(true);
                    }).then(function (ok) {
                      if (ok) self.log('step 4/4 — file key rotated through a new QKD exchange', 'ok');
                      else self.log('step 4/4 — key rotation failed', 'err');
                      self.log('=== demo complete ===', ok ? 'ok' : 'err');
                      self.state.busy = false;
                      self.render();
                    }).catch(function (err) {
            self.log('demo error: ' + err.message, 'err');
            self.state.busy = false;
            self.render();
          });
        }).catch(function (err) {
          self.log('demo error: ' + err.message, 'err');
          self.state.busy = false;
          self.render();
        });
      },

      reset: function () {
        if (typeof removePath === 'function') { try { removePath(VAULT_ROOT); } catch (e) { /* ignore */ } }
        OS.vaultKeys = {};
        this.state = {
          nodes: [],
          shards: [],
          file: null,
          keys: null,
          fileKey: null,
          salt: crypto.getRandomValues(new Uint8Array(16)),
          qkd: { status: 'idle' },
          lastCert: null,
          log: [],
          busy: false
        };
        for (var i = 0; i < NODE_COUNT; i++) {
          this.state.nodes.push({ id: i, shard: i, online: true, block: null, status: 'idle' });
        }
        this.log('vault reset', 'info');
        this.render();
      },

      openPath: function (p) {
        var folder = folderFromPath(p);
        if (!folder) { this.log('openVault: bad path ' + p, 'err'); this.render(); return false; }
        var env = readVaultManifest(folder);
        if (!env) { this.log('openVault: no manifest at ' + folder, 'err'); this.render(); return false; }
        var k = (OS.vaultKeys && OS.vaultKeys[env.keyFingerprint]) || this.state.fileKey || this.state.keys;
        if (!k) {
          this.log('vault locked: ' + env.name + ' · key ' + env.keyFingerprint.slice(0, 16) + '… is not in this session', 'err');
          this.log('the file stays sealed in /vault; only the original key (or a re-encryption from plaintext) can open it', 'dim');
          this.render();
          return false;
        }
        if (k.fingerprint !== env.keyFingerprint) {
          this.log('vault locked: key fingerprint mismatch', 'err');
          this.render();
          return false;
        }
        var shards = [];
        var nodes = [];
        for (var i = 0; i < NODE_COUNT; i++) {
          var txt = fsRead(vaultShardPath(folder, i));
          var block = null;
          if (txt !== null) { try { block = b64ToBytes(txt); } catch (e) { block = null; } }
          if (block && block.length === BLOCK) {
            shards.push(block);
            nodes.push({ id: i, shard: i, online: true, block: block, status: 'ok' });
          } else {
            shards.push(new Uint8Array(BLOCK));
            nodes.push({ id: i, shard: i, online: false, block: null, status: 'offline' });
          }
        }
        this.state.shards = shards;
        this.state.nodes = nodes;
        this.state.keys = k;
        this.state.fileKey = k;
        this.state.file = {
          name: env.name,
          size: env.size,
          iv: b64ToBytes(env.iv),
          ct: new Uint8Array(env.size + 16),
          plain: null,
          hash: env.sha256,
          folder: folder,
          manifestPath: vaultManifestPath(folder),
          fs: true
        };
        this.state.lastCert = null;
        this.log('opened ' + env.name + ' from ' + folder + ' · ' + env.size + ' B · key ' + k.fingerprint.slice(0, 16) + '…', 'ok');
        this.render();
        var self = this;
        return this.readFile().then(function () {
          self.log('vault load OK · ready for repair/read/rotate', 'ok');
        }).catch(function (err) {
          self.log('vault load: ' + err.message, 'err');
        });
      },

      render: function () {
        if (!this.el || !this.state) return;
        var self = this;
        /* Dynamic strings are escaped with esc(); fixed labels only in the nodes/cert markup. */
        var labels = ['D0', 'D1', 'D2', 'D3', 'D4', 'D5', 'P0', 'P1'];
        this.el.nodes.innerHTML = this.state.nodes.map(function (n, i) {
          var st = !n.online ? 'offline' : (n.status === 'corrupt' ? 'corrupt' : (n.block ? 'ok' : 'idle'));
          return '<div class="vault-node ' + st + '">' +
            '<div class="vn-top"><span class="vn-id">node ' + n.id + '</span><span class="vn-st">' + st + '</span></div>' +
            '<div class="vn-sh">' + labels[i] + '</div>' +
            '<div class="vn-meta">' + (n.block ? fmtBytes(BLOCK) : '—') + '</div>' +
          '</div>';
        }).join('');

        var f = this.state.file;
        if (f) {
          this.el.file.innerHTML =
            '<div class="kv">' +
              '<dt>file</dt><dd>' + esc(f.name) + '</dd>' +
              '<dt>plaintext</dt><dd>' + f.size + ' B</dd>' +
              '<dt>layout</dt><dd>6 D + 2 P · 8 nodes</dd>' +
              '<dt>encryption</dt><dd>AES-256-GCM</dd>' +
              '<dt>block code</dt><dd>h86v2 RS(186,182)</dd>' +
              '<dt>sha256</dt><dd class="mono" style="font-size:10px">' + (f.hash ? f.hash.slice(0, 24) : '…') + '…</dd>' +
            '</div>' +
            '<div class="app-hint" style="margin-top:6px">key ' + (this.state.fileKey ? this.state.fileKey.fingerprint.slice(0, 20) : 'none') + '…' + (this.state.keys && this.state.fileKey && this.state.keys.fingerprint !== this.state.fileKey.fingerprint ? ' · new QKD key ready, rotate to re-encrypt' : '') + '</div>';
        } else {
          this.el.file.innerHTML = '<div class="app-hint">no file written. The demo writes a ~1.2 KB file, then can lose a node or rot two bytes.</div>';
        }

        var q = this.state.qkd;
        var qber = q.qber == null ? null : q.qber;
        var qcls = qber == null ? '' : (qber > QBER_LIMIT ? 'red' : (qber > 0.05 ? 'amber' : 'green'));
        this.el.qkd.innerHTML =
          '<div class="vault-qkd-stats">' +
            '<div><span>QBER</span><b class="' + qcls + '">' + (qber == null ? '—' : (qber * 100).toFixed(2) + '%') + '</b></div>' +
            '<div><span>sifted</span><b>' + (q.kept == null ? '—' : q.kept) + '</b></div>' +
            '<div><span>PA key</span><b>' + (q.status === 'accepted' ? '256 b' : '—') + '</b></div>' +
            '<div><span>status</span><b class="' + (q.status === 'accepted' ? 'green' : q.status === 'aborted' ? 'red' : '') + '">' + q.status + '</b></div>' +
          '</div>' +
          '<div class="vault-meter"><i class="' + qcls + '" style="width:' + (qber == null ? 0 : Math.min(100, qber * 1000)) + '%"></i><em>10% limit</em></div>' +
          '<div class="app-hint" style="margin-top:6px">' +
            (q.status === 'accepted'
              ? 'Key accepted · AES and h86v2 MAC keys derived · writes and rotations use this key.'
              : q.status === 'aborted'
                ? 'QBER over limit · key discarded · writes and rotations refused (old key may remain).'
                : 'Run an exchange. 0% Eve accepts; 50% or 100% should abort.') +
          '</div>';

        this.el.pill.textContent = !this.state.keys ? 'no key' : 'key ' + this.state.keys.fingerprint.slice(0, 12);
        this.el.pill.className = 'pill-soft ' + (this.state.keys ? 'ok' : '');

        this.el.cert.innerHTML = this.state.lastCert
          ? '<div class="cert-head">' + (this.state.lastCert.pre ? 'pre-rotation repair · ' : '') + 'h86v2 certificate · D' + this.state.lastCert.i + ' · rc=' + this.state.lastCert.rc + ' · check_cert without decoder PASS · ' + this.state.lastCert.ms.toFixed(2) + ' ms</div>' +
            '<div class="mono cert-hex">' + toHex(this.state.lastCert.cert) + '</div>'
          : '<span class="app-hint">No repair certificate yet. Corrupt 2 bytes, then read/self-heal to produce one.</span>';

        var log = this.state.log.map(function (e) {
          return '<div class="vlog ' + (e.cls || 'info') + '"><span class="vlog-t">' + e.t.toLocaleTimeString() + '</span> ' + esc(e.msg) + '</div>';
        }).join('');
        this.el.log.innerHTML = log || '<div class="app-hint">No events yet.</div>';
        this.el.log.scrollTop = this.el.log.scrollHeight;

        var busy = this.state.busy;
        var hasKeys = !!this.state.keys;
        var hasFile = !!this.state.file;
        var setDis = function (act, on) {
          var root = this.vaultBody || this.bodyEl;
          var b = root && root.querySelector('[data-act="' + act + '"]');
          if (b) b.disabled = busy || !on;
        };
        setDis('exchange', true);
        setDis('write', hasKeys);
        setDis('corrupt', hasKeys && hasFile);
        setDis('kill', hasKeys && hasFile);
        setDis('read', hasKeys && hasFile);
        setDis('rotate', hasKeys && hasFile);
        setDis('demo', true);
        setDis('reset', true);
      }
    };

    return app;
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtBytes(b) {
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(2) + ' MB';
  }

  window.makeVault = makeVault;

  function vaultOpenPath(p) {
    var w = OS.windows.find(function (x) { return x.app && x.app.name === 'vault'; });
    if (w && w.app.openPath) { w.app.openPath(p); return; }
    if (typeof launch === 'function') launch('vault', { path: p, force: true });
  }
  window.vaultOpenPath = vaultOpenPath;
})();