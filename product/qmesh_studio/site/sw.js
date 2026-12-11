/* QMinSky OS service worker: offline app shell for the browser OS.
 *
 * Bump CACHE whenever qminsky_os.html/.js/.css or a precached wasm/JS asset
 * changes. The installer purges older caches, and clients.claim() makes the
 * new worker take over without a second tab being open.
 */
const CACHE = 'qminsky-os-v71';

const CORE = [
  './qminsky_os.html',
  './qminsky_os.css',
  './qminsky_os.js?v=69',
  './qnn_core.js?v=5',
  './qnn_text.js?v=5',
  './llm_core.js?v=7',
  './svl_fetch.js?v=2',
  './svl_browser.js?v=1',
  './tinybrowser/client.js?v=7',
  './vault_app.js?v=18',
  './browser.wasm',
  './qminsky_qsim_batch.wasm',
  './qminsky_grover256.wasm',
  './qminsky_seed.wasm',
  './svl_fetch.wasm',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(CORE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

const HOP_DB = 'qminsky_hop_cache_v1';
const HOP_STORE = 'frames';

function hopDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HOP_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HOP_STORE)) db.createObjectStore(HOP_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function hopGet(key) {
  const db = await hopDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HOP_STORE, 'readonly');
    const rq = tx.objectStore(HOP_STORE).get(key);
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error);
    tx.oncomplete = () => db.close();
  });
}

async function hopPut(key, buf) {
  const db = await hopDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HOP_STORE, 'readwrite');
    tx.objectStore(HOP_STORE).put(buf, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

async function hopKey(text) {
  let obj;
  try { obj = JSON.parse(text); } catch (e) { return text; }
  const headers = (obj.headers || [])
    .map(([k, v]) => [String(k).toLowerCase(), String(v)])
    .sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify({
    m: (obj.method || 'GET').toUpperCase(),
    u: obj.url,
    h: headers,
    b: obj.body || null,
    t: obj.timeoutMs == null ? null : Number(obj.timeoutMs),
    x: obj.maxBodyBytes == null ? null : Number(obj.maxBodyBytes),
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Internal upstream hop from the worker itself; bypass this worker to
  // avoid re-entering the handler.
  if (req.headers.get('x-qminsky-internal') === '1') return;

  // Cache the tinybrowser hop frames (POST /api/hop) so a page visited once
  // can be reopened offline, including its subresources. Cache API is
  // GET/HEAD-only, so the frames live in IndexedDB.
  if (req.method === 'POST' && url.pathname === '/api/hop') {
    event.respondWith((async () => {
      let cached = null;
      try {
        const bodyText = await req.text();
        const key = await hopKey(bodyText);
        cached = await hopGet(key);
        const init = {
          method: 'POST',
          headers: new Headers(req.headers),
          body: bodyText,
          mode: 'cors',
          credentials: 'same-origin',
        };
        init.headers.set('x-qminsky-internal', '1');
        const res = await fetch(url.href, init);
        if (res.ok) {
          const buf = await res.arrayBuffer();
          await hopPut(key, buf);
        }
        return res;
      } catch (err) {
        if (cached) {
          return new Response(cached, {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' },
          });
        }
        return new Response(JSON.stringify({ error: String(err && err.message || err) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    })());
    return;
  }

  if (req.method !== 'GET') return;

  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(req, { ignoreSearch: false });

    // App shell and navigation requests are cache-first: the OS boot, editor
    // and cached browsing must work with the network down.
    if (cached) return cached;

    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') {
        cache.put(req, res.clone());
      }
      return res;
    } catch (err) {
      if (req.mode === 'navigate') {
        const shell = await cache.match('./qminsky_os.html');
        if (shell) return shell;
      }
      return Response.error();
    }
  })());
});