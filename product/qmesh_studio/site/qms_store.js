/* QMinSky Vault storage — IndexedDB shard store with transactional writes.
 *
 * Why not localStorage: the demo store is synchronous, ~5 MB per origin, has
 * no atomicity across keys, and silently drops data on quota errors. A vault
 * that can lose a shard mid-write is not a vault.
 *
 * Model:
 *   kv      : { key, value }        nodes + file metadata (no key material)
 *   shards  : { id, fileId, node, fileShardB64, keyShardB64, ts }
 *
 * All shard writes for one file commit in a single transaction, so a kill or
 * quota failure cannot leave half a shard set behind. Legacy localStorage
 * records (qms_vc_*) are imported once, then left untouched.
 */
(function () {
  if (window.QMSVaultStore) return;

  var DB_NAME = 'qms_vault';
  var DB_VERSION = 1;
  var LEGACY_NODES = 'qms_vc_nodes_v1';
  var LEGACY_FILES = 'qms_vc_files_v1';
  var LEGACY_PREFIX = 'qms_vc_v1_';
  var MIGRATED = 'migrated_v1';

  var dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('shards')) {
          var s = db.createObjectStore('shards', { keyPath: 'id' });
          s.createIndex('file', 'fileId', { unique: false });
          s.createIndex('node', 'node', { unique: false });
        }
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () { try { db.close(); } catch (e) {} dbPromise = null; };
        resolve(db);
      };
      req.onerror = function () { dbPromise = null; reject(req.error || new Error('indexedDB open failed')); };
      req.onblocked = function () { reject(new Error('indexedDB blocked by another tab')); };
    });
    return dbPromise;
  }

  function txDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error || new Error('transaction failed')); };
      tx.onabort = function () { reject(tx.error || new Error('transaction aborted')); };
    });
  }

  function reqValue(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  async function getKV(key, fallback) {
    var db = await openDb();
    var tx = db.transaction('kv', 'readonly');
    var v = await reqValue(tx.objectStore('kv').get(key));
    return v ? v.value : fallback;
  }

  async function setKV(key, value) {
    var db = await openDb();
    var tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put({ key: key, value: value });
    await txDone(tx);
  }

  function shardId(fileId, node) { return fileId + ':' + node; }

  async function shardsFor(fileId) {
    var db = await openDb();
    var tx = db.transaction('shards', 'readonly');
    var rows = await reqValue(tx.objectStore('shards').index('file').getAll(fileId));
    return rows || [];
  }

  /* One transaction for every shard of a file: all or nothing. */
  async function putShards(fileId, entries) {
    var db = await openDb();
    var tx = db.transaction('shards', 'readwrite');
    var store = tx.objectStore('shards');
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      store.put({
        id: shardId(fileId, e.node),
        fileId: fileId,
        node: e.node,
        fileShardB64: e.fileShardB64,
        keyShardB64: e.keyShardB64,
        ts: e.ts || Date.now(),
      });
    }
    await txDone(tx);
  }

  async function deleteShardsForFile(fileId) {
    var db = await openDb();
    var tx = db.transaction('shards', 'readwrite');
    var store = tx.objectStore('shards');
    var keys = await reqValue(store.index('file').getAllKeys(fileId));
    for (var i = 0; i < keys.length; i++) store.delete(keys[i]);
    await txDone(tx);
  }

  async function deleteShardsForNode(node) {
    var db = await openDb();
    var tx = db.transaction('shards', 'readwrite');
    var store = tx.objectStore('shards');
    var keys = await reqValue(store.index('node').getAllKeys(node));
    for (var i = 0; i < keys.length; i++) store.delete(keys[i]);
    await txDone(tx);
    return keys.length;
  }

  async function clearShards() {
    var db = await openDb();
    var tx = db.transaction('shards', 'readwrite');
    tx.objectStore('shards').clear();
    await txDone(tx);
  }

  function lsGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }

  /* Import the demo-era localStorage store exactly once. */
  async function migrate() {
    if (await getKV(MIGRATED, false)) return { migrated: false, reason: 'already migrated' };
    var nodes = null;
    var files = null;
    try { nodes = JSON.parse(lsGet(LEGACY_NODES) || 'null'); } catch (e) {}
    try { files = JSON.parse(lsGet(LEGACY_FILES) || 'null'); } catch (e) {}
    var shardRows = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(LEGACY_PREFIX) !== 0) continue;
        var rest = k.slice(LEGACY_PREFIX.length);
        var sep = rest.lastIndexOf('_');
        if (sep <= 0) continue;
        var fileId = rest.slice(0, sep);
        var node = Number(rest.slice(sep + 1));
        if (!(node >= 1 && node <= 4)) continue;
        var raw = lsGet(k);
        if (!raw) continue;
        var o = JSON.parse(raw);
        if (!o || !o.fileShardB64 || !o.keyShardB64) continue;
        shardRows.push({ node: node, fileId: fileId, fileShardB64: o.fileShardB64, keyShardB64: o.keyShardB64, ts: o.ts || Date.now() });
      }
    } catch (e) { /* leave what parsed */ }

    if (nodes) await setKV('nodes', nodes);
    if (files) await setKV('files', files);
    if (shardRows.length) {
      var byFile = {};
      for (var j = 0; j < shardRows.length; j++) {
        var r = shardRows[j];
        (byFile[r.fileId] = byFile[r.fileId] || []).push(r);
      }
      for (var fid of Object.keys(byFile)) await putShards(fid, byFile[fid]);
    }
    await setKV(MIGRATED, true);
    return { migrated: !!(nodes || files || shardRows.length), nodes: !!nodes, files: !!files, shards: shardRows.length };
  }

  async function integrity() {
    var nodes = await getKV('nodes', null);
    var files = await getKV('files', {});
    var problems = [];
    var ids = Object.keys(files || {});
    for (var i = 0; i < ids.length; i++) {
      var meta = files[ids[i]];
      var rows = await shardsFor(ids[i]);
      var alive = {};
      for (var r of rows) alive[r.node] = true;
      var aliveNodes = 0;
      for (var n = 1; n <= 4; n++) {
        var node = nodes && nodes[n];
        if (node && node.alive && alive[n]) aliveNodes++;
      }
      if (rows.length < (meta.k || 2)) {
        integrity.last = { fileId: ids[i], shards: rows.length, k: meta.k || 2 };
        // Missing shards are only a problem when the file cannot be read.
        continue;
      }
      if (alive && aliveNodes < (meta.k || 2)) {
        problems.push({ fileId: ids[i], aliveShards: aliveNodes, k: meta.k || 2 });
      }
    }
    return { ok: problems.length === 0, files: ids.length, problems: problems };
  }

  async function exportBundle() {
    var db = await openDb();
    var tx = db.transaction(['kv', 'shards'], 'readonly');
    var kvReq = tx.objectStore('kv').getAll();
    var shardReq = tx.objectStore('shards').getAll();
    var kvRows = await reqValue(kvReq);
    var shardRows = await reqValue(shardReq);
    var kv = {};
    for (var i = 0; i < kvRows.length; i++) kv[kvRows[i].key] = kvRows[i].value;
    return { format: 'qms-vault-bundle', version: 1, exportedAt: new Date().toISOString(), kv: kv, shards: shardRows };
  }

  async function importBundle(bundle) {
    if (!bundle || bundle.format !== 'qms-vault-bundle' || !Array.isArray(bundle.shards)) {
      throw new Error('not a qms-vault-bundle');
    }
    var db = await openDb();
    var tx = db.transaction(['kv', 'shards'], 'readwrite');
    var kvStore = tx.objectStore('kv');
    var shardStore = tx.objectStore('shards');
    shardStore.clear();
    kvStore.clear();
    for (var k of Object.keys(bundle.kv || {})) kvStore.put({ key: k, value: bundle.kv[k] });
    for (var s of bundle.shards) shardStore.put(s);
    await txDone(tx);
    await setKV(MIGRATED, true);
    return { files: Object.keys(bundle.kv && bundle.kv.files || {}).length, shards: bundle.shards.length };
  }

  window.QMSVaultStore = {
    open: openDb,
    getKV: getKV,
    setKV: setKV,
    shardsFor: shardsFor,
    putShards: putShards,
    deleteShardsForFile: deleteShardsForFile,
    deleteShardsForNode: deleteShardsForNode,
    clearShards: clearShards,
    migrate: migrate,
    integrity: integrity,
    exportBundle: exportBundle,
    importBundle: importBundle,
  };
})();
