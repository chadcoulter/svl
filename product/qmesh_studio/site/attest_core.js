/* ================================================================
   QMinSky session proof — build, witness and download a portable
   evidence bundle (.qmp).

   The bundle binds three things to one signature:

     1. the audit ledger (every receipt, hash-chained),
     2. the assets this server actually served (SHA-256 manifest),
     3. the page's own view of the code it is running (client_checked).

   The host witness key lives outside the browser, so the page cannot
   mint a statement on its own.  Verification is done by a standalone
   script (tools/verify_session.py) that imports nothing from here.
   ================================================================ */
(function (root) {
  if (root.QMSAttest) return;

  var GENESIS = '0'.repeat(64);
  // Only executing JS can be checked from inside the page: HTML bytes are
  // already parsed by the time this runs, and the check must not be fooled by
  // an unversioned cache entry, so each asset is fetched by the exact src the
  // page loaded (script tag query string included).
  var CORE_ASSETS = ['/qminsky_os.js', '/audit_core.js', '/attest_core.js'];

  function audit() { return root.QMSAudit; }

  function hostFetch(url, opts) {
    return (root.QMSAUTH && root.QMSAUTH.fetch) ? root.QMSAUTH.fetch(url, opts) : fetch(url, opts);
  }

  function origin() { return root.location ? root.location.origin : 'http://127.0.0.1'; }

  function hashBytes(bytes) {
    var A = audit();
    if (!A) throw new Error('audit core not loaded');
    if (A.hashBytes) return A.hashBytes(bytes);
    // hashBytes takes a Uint8Array; fall back to text for older cores.
    return A.hashText(new TextDecoder().decode(bytes));
  }

  function hashText(s) {
    var A = audit();
    if (!A) throw new Error('audit core not loaded');
    return A.hashText(s);
  }

  function canonical(v) { return audit().canonical(v); }

  function jsonFetch(url, opts) {
    return hostFetch(url, opts).then(function (r) {
      if (!r.ok) {
        return r.text().then(function (t) {
          var plain = String(t || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
          var hint = '';
          if (r.status === 404) {
            hint = /\/manifest/.test(url)
              ? ' (this host has no /manifest; serve the OS with `python3 proxy_server.py`)'
              : ' (this host has no witness; serve the OS with `python3 proxy_server.py`)';
          }
          throw new Error(url.split('?')[0] + ': HTTP ' + r.status + hint +
            (hint || !plain ? '' : ' — ' + plain));
        });
      }
      return r.json();
    });
  }

  function shorten(h, n) { return h ? String(h).slice(0, n || 16) + '…' : '—'; }

  /* Fetch the host's own listing of served assets and cross-check the
     code this page is actually executing. */
  function fetchManifest() {
    // A nonce keeps the app-shell cache and HTTP cache from answering with a
    // manifest that predates the code this page is running.
    return jsonFetch(origin() + '/manifest?t=' + Date.now(), { cache: 'no-store' }).then(function (j) {
      if (!j || !Array.isArray(j.files) || !j.files.length) throw new Error('manifest: empty or malformed');
      return j;
    });
  }

  function loadedSrc(path) {
    var base = path.split('/').pop();
    var el = document.querySelector('script[src*="' + base + '"]');
    var src = el ? el.getAttribute('src') : '';
    return src || path;
  }

  function checkCoreAssets(files) {
    var byPath = {};
    files.forEach(function (f) { byPath[f.path] = f; });
    var checks = CORE_ASSETS.filter(function (p) { return byPath[p]; }).map(function (p) {
      var src = loadedSrc(p);
      // force-cache reads the copy this page actually loaded, so a stale
      // bundle is caught here instead of being vouched for by a fresh fetch.
      return hostFetch(src.charAt(0) === '/' ? src : origin() + '/' + src, { cache: 'force-cache' })
        .then(function (r) { return r.ok ? r.arrayBuffer() : null; })
        .then(function (buf) {
          if (!buf) return { path: p, ok: false, reason: 'not fetched' };
          var got = hashBytes(new Uint8Array(buf));
          return { path: p, ok: got === byPath[p].sha256, want: byPath[p].sha256.slice(0, 16), got: got.slice(0, 16) };
        });
    });
    return Promise.all(checks);
  }

  function buildBundle(m) {
    var v = audit().verify(undefined, false);
    if (!v.ok) {
      var fe = v.firstError || {};
      throw new Error('live ledger is not intact (' + (fe.error || '?') + (fe.seq ? ' at receipt ' + fe.seq : '') + '); refusing to attest');
    }
    var exp = JSON.parse(audit().exportJson());
    var receipts = exp.entries || [];
    var count = receipts.length;
    var head = count ? receipts[count - 1].hash : GENESIS;
    var entries = m.files.map(function (f) { return { path: f.path, bytes: f.bytes, sha256: f.sha256 }; });
    var created = new Date().toISOString();
    var stmt = {
      format: 'QMS-ATTEST/1',
      site: origin(),
      created: created,
      audit_count: count,
      audit_head: head,
      receipts_digest: hashText(canonical(receipts)),
      artifacts_digest: hashText(canonical(entries))
    };
    return { receipts: receipts, count: count, head: head, entries: entries, stmt: stmt, created: created };
  }

  function stripWitness(w) {
    return {
      alg: w.alg, at: w.at, prev: w.prev, seq: w.seq, statement: w.statement,
      pubkey: w.pubkey, pubkey_pem: w.pubkey_pem, key_fp: w.key_fp, sig: w.sig
    };
  }

  function makeBundle(parts, witness, checked) {
    return {
      format: 'QMS-SESSION-PROOF/1',
      created: parts.created,
      site: {
        origin: origin(),
        href: root.location ? String(root.location.href) : '',
        user_agent: (root.navigator && root.navigator.userAgent) ? root.navigator.userAgent.slice(0, 200) : ''
      },
      audit: {
        key: audit().key,
        genesis: GENESIS,
        count: parts.count,
        head: parts.head,
        receipts: parts.receipts
      },
      artifacts: {
        format: 'QMS-MANIFEST/1',
        source: '/manifest',
        count: parts.entries.length,
        root: hashText(canonical(parts.entries)),
        entries: parts.entries,
        client_checked: checked
      },
      witness: stripWitness(witness),
      notes: 'Receipts cover 1..N at signing time. Verify with tools/verify_session.py; no QMinSky code is needed.'
    };
  }

  function saveFile(name, text) {
    var blob = new Blob([text], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    return blob.size;
  }

  var api = {
    /* Build + sign + download.  `sh` is a shell-like printer if available. */
    run: function (sh) {
      var say = function (t, c) { if (sh && sh.printLine) sh.printLine(t, c); };
      say('attest: snapshotting the ledger and the served assets', 'dim');
      var manifest = null;
      return fetchManifest()
        .then(function (m) {
          manifest = m;
          say('  assets: ' + m.count + ' files, root ' + shorten(m.root, 16), 'dim');
          return checkCoreAssets(m.files);
        })
        .then(function (checks) {
          var bad = checks.filter(function (c) { return !c.ok; });
          if (bad.length) {
            throw new Error('this page is not running the code the server lists (' +
              bad.map(function (c) { return c.path; }).join(', ') +
              '); hard-reload the OS and retry');
          }
          say('  code:  ' + checks.length + ' core assets match the server manifest', 'ok');
          var parts = buildBundle(manifest);
          say('  ledger: ' + parts.count + ' receipts, head ' + shorten(parts.head, 16), 'dim');
          return jsonFetch(origin() + '/attest', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ statement: parts.stmt })
          }).then(function (j) {
            if (!j || !j.witness || !j.witness.sig) throw new Error('witness returned no signature');
            return { parts: parts, witness: j.witness, checks: checks };
          });
        })
        .then(function (r) {
          var bundle = makeBundle(r.parts, r.witness, r.checks);
          var text = JSON.stringify(bundle, null, 1);
          var name = 'qminsky-session-' + r.parts.count + '-' + r.parts.head.slice(0, 8) + '.qmp';
          var bytes = saveFile(name, text);
          var sha = hashText(text);
          say('  witness: seq ' + r.witness.seq + ', ed25519 key ' + r.witness.key_fp, 'ok');
          say('  bundle:  ' + name + '  ' + Math.round(bytes / 1024) + ' KB  sha256 ' + shorten(sha, 16), 'ok');
          try {
            if (root.writeFile) root.writeFile('/proofs/' + name, text);
          } catch (e) { /* the download is the deliverable */ }
          if (audit()) {
            audit().append('attest.created', {
              actor: 'terminal', process: 'attest', covers_count: r.parts.count,
              covers_head: r.parts.head, witness_seq: r.witness.seq, witness_key: r.witness.key_fp,
              file: name, sha256: sha, bytes: text.length
            }, [], [{ path: '/proofs/' + name, sha256: sha, bytes: text.length }]);
          }
          say('  proof covers receipts 1..' + r.parts.count + '; the attest receipt is #' + (r.parts.count + 1), 'dim');
          say('verify offline:  python3 tools/verify_session.py ' + name + ' --site ' + origin(), 'out');
          return { bundle: bundle, name: name, sha: sha, witnessSeq: r.witness.seq };
        });
    },

    /* Exposed for tests: build without downloading (still witnesses). */
    build: function (opts) {
      opts = opts || {};
      return fetchManifest().then(function (m) {
        var parts = buildBundle(m);
        return jsonFetch(origin() + '/attest', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ statement: parts.stmt })
        }).then(function (j) {
          var b = makeBundle(parts, j.witness, []);
          if (opts.download !== false) {
            saveFile('qminsky-session-' + parts.count + '.qmp', JSON.stringify(b, null, 1));
          }
          return b;
        });
      });
    }
  };

  root.QMSAttest = api;
})(typeof window !== 'undefined' ? window : globalThis);
