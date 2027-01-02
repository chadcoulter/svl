/* QMinSky OS service worker: offline app shell for the browser OS.
 *
 * Bump CACHE whenever qminsky_os.html/.js/.css or a precached wasm/JS asset
 * changes. The installer purges older caches, and clients.claim() makes the
 * new worker take over without a second tab being open.
 */
const CACHE = 'qminsky-os-v406';

const CORE = [
  './qminsky_os.html',
  './qminsky_os.css?v=40',
  './interference_app.css?v=2',
  './retro_app.css?v=4',
  './qnn_core.js?v=5',
  './qnn_text.js?v=5',
  './llm_core.js?v=9',
  './agent_brain.js?v=20',
  './qms_auth.js?v=1',
  './qms_bus.js?v=1',
  './svl_fetch.js?v=3',
  './svl_browser.js?v=9',
  './git_core.js?v=18',
  './hash_core.js?v=1',
  './qm_many.js?v=39',
  './qm_gates.js?v=18',
  './qm_bench.js?v=8',
  './qm_learn.js?v=5',
  './tinybrowser/client.js?v=17',
  './audit_core.js?v=3',
  './field_core.js?v=10',
  './nebula_app.js?v=10',
  './desktop3d.js?v=4',
  './retro_app.js?v=19',
  './attest_core.js?v=6',
  './qminsky_os.js?v=336',
  './cluster_app.js?v=4',
  './raft_app.js?v=6',
  './vault_app.js?v=18',
  './audit_app.js?v=7',
  './sandbox_app.js?v=3',
  './circuit_core.js?v=1',
  './circuit_app.js?v=5',
  './interference_app.js?v=8',
  './mission_app.js?v=8',
  './chaos_app.js?v=3',
  './qms_store.js?v=1',
  './vault_cluster_app.js?v=6',
  './qkd_chat_app.js?v=5',
  './grover_lab_app.js?v=2',
  './snapshot_app.js?v=5',
  './scheduler_lab_app.js?v=2',
  './selfheal_app.js?v=2',
  './collab_app.js?v=4',
  './qkdlink_app.js?v=10',
  './manifest.json',
  './icon-192.png',
  './cluster_app.css',
  './raft_app.css',
  './mission.css',
  './labs.css',
  './browser.wasm',
  './qminsky_qsim_batch.wasm',
  './qminsky_grover256.wasm',
  './qminsky_seed.wasm',
  './svl_fetch.wasm',
  './git_svl.wasm',
  './qminsky_gates.wasm',
  './qminsky_qmany.wasm',
  './hash_svl.wasm',
  './icon-512.png',
  './icon-maskable-512.png',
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

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Session proofs must never come from the app-shell cache: a stale
  // /manifest would pin assets this page is not running.
  if (url.pathname === '/manifest' || url.pathname === '/attest') return;
  // Live APIs must never be served from the app-shell cache: a cached
  // /qdz/status would freeze node telemetry at whatever it was on first load.
  if (url.pathname.startsWith('/qdz/') || url.pathname === '/proxy' ||
      url.pathname === '/api/hop' || url.pathname === '/scan' ||
      url.pathname === '/whoami' || url.pathname.startsWith('/collab/') ||
      url.pathname === '/img' || url.pathname.startsWith('/api/wg/') ||
      url.pathname === '/wg.html' || url.pathname === '/wg_app.js' ||
      url.pathname === '/wg.css') return;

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