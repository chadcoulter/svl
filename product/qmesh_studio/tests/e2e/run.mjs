#!/usr/bin/env node
/*
 * QMinSky OS end-to-end acceptance suite.
 *
 * Boots a real Chromium against a local static server, drives the desktop
 * apps through their UI, and asserts the numbers the apps claim. Exits
 * non-zero on the first failed assertion (after reporting all of them).
 *
 * Usage:
 *   node tests/e2e/run.mjs                 # smoke suite
 *   node tests/e2e/run.mjs --with-qnn      # also train the QNN to completion
 *   CHROME_BIN=/path/to/chrome node tests/e2e/run.mjs
 *
 * No npm dependencies: uses Node 22's global fetch + WebSocket.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRODUCT = path.resolve(HERE, '..', '..');
const SITE = path.join(PRODUCT, 'site');
const WITH_QNN = process.argv.includes('--with-qnn');

if (typeof WebSocket === 'undefined') {
  console.error('Node 22+ required: this suite uses the built-in WebSocket client.');
  process.exit(2);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/home/sudosudo/.hermes/tools/chromium-1248/chrome-linux64/chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  for (const name of ['chromium-browser', 'chromium', 'google-chrome', 'chrome']) {
    const which = spawnSync('which', [name], { encoding: 'utf8' });
    if (which.status === 0) return which.stdout.trim();
  }
  throw new Error('no Chromium/Chrome binary found; set CHROME_BIN');
}

function startStaticServer() {
  const server = createServer(async (req, res) => {
    try {
      let rel = decodeURIComponent((req.url || '/').split('?')[0]);
      if (rel === '/' || rel === '') rel = '/qminsky_os.html';
      const abs = path.resolve(SITE, '.' + rel);
      if (!abs.startsWith(SITE + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
      const body = await readFile(abs);
      res.writeHead(200, { 'content-type': MIME[path.extname(abs)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch (e) {
      res.writeHead(404); res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    this.errors = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.method + ': ' + msg.error.message));
        else p.resolve(msg.result);
        return;
      }
      this.events.push(msg);
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params?.exceptionDetails;
        this.errors.push(d?.exception?.description || d?.text || 'exception');
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        this.errors.push(msg.params.entry.text);
      }
    };
  }
  send(method, params = {}, timeoutMs = 30000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression, awaitPromise = true) {
    const r = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise, userGesture: true,
    });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('JS: ' + (d.exception?.description || d.text));
    }
    return r.result?.value;
  }
}

async function openPage(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  let target = list.find((t) => t.type === 'page');
  if (!target) {
    await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    const again = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = again.find((t) => t.type === 'page');
  }
  if (!target) throw new Error('no page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws connect failed')); });
  return new CDP(ws);
}

async function waitFor(cdp, expr, timeoutMs = 20000, label = expr) {
  const t0 = Date.now();
  for (;;) {
    let v;
    try { v = await cdp.evaluate(expr); } catch { v = false; }
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error('timeout waiting for: ' + label);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/* Injected into every document (survives reloads). */
const BOOT_HOOK = `
window.__errs = [];
window.addEventListener('error', (e) => __errs.push('error: ' + (e.message || e.type) + (e.error && e.error.stack ? ' @ ' + String(e.error.stack).split('\n')[1] : '')));
window.addEventListener('unhandledrejection', (e) => __errs.push('rejection: ' + (e.reason && e.reason.message || e.reason)));
(() => { const oe = console.error.bind(console); console.error = (...a) => { __errs.push('console.error: ' + a.map(String).join(' ')); oe(...a); }; })();
`;

const UI_HELPERS = `
window.__e2e = {
  closeAll() {
    for (let i = 0; i < 40; i++) {
      const ws = Array.from(document.querySelectorAll('.window'));
      if (!ws.length) break;
      const w = ws[ws.length - 1];
      const x = Array.from(w.querySelectorAll('button')).find((b) => b.classList.contains('win-dot') && b.classList.contains('close'))
        || Array.from(w.querySelectorAll('button')).find((b) => b.textContent.trim() === '\\u00d7');
      if (!x) break;
      x.click();
    }
    return document.querySelectorAll('.window').length;
  },
  open(app, label) {
    this.label = label || '';
    const el = document.querySelector('.desktop-icon[data-app="' + app + '"]');
    if (!el) return 'no-icon';
    el.click();
    return true;
  },
  win() {
    const ws = Array.from(document.querySelectorAll('.window'));
    if (this.label) {
      for (let i = ws.length - 1; i >= 0; i--) {
        const t = (ws[i].querySelector('.win-title') || {}).innerText || '';
        if (t.includes(this.label)) return ws[i];
      }
    }
    return ws[ws.length - 1] || null;
  },
  click(label, occ = 1, exact = true) {
    const w = this.win();
    if (!w) return 'no-win';
    const hits = Array.from(w.querySelectorAll('button')).filter((b) => {
      const t = (b.innerText || '').trim();
      return exact ? t === label : t.includes(label);
    });
    const b = hits[occ - 1];
    if (!b) return 'missing:' + label;
    b.click();
    return 'ok';
  },
  set(sel, val) {
    const w = this.win();
    const el = w && w.querySelector(sel);
    if (!el) return 'no-el:' + sel;
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  },
  hit(nx, ny) {
    const w = this.win();
    const c = w && w.querySelector('.interference-canvas');
    if (!c) return 'no-canvas';
    const r = c.getBoundingClientRect();
    const x = r.left + r.width * nx;
    const y = r.top + r.height * ny;
    c.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true }));
    return 'ok';
  },
  text() { const w = this.win(); return w ? w.innerText : ''; },
  has(s) { return this.text().includes(s); },
  match(re) { const m = this.text().match(new RegExp(re)); return m ? m[0] : null; },
  winCount() { return document.querySelectorAll('.window').length; },
  audit() { try { return window.QMSAudit ? QMSAudit.verify(undefined, false) : null; } catch (e) { return String(e); } },
};
`;

const results = [];
async function scenario(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`PASS ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, error: e.message });
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function main() {
  const chrome = findChrome();
  const server = await startStaticServer();
  const sitePort = server.address().port;
  const base = `http://127.0.0.1:${sitePort}`;
  const profile = await mkdtemp(path.join(tmpdir(), 'qms-e2e-'));
  const chromeLog = path.join(profile, 'chrome.log');

  const proc = spawn(chrome, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });
  proc.on('exit', (code) => { if (code !== 0 && code !== null) stderr += `\nchrome exited ${code}`; });

  const cleanup = async () => {
    try { proc.kill('SIGKILL'); } catch {}
    server.close();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  };

  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const port = await (async () => {
      const t0 = Date.now();
      for (;;) {
        if (existsSync(portFile)) {
          const txt = (await readFile(portFile, 'utf8')).trim().split('\n');
          if (txt[0]) return Number(txt[0]);
        }
        if (Date.now() - t0 > 20000) throw new Error('chrome did not open DevTools in 20s\n' + stderr);
        await new Promise((r) => setTimeout(r, 100));
      }
    })();

    const cdp = await openPage(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: BOOT_HOOK });
    await cdp.send('Page.navigate', { url: `${base}/qminsky_os.html` });
    await waitFor(cdp, `document.readyState === 'complete' && document.querySelectorAll('.desktop-icon').length > 0`, 30000, 'desktop boot');
    await cdp.evaluate(UI_HELPERS);

    const reloadHelpers = async () => { await cdp.evaluate(UI_HELPERS); };
    const APP_LABEL = {
      seed: 'Seed', circuits: 'Circuit Studio', 'vault-cluster': 'Vault Cluster',
      qkd: 'QKD Chat', scheduler: 'Scheduler Lab', cluster: 'Cluster',
      selfheal: 'Self-Healing Console', sysinfo: 'Tasks', qminsky: 'QMinSky', qnn: 'QNN Lab', audit: 'Audit Ledger',
      interference: 'Interference',
    };
    const closeAllWindows = async () => {
      let left = -1;
      for (let i = 0; i < 30; i++) {
        await cdp.evaluate('__e2e.closeAll()');
        left = await cdp.evaluate(`document.querySelectorAll('.window').length`);
        if (left === 0) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      if (left !== 0) {
        const titles = await cdp.evaluate(`Array.from(document.querySelectorAll('.window')).map(w => (w.innerText || '').slice(0, 24))`);
        throw new Error('windows did not close: ' + JSON.stringify(titles));
      }
    };
    const openApp = async (labelOrApp) => {
      const app = labelOrApp;
      const label = APP_LABEL[app] || '';
      await closeAllWindows();
      const r = await cdp.evaluate(`__e2e.open(${JSON.stringify(app)}, ${JSON.stringify(label)})`);
      assert(r === true, 'could not open app ' + app);
      await waitFor(cdp, label
        ? `Array.from(document.querySelectorAll('.window')).some(w => ((w.querySelector('.win-title') || {}).innerText || '').includes(${JSON.stringify(label)}))`
        : `document.querySelectorAll('.window').length > 0`,
      10000, 'window for ' + app);
    };
    const click = async (label, occ = 1, exact = true) => {
      const r = await cdp.evaluate(`__e2e.click(${JSON.stringify(label)}, ${occ}, ${exact})`);
      assert(r === 'ok', `click "${label}" -> ${r}`);
    };
    const set = async (sel, val) => {
      const r = await cdp.evaluate(`__e2e.set(${JSON.stringify(sel)}, ${JSON.stringify(val)})`);
      assert(r === 'ok', `set ${sel} -> ${r}`);
    };
    const text = () => cdp.evaluate('__e2e.text()');
    const waitText = async (s, ms = 20000) => {
      try {
        return await waitFor(cdp, `__e2e.text().includes(${JSON.stringify(s)})`, ms, `text ${JSON.stringify(s)}`);
      } catch (e) {
        const t = await text();
        throw new Error(e.message + ' | tail: ' + t.slice(-400).replace(/\n/g, ' | '));
      }
    };

    await scenario('boot renders 28 app icons', async () => {
      const n = await cdp.evaluate(`document.querySelectorAll('.desktop-icon').length`);
      assert(n === 28, 'icon count ' + n);
      const chip = await cdp.evaluate(`(() => {
        const el = document.getElementById('whoamiChip');
        return el ? { present: true, hidden: el.hidden, text: el.textContent } : { present: false };
      })()`);
      assert(chip.present && chip.hidden === true, 'identity chip should stay hidden without /whoami: ' + JSON.stringify(chip));
      const errs = await cdp.evaluate('window.__errs || []');
      assert(errs.length === 0, 'boot errors: ' + JSON.stringify(errs));
    });

    await scenario('Apps button opens value-ordered category groups', async () => {
      const res = await cdp.evaluate(`(async () => {
        const btn = document.getElementById('appsBtn');
        if (!btn) return {err: 'no #appsBtn'};
        const menu = document.getElementById('startMenu');
        const isOpen = () => !menu.hidden && !!document.querySelector('[data-start-group].active');
        // Opening can be late (first paint/wiring) or the menu can already be
        // open; close-then-open and retry briefly until it is open.
        if (isOpen()) btn.click();
        const t0 = Date.now();
        while (!isOpen() && Date.now() - t0 < 3000) {
          btn.click();
          await new Promise((r) => setTimeout(r, 100));
        }
        // The menu can render its category groups on the next frame; wait for
        // the Demos group so a slow first paint can't race the assertions.
        const t1 = Date.now();
        while (!document.querySelector('.start-cat[data-cat="demos"]') && Date.now() - t1 < 1500) await new Promise((r) => setTimeout(r, 50));
        const active = document.querySelector('[data-start-group].active');
        const cat = (id) => document.querySelector('.start-cat[data-cat="' + id + '"]');
        const firstApps = (id) => { const el = cat(id); return el ? Array.from(el.querySelectorAll('.start-app')).slice(0, 6).map((b) => b.dataset.app) : []; };
        return {
          cats: Array.from(document.querySelectorAll('.start-cat')).map((c) => c.dataset.cat),
          btn: btn.textContent.trim(),
          menuHidden: menu.hidden,
          active: active ? active.dataset.startGroup : null,
          crumb: document.getElementById('startCrumb').textContent,
          groups: Array.from(document.querySelectorAll('[data-start-group]')).map((b) => b.dataset.startGroup),
          counts: {
            demos: cat('demos') ? cat('demos').querySelectorAll('.start-app').length : -1,
            quantum: cat('quantum') ? cat('quantum').querySelectorAll('.start-app').length : -1,
            network: cat('network') ? cat('network').querySelectorAll('.start-app').length : -1,
            system: cat('system') ? cat('system').querySelectorAll('.start-app').length : -1,
            installed: cat('installed') ? cat('installed').querySelectorAll('.start-app').length : -1,
          },
          first: {
            demos: firstApps('demos').slice(0, 3),
            quantum: firstApps('quantum').slice(0, 4),
            network: firstApps('network'),
            system: firstApps('system'),
            installed: firstApps('installed'),
          },
          total: document.querySelectorAll('#startApps .start-app').length,
          registry: appRegistry.size,
        };
      })()`);
      assert(!res.err, res.err);
      assert(res.btn === '▤ Apps', 'Apps button label: ' + JSON.stringify(res.btn));
      assert(res.menuHidden === false, 'Apps button did not open the menu');
      assert(res.active === 'all', 'Apps view should be active, got ' + res.active);
      assert(res.crumb === 'Apps', 'crumb: ' + res.crumb);
      assert(res.groups.includes('demos') && res.groups.includes('installed') && res.groups.includes('all'),
        'sidebar groups: ' + JSON.stringify(res.groups));
      assert(res.first.demos[0] === 'chaos' && res.first.demos[1] === 'vault-cluster' && res.first.demos[2] === 'qkd',
        'Demos order: ' + JSON.stringify(res.first.demos));
      assert(res.first.quantum[0] === 'retro' && res.first.quantum[1] === 'vault' && res.first.quantum[2] === 'audit',
        'Quantum order: ' + JSON.stringify(res.first.quantum));
      assert(res.first.network[0] === 'nmap' && res.first.network[1] === 'ssh' && res.first.network[2] === 'vnc',
        'Network order: ' + JSON.stringify(res.first.network));
      assert(res.first.system[0] === 'browser' && res.first.system[1] === 'workgroups' && res.first.system[2] === 'filemanager' && res.first.system[3] === 'terminal',
        'System order: ' + JSON.stringify(res.first.system));
      assert(res.first.installed[0] === 'qmany', 'Installed order: ' + JSON.stringify(res.first.installed));
      assert(res.total === res.registry, 'Apps view count ' + res.total + ' != registry ' + res.registry);
      assert(res.counts.demos === 11 && res.counts.quantum === 10 && res.counts.network === 3 && res.counts.system === 11,
        'category counts: ' + JSON.stringify(res.counts));

      const sys = await cdp.evaluate(`(() => {
        document.querySelector('[data-start-group="system"]').click();
        const order = Array.from(document.querySelectorAll('#startApps .start-app')).slice(0, 5).map((b) => b.dataset.app);
        return {active: document.querySelector('[data-start-group].active').dataset.startGroup,
          crumb: document.getElementById('startCrumb').textContent, order};
      })()`);
      assert(sys.active === 'system' && sys.crumb === 'System', 'System category selection: ' + JSON.stringify(sys));
      assert(sys.order[0] === 'browser' && sys.order[1] === 'workgroups' && sys.order[2] === 'filemanager' && sys.order[3] === 'terminal'
        && sys.order[4] === 'browser-svl',
        'System sorted order: ' + JSON.stringify(sys.order));

      const back = await cdp.evaluate(`(() => {
        document.querySelector('[data-start-group="all"]').click();
        return {active: document.querySelector('[data-start-group].active').dataset.startGroup,
          crumb: document.getElementById('startCrumb').textContent, cats: document.querySelectorAll('.start-cat').length};
      })()`);
      assert(back.active === 'all' && back.crumb === 'Apps' && back.cats === 5, 'return to Apps: ' + JSON.stringify(back));
    });

    await scenario('a crashing app is isolated to its window', async () => {
      await closeAllWindows();
      const res = await cdp.evaluate(`(() => {
        appRegistry.set('__crashy', { label: 'Crashy', icon: 'X', kind: 'app',
          create: () => ({ name: '__crashy', label: 'Crashy', mount() { throw new Error('boom from test'); } }) });
        const w = launch('__crashy');
        const card = document.querySelector('.win-crash');
        return {
          win: !!w,
          title: card ? card.querySelector('.win-crash-title').textContent : null,
          msg: card ? card.querySelector('.win-crash-msg').textContent : null,
          icons: document.querySelectorAll('.desktop-icon').length
        };
      })()`);
      assert(res.win === true, 'crash app window missing: ' + JSON.stringify(res));
      assert(/failed to start/.test(res.title || '') && /boom from test/.test(res.msg || ''),
        'crash card content: ' + JSON.stringify(res));
      assert(res.icons === 28, 'desktop icons survived: ' + res.icons);
      const opened = await cdp.evaluate(`__e2e.open('terminal', 'Terminal')`);
      assert(opened === true, 'terminal still opens after the crash: ' + opened);
      await waitFor(cdp, `document.querySelectorAll('.window').length >= 2`, 5000, 'terminal beside crash window');
      const closed = await cdp.evaluate(`(() => { const b = document.querySelector('.win-crash button'); if (!b) return false; b.click(); return true; })()`);
      assert(closed === true, 'crash card has a close button');
      await waitFor(cdp, `!document.querySelector('.win-crash')`, 5000, 'crash window closed');
      await closeAllWindows();
      await cdp.evaluate(`appRegistry.delete('__crashy')`);
    });

    await scenario('seed derives SHA-256 branches', async () => {
      await openApp('seed');
      await waitText('4 branches ·', 15000); // initial mount derive must finish first
      const input = '42|alice,bob|carol,dave';
      await set('[data-seed-input]', input);
      await click('Derive');
      try {
        await waitText('4 branches · 23 input byte(s)', 10000);
      } catch (e) {
        await set('[data-seed-input]', input);
        await click('Derive');
        await waitText('4 branches · 23 input byte(s)', 8000);
      }
      const t = await text();
      const digest = createHash('sha256').update(input).digest();
      const expect = [];
      for (let b = 0; b < 4; b++) {
        const [b0, b1, b2, b3] = digest.subarray(b * 4, b * 4 + 4);
        expect.push({
          intensity: (b0 % 1000) / 1000, bit: b1 & 1,
          ta: Math.floor((b2 * 360) / 256), tb: Math.floor((b3 * 360) / 256),
        });
      }
      for (let b = 0; b < 4; b++) {
        const e = expect[b];
        const row = new RegExp(
          `branch ${b + 1}\\s*\\|?\\s*intensity ${e.intensity.toFixed(3)}[\\s\\S]{0,40}?bit ${e.bit}[\\s\\S]{0,40}?θA ${e.ta}°[\\s\\S]{0,20}?θB ${e.tb}°`
        );
        assert(row.test(t.replace(/\n/g, ' | ')), `branch ${b + 1} mismatch (want ${JSON.stringify(e)})`);
      }
    });

    await scenario('circuit Bell preset gives 0.5/0.5 on 00 and 11', async () => {
      await openApp('circuits');
      await click('Bell');
      await click('Run');
      await waitText('RUN COMPLETE');
      const t = await text();
      assert(/"bits": "00",\s*"prob": 0\.49/.test(t) || /00\s*\|?\s*50\.0%/.test(t), 'no 00 at 50%');
      assert(/"bits": "11",\s*"prob": 0\.49/.test(t) || /11\s*\|?\s*50\.0%/.test(t), 'no 11 at 50%');
      assert(/"seq": \d+/.test(t), 'no receipt seq');
    });

    await scenario('circuit Grover-4 finds target in 3 iterations at 96.1%', async () => {
      await openApp('circuits');
      await click('Grover 4');
      await click('Run');
      await waitText('RUN COMPLETE');
      const t = await text();
      assert(/Grover\s*3\s*iter/i.test(t), 'iteration count wrong');
      assert(/"iterations": 3/.test(t), 'receipt iterations wrong');
      assert(/"target": "0101"/.test(t), 'target wrong');
      assert(/"targetProb": 0\.96/.test(t), 'targetProb not ~0.961');
      assert(/target 0101\s*[|:=]\s*\d+\/1024/.test(t), 'target hit line missing');
    });

    await scenario('interference hologram: click collapses, eraser restores fringes', async () => {
      await openApp('interference');
      await waitFor(cdp, `__e2e.text().includes('coherence 100%')`, 10000, 'interference live');
      const t0 = await text();
      assert(/path q0/.test(t0) && /x 1\.00 · y 0\.00 · z 0\.00/.test(t0), 'path vector should be the unit Bloch vector at start');
      const hit = await cdp.evaluate(`__e2e.hit(0.72, 0.62)`);
      assert(hit === 'ok', 'canvas click: ' + hit);
      await waitText('collapsed', 5000);
      assert(await cdp.evaluate(`__e2e.text().includes('coherence 0%')`), 'coherence should read 0% while collapsed');
      await click('Rephase');
      await waitFor(cdp, `__e2e.text().includes('coherence 100%')`, 8000, 'rephase coherence');
      await click('Path recorded');
      await waitFor(cdp, `__e2e.text().includes('coherence 0%')`, 8000, 'recorded coherence');
      let t = await text();
      assert(/CNOT/.test(t), 'circuit missing CNOT: ' + t.slice(0, 500));
      assert(/marker entangled/.test(t), 'panel should report marker entanglement');
      await click('Quantum eraser');
      await waitFor(cdp, `__e2e.text().includes('coherence 100%')`, 8000, 'eraser coherence');
      t = await text();
      assert(/marker measured X=/.test(t), 'panel should report marker measurement');
      assert(/H M_X/.test(t) || /M_X/.test(t), 'circuit missing eraser H');
      await click('Outcome +1');
      await waitFor(cdp, `__e2e.text().includes('X=−1')`, 8000, 'outcome -1');
      assert(/coherence 100%/.test(await text()), 'eraser should stay coherent after outcome flip');
      const t2 = await text();
      assert(/x -1\.00 · y 0\.00 · z 0\.00/.test(t2), 'path vector should flip to -x at π');
    });

    await scenario('vault-cluster migrates legacy localStorage once', async () => {
      await cdp.evaluate(`(() => {
        localStorage.setItem('qms_vc_nodes_v1', JSON.stringify({ 1: { alive: true }, 2: { alive: true }, 3: { alive: true }, 4: { alive: false } }));
        localStorage.setItem('qms_vc_files_v1', '{}');
        localStorage.setItem('qms_vc_v1_legacyfile_1', JSON.stringify({ fileShardB64: 'AAAA', keyShardB64: 'AAAA', ts: 1 }));
        return true;
      })()`);
      await openApp('vault-cluster');
      await waitFor(cdp, `__e2e.text().includes('3/4 online')`, 15000, 'migrated node state');
      const t = await text();
      assert(/Migrated legacy localStorage/.test(t), 'migration log line missing');
      await click('Reset cluster');
      await waitText('Cluster reset');
    });

    await scenario('vault-cluster survives 2 node kills and rejects old key', async () => {
      await openApp('vault-cluster');
      const payload = 'e2e payload · production pilot';
      await set('input[placeholder="evidence.txt"]', 'evidence.txt');
      await set('textarea', payload);
      await click('Write to cluster');
      await waitText('Written to 4 nodes');
      const meta = await cdp.evaluate(`(async () => {
        const files = await window.QMSVaultStore.getKV('files', {});
        const ids = Object.keys(files);
        const shards = ids.length ? (await window.QMSVaultStore.shardsFor(ids[0])).length : 0;
        return { ids, meta: files[ids[0]] || {}, shards };
      })()`);
      assert(meta.shards === 4, 'expected 4 shard records, got ' + meta.shards);
      assert(!('keyB64' in meta.meta) && !('ctB64' in meta.meta), 'metadata still stores key/ciphertext: ' + JSON.stringify(Object.keys(meta.meta)));
      assert(/50 B ciphertext|44 B ciphertext|4[0-9] B ciphertext/.test(await text()), 'no ciphertext size');
      await click('Kill', 2);
      await click('Kill', 3);
      await waitFor(cdp, `__e2e.text().includes('2/4 online')`, 10000, 'two nodes dead');
      await click('Read current', 1);
      await waitText('Read OK from 2 shard');
      const t = await text();
      assert(t.includes(payload), 'plaintext preview did not match');
      await click('Rotate key');
      await waitText('old ciphertext rejected');
      await waitText('new readback matches');
    });

    await scenario('vault-cluster persists shards and node state across reload', async () => {
      await closeAllWindows(); // empty workspace snapshot: no restore race
      const origin = await cdp.evaluate('performance.timeOrigin');
      await cdp.send('Page.reload', { ignoreCache: true });
      await waitFor(cdp, `performance.timeOrigin !== ${origin} && document.readyState === 'complete' && document.querySelectorAll('.desktop-icon').length > 0`, 30000, 'reload boot');
      await cdp.evaluate(UI_HELPERS);
      try { await openApp('vault-cluster'); } catch (e) {
        const dbg = await cdp.evaluate(`({icons: document.querySelectorAll('.desktop-icon').length, wins: Array.from(document.querySelectorAll('.window')).map(w => (w.innerText || '').slice(0, 30)), errs: window.__errs})`);
        throw new Error(e.message + ' | ' + JSON.stringify(dbg));
      }
      await waitFor(cdp, `__e2e.text().includes('2/4 online')`, 20000, 'node state restored');
      await waitFor(cdp, `__e2e.text().includes('Vault Cluster ready.')`, 20000, 'vault init complete');
      const vaultWins = () => cdp.evaluate(`Array.from(document.querySelectorAll('.window')).filter(w => ((w.querySelector('.win-title') || {}).innerText || '').includes('Vault Cluster')).length`);
      assert((await vaultWins()) === 1, 'expected one vault window, got ' + (await vaultWins()));
      await click('Read current', 1);
      try {
        await waitText('Read OK from 2 shard', 8000);
      } catch (e) {
        await click('Read current', 1);
        await waitText('Read OK from 2 shard', 8000);
      }
      const t = await text();
      if (!t.includes('e2e payload · production pilot')) {
        const dbg = await cdp.evaluate(`(async () => ({ files: Object.keys(await window.QMSVaultStore.getKV('files', {})), wins: Array.from(document.querySelectorAll('.window')).map(w => (w.innerText || '').slice(0, 18)) }))()`);
        throw new Error('payload not recovered after reload | ' + JSON.stringify(dbg) + ' | ' + t.slice(-300).replace(/\n/g, ' | '));
      }
      assert((await vaultWins()) === 1, 'vault window duplicated during read');
    });

    await scenario('vault bundle exports and imports across a reset', async () => {
      const dl = path.join(profile, 'downloads');
      await mkdir(dl, { recursive: true });
      try { await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl, eventsEnabled: true }); }
      catch (e) { await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dl }); }
      await openApp('vault-cluster');
      await waitFor(cdp, `__e2e.text().includes('Vault Cluster ready.')`, 20000, 'vault init');
      await click('Export bundle');
      await waitText('Exported vault bundle', 15000);
      let file = null;
      for (let i = 0; i < 60 && !file; i++) {
        const names = await readdir(dl).catch(() => []);
        file = names.find((n) => n.startsWith('qms-vault-') && n.endsWith('.json')) || null;
        if (!file) await new Promise((r) => setTimeout(r, 100));
      }
      assert(file, 'no bundle download appeared');
      const bundle = JSON.parse(await readFile(path.join(dl, file), 'utf8'));
      assert(bundle.format === 'qms-vault-bundle', 'bundle format ' + bundle.format);
      assert(Array.isArray(bundle.shards) && bundle.shards.length >= 4, 'bundle shards ' + (bundle.shards && bundle.shards.length));
      assert(Object.keys(bundle.kv.files || {}).length === 1, 'bundle file count');
      await click('Reset cluster');
      await waitText('Cluster reset', 10000);
      const doc = await cdp.send('DOM.getDocument', { depth: -1 });
      const q = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[data-import-file]' });
      assert(q.nodeId, 'import input not found');
      await cdp.send('DOM.setFileInputFiles', { files: [path.join(dl, file)], nodeId: q.nodeId });
      try {
        await waitText('Imported 1 file(s)', 5000);
      } catch (e) {
        await cdp.evaluate(`document.querySelector('input[data-import-file]').dispatchEvent(new Event('change', { bubbles: true }))`);
        await waitText('Imported 1 file(s)', 8000);
      }
      await click('Read current', 1);
      await waitText('Read OK from 2 shard', 10000);
      const t = await text();
      assert(t.includes('e2e payload · production pilot'), 'payload not recovered from imported bundle');
      assert(t.includes('2/4 online'), 'imported node state not applied');
    });

    await scenario('qkd derives a key, encrypts, rotates and rejects old ciphertext', async () => {
      await openApp('qkd');
      await click('Run ceremony (no Eve)');
      await waitText('BB84 accepted');
      const t0 = await text();
      assert(/QBER 0\.00%/.test(t0), 'QBER not zero');
      await set('input[placeholder*="Alice sends"]', 'pilot message');
      await click('Send');
      await waitText('decrypted · same key');
      await click('Rotate key');
      await waitText('old ciphertext rejected by the new key');
      await set('input[placeholder*="Alice sends"]', 'after rotation');
      await click('Send');
      await waitFor(cdp, `(__e2e.text().match(/decrypted · same key/g) || []).length >= 2`, 10000, 'second decrypt');
    });

    await scenario('scheduler comparison matches RR q=4 metrics', async () => {
      await openApp('scheduler');
      await click('Compare');
      await waitText('Comparison receipt');
      const t = (await text()).replace(/[\n\t]/g, ' | ');
      const m = t.match(/RR q=4\s*\|\s*17\.0\s*\|\s*24\.5\s*\|\s*8\.0\s*\|\s*0\.13\s*\|\s*100\.0%\s*\|\s*10/);
      assert(m, 'RR q=4 row mismatch: ' + (t.match(/RR q=4[^|]*\|[^|]*\|[^|]*\|[^|]*/) || ['none'])[0]);
      assert(/SJF\s*\|\s*10\.0\s*\|\s*17\.5/.test(t), 'SJF row mismatch');
    });

    await scenario('cluster map-reduce verifies and freezes completed elapsed', async () => {
      await openApp('cluster');
      await click('Start coordinator');
      await waitFor(cdp, `Array.from(__e2e.win().querySelectorAll('button')).some(b => b.innerText.trim() === 'Leave coordinator')`, 10000, 'coordinator role');
      await new Promise((r) => setTimeout(r, 300));
      await click('Run map-reduce');
      await waitText('job complete in', 30000);
      await waitFor(cdp, `__e2e.text().includes('verify PASS')`, 30000, 'verify PASS');
      const t = await text();
      assert(/300,000 tokens/.test(t), 'token total missing');
      const e1 = t.match(/job complete in ([\d.]+) (ms|s)/);
      assert(e1, 'no completion line');
      await new Promise((r) => setTimeout(r, 3000));
      const t2 = await text();
      const e2 = t2.match(/job complete in ([\d.]+) (ms|s)/);
      assert(e2 && e1[0] === e2[0], `completed elapsed moved: "${e1[0]}" -> "${e2 && e2[0]}"`);
    });

    await scenario('self-heal restores baseline and verifies', async () => {
      await openApp('selfheal');
      await click('Run auto incident');
      try {
        await waitFor(cdp, `__e2e.text().toLowerCase().includes('restore verified')`, 30000, 'self-heal result');
      } catch (e) {
        throw new Error(e.message + ' | tail: ' + (await text()).slice(-500).replace(/\n/g, ' | '));
      }
      try {
        await waitFor(cdp, `(() => { const t = __e2e.text().replace(/\\s+/g, ' '); return /Drift none/i.test(t); })()`, 8000, 'drift clears');
      } catch (e) {
        throw new Error('drift did not clear after restore: ' + (await text()).slice(-300).replace(/\n/g, ' | '));
      }
      const t = await text();
      assert(/restore verified/i.test(t), 'no restore-verified result');
      assert(/Baseline 3 files/.test(t), 'baseline file count missing');
    });

    await scenario('hybrid compare ranks three embeddings', async () => {
      await openApp('terminal');
      await cdp.evaluate(`(() => {
        const i = document.querySelector('.terminal-input');
        if (!i) return false;
        i.focus();
        i.value = 'hybrid compare demo 10 16 1';
        i.dispatchEvent(new Event('input', { bubbles: true }));
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        return true;
      })()`);
      await waitFor(cdp, `document.querySelector('.windows-layer').innerText.includes('compare finished')`, 60000, 'hybrid compare');
      const t = await cdp.evaluate(`document.querySelector('.windows-layer').innerText`);
      assert(/quantum-train:/.test(t), 'quantum-train row missing');
      assert(/val loss ranking/.test(t), 'ranking missing');
      assert(/not a claim of a general quantum advantage/.test(t), 'caveat missing');
    });

    await scenario('agent plans a cold goal and writes a real file', async () => {
      await openApp('terminal');
      const send = async (line) => cdp.evaluate(`(() => {
        const i = document.querySelector('.terminal-input');
        if (!i) return false;
        i.focus();
        i.value = ${JSON.stringify(line)};
        i.dispatchEvent(new Event('input', { bubbles: true }));
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        return true;
      })()`);
      await send('agent run put the text E2E AGENT into /tmp/agente2e/note.txt and read /tmp/agente2e/note.txt');
      await waitFor(cdp, `document.querySelector('.windows-layer').innerText.includes('finished in 3 step(s)')`, 30000, 'agent plan run');
      await send('cat /tmp/agente2e/note.txt');
      await waitFor(cdp, `document.querySelector('.windows-layer').innerText.includes('E2E AGENT')`, 10000, 'agent file contents');
      await send('agent eval plan');
      await waitFor(cdp, `document.querySelector('.windows-layer').innerText.includes('score: 8/8')`, 30000, 'agent plan eval');
      await send('agent run open the calculator');
      await waitFor(cdp, `Array.from(document.querySelectorAll('.win-title')).some(e => e.innerText.includes('Calculator'))`, 10000, 'agent opened Calculator');
      await send('agent run run help');
      await waitFor(cdp, `document.querySelector('.terminal-output').innerText.includes('QMinSky OS commands')`, 10000, 'agent ran help');
      await send('agent run compute 6 * 7');
      await waitFor(cdp, `document.querySelector('.terminal-output').innerText.includes('O: 42')`, 15000, 'agent drove the Calculator');
    });

    await scenario('tasks shows live processes and ticks', async () => {
      await openApp('sysinfo');
      const t1 = await text();
      const m1 = t1.match(/step A (\d+)/);
      assert(m1, 'tick counter missing');
      await new Promise((r) => setTimeout(r, 1500));
      const t2 = await text();
      const m2 = t2.match(/step A (\d+)/);
      assert(m2 && Number(m2[1]) > Number(m1[1]), 'tick did not advance');
      assert(/PROCESSES \(\d+\)/i.test(t2), 'process table missing');
    });

    await scenario('qminsky dual-bank machine advances', async () => {
      await openApp('qminsky');
      const norm = (s) => s.replace(/[\n\t]/g, ' | ');
      const t1 = norm(await text());
      const m1 = t1.match(/CALLS\s*\|\s*A (\d+) · B (\d+)/);
      assert(m1, 'call counters missing');
      // Poll for the counter instead of one fixed 1.5 s sleep, so a
      // loaded CI box or a slow frame can't race the machine forward.
      let advanced = false;
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 250));
        const t2 = norm(await text());
        const m2 = t2.match(/CALLS\s*\|\s*A (\d+) · B (\d+)/);
        if (m2 && Number(m2[1]) > Number(m1[1])) { advanced = true; break; }
      }
      assert(advanced, 'call counter did not advance');
    });

    await scenario('live field is wired to the qsim and toggles', async () => {
      await openApp('terminal');
      const send = async (line) => cdp.evaluate(`(() => {
        const i = document.querySelector('.terminal-input');
        if (!i) return false;
        i.focus();
        i.value = ${JSON.stringify(line)};
        i.dispatchEvent(new Event('input', { bubbles: true }));
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        return true;
      })()`);
      await send('field status');
      await waitFor(cdp, `document.querySelector('.terminal-output').innerText.includes('webgl2 yes')`, 10000, 'field status');
      const s = await cdp.evaluate('JSON.stringify(window.QMSField && QMSField.stats())');
      const st = JSON.parse(s);
      assert(st && st.amps >= 2, 'field has no live amplitudes: ' + s);
      await send('field off');
      await waitFor(cdp, `!document.getElementById('osField').classList.contains('on')`, 5000, 'field off');
      await send('field on');
      await waitFor(cdp, `document.getElementById('osField').classList.contains('on')`, 5000, 'field on');
    });

    await scenario('nebula renders a live WebGL state field', async () => {
      await openApp('nebula');
      await waitFor(cdp, `!!document.querySelector('.nebula-canvas')`, 10000, 'nebula canvas');
      // the HUD ticks every 400 ms and only shows amps after the first batch
      await waitFor(cdp, `/\\d+ basis states/.test((document.querySelector('.nebula-host') || {}).innerText || '')`, 10000, 'nebula live amps');
      const s = await cdp.evaluate(`(() => {
        const c = document.querySelector('.nebula-canvas');
        const gl = c && c.getContext('webgl2');
        return JSON.stringify({ w: c ? c.width : 0, gl: !!gl, hud: (document.querySelector('.nebula-host') || {}).innerText || '' });
      })()`);
      const st = JSON.parse(s);
      assert(st.gl, 'nebula has no WebGL2 context');
      assert(st.w > 10, 'nebula canvas has no size: ' + st.w);
      assert(/\d+ basis states/.test(st.hud), 'nebula HUD has no basis states: ' + st.hud);
    });

    await scenario('3d desktop tilts the window layer and restores', async () => {
      await openApp('terminal');
      const send = async (line) => cdp.evaluate(`(() => {
        const i = document.querySelector('.terminal-input');
        if (!i) return false;
        i.focus();
        i.value = ${JSON.stringify(line)};
        i.dispatchEvent(new Event('input', { bubbles: true }));
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
        return true;
      })()`);
      await send('3d on');
      await waitFor(cdp, `document.getElementById('desktop').classList.contains('d3d')`, 5000, '3d on');
      await waitFor(cdp, `/perspective\\(/.test((document.querySelector('.windows-layer') || {}).style.transform || '')`, 5000, 'layer 3d transform');
      const wt = await cdp.evaluate(`(document.querySelector('.windows-layer .window') || {}).style.transform || ''`);
      assert(/translateZ\(/.test(wt), 'window has no depth transform: ' + wt);
      await send('3d off');
      await waitFor(cdp, `!document.getElementById('desktop').classList.contains('d3d')`, 5000, '3d off');
      const cleared = await cdp.evaluate(`(document.querySelector('.windows-layer') || {}).style.transform || ''`);
      assert(cleared === '', 'layer transform not cleared: ' + cleared);
    });

    await scenario('retro cluster console mounts and reports state', async () => {
      await openApp('retro');
      await waitFor(cdp, `!!document.querySelector('.retro-app')`, 10000, 'retro window');
      // live service if one is running on :8791, otherwise the offline hint —
      // both are valid mounts; the live path is covered by the host tests.
      await waitFor(cdp, `/ready|loading|offline/.test((document.querySelector('[data-state]') || {}).textContent || '')`, 10000, 'retro state');
      const t = await cdp.evaluate(`(document.querySelector('.retro-app') || {}).innerText || ''`);
      assert(/qdozer 2\.1\.0/.test(t), 'retro header missing');
      assert(/Solve/.test(t), 'retro controls missing');
      const state = await cdp.evaluate(`((document.querySelector('[data-state]') || {}).textContent || '')`);
      if (/^ready/.test(state)) {
        // Live path: solve aspirin and require a rendered route with steps.
        await cdp.evaluate(`(() => {
          const i = document.querySelector('[data-smiles]');
          i.value = 'CC(=O)Oc1ccccc1C(=O)O';
          i.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-solve]').click();
          return true;
        })()`);
        await waitFor(cdp, `/route found/.test((document.querySelector('[data-route-state]') || {}).textContent || '')`, 25000, 'retro route');
        const steps = await cdp.evaluate(`document.querySelectorAll('.retro-step-rule').length`);
        assert(steps > 0, 'retro route rendered no steps');
      } else {
        assert(/offline/.test(state), 'retro neither ready nor offline: ' + state);
      }
    });

    if (WITH_QNN) {
      await scenario('qnn trains to completion', async () => {
        await openApp('qnn');
        await click('Train');
        await waitFor(cdp, `__e2e.text().includes('done ·')`, 180000, 'qnn done');
        const t = await text();
        const m = t.match(/val ([\d.]+)% · test ([\d.]+)%/);
        assert(m, 'no val/test line');
        assert(Number(m[2]) >= 80, 'test accuracy ' + m[2] + '% < 80%');
      });
    }

    await scenario('audit app verifies and pins the chain', async () => {
      await openApp('audit');
      await waitFor(cdp, `__e2e.text().includes('chain OK')`, 15000, 'audit status');
      await click('Pin head');
      await waitFor(cdp, `/pin: count \\d+/.test(__e2e.text())`, 10000, 'head pin written');
      await click('Verify pinned');
      await waitText('Verified:', 10000);
      const t = await text();
      assert(/chain OK/.test(t), 'chain not OK after pin verify');
    });

    await scenario('audit chain verifies after the run', async () => {
      const v = await cdp.evaluate('__e2e.audit()');
      assert(v && v.ok === true, 'audit verify failed: ' + JSON.stringify(v));
      assert(v.errors && v.errors.length === 0, 'audit errors: ' + JSON.stringify(v.errors));
      assert(v.count > 0, 'audit ledger empty');
    });

    await scenario('window snapping: Ctrl+Arrow halves/maximize/restore, drag quarter', async () => {
      await openApp('retro');
      await waitFor(cdp, `!!document.querySelector('.retro-app')`, 10000, 'retro window');

      // Park the retro window at the layer centre (always a free zone) with a
      // synthetic drag, and record the free rect it came from.
      const s0 = await cdp.evaluate(`(() => {
        const w = OS.windows.filter(w => w.app.label === 'Retro Cluster').pop();
        const layer = document.querySelector('.windows-layer');
        const cx = layer.clientWidth / 2, cy = layer.clientHeight / 2;
        const r = w.el.getBoundingClientRect();
        const tb = w.titlebar;
        const ev = (type, x, y, buttons) => new PointerEvent(type, {clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, buttons, pointerId: 31337, pointerType: 'mouse'});
        tb.dispatchEvent(ev('pointerdown', r.left + 80, r.top + 17, 1));
        for (let i = 1; i <= 12; i++) tb.dispatchEvent(ev('pointermove',
          Math.round(r.left + 80 + (cx - (r.left + 80)) * i / 12),
          Math.round(r.top + 17 + (cy - (r.top + 17)) * i / 12), 1));
        tb.dispatchEvent(ev('pointerup', cx, cy, 0));
        return {layerW: layer.clientWidth, layerH: layer.clientHeight, rail: layer.clientWidth >= 700 ? 150 : 0,
                snapped: !!w.snapRect,
                free: {l: w.el.offsetLeft, t: w.el.offsetTop, w: w.el.offsetWidth, h: w.el.offsetHeight}};
      })()`);
      assert(!s0.snapped, 'setup drag did not park the window free: ' + JSON.stringify(s0));
      assert(s0.free.w > 200, 'retro window did not park free: ' + JSON.stringify(s0.free));

      const press = async (key) => {
        await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', {key: ${JSON.stringify(key)}, ctrlKey: true, bubbles: true}))`);
      };
      const snapState = `(() => {
        const w = OS.windows.filter(w => w.app.label === 'Retro Cluster').pop();
        const layer = document.querySelector('.windows-layer');
        const rail = layer.clientWidth >= 700 ? 150 : 0;
        return {l: w.el.offsetLeft, t: w.el.offsetTop, w: w.el.offsetWidth, h: w.el.offsetHeight,
                max: w.maximized, snap: w.snapRect, free: w.freeRect, prev: w.prevRect,
                layerW: layer.clientWidth, layerH: layer.clientHeight, rail};
      })()`;

      await press('ArrowLeft');
      const L = await cdp.evaluate(snapState);
      const halfW = Math.floor((L.layerW - L.rail - 16 - 8) / 2);
      assert(Math.abs(L.w - halfW) <= 1 && Math.abs(L.l - L.rail) <= 1, 'Ctrl+Left did not snap left: ' + JSON.stringify(L));
      assert(L.snap && Math.abs(L.snap.width - halfW) <= 1, 'snapRect is not the left half: ' + JSON.stringify(L.snap));

      await press('ArrowUp');
      const U = await cdp.evaluate(snapState);
      const expMaxW = Math.max(240, U.layerW - U.rail - 24);
      const expMaxL = Math.min(U.rail + 12, Math.max(0, U.layerW - expMaxW - 12));
      assert(U.max && Math.abs(U.w - expMaxW) <= 1 && Math.abs(U.l - expMaxL) <= 1 && Math.abs(U.t - 60) <= 1,
        'Ctrl+Up did not maximize rail-clear: ' + JSON.stringify(U));

      await press('ArrowDown');
      const D = await cdp.evaluate(snapState);
      assert(!D.max && !D.snap, 'Ctrl+Down did not restore: ' + JSON.stringify(D));
      assert(Math.abs(D.l - s0.free.l) <= 1 && Math.abs(D.t - s0.free.t) <= 1 &&
             Math.abs(D.w - s0.free.w) <= 1 && Math.abs(D.h - s0.free.h) <= 1,
             'restore did not return to the free rect: ' + JSON.stringify(D) + ' vs ' + JSON.stringify(s0.free));

      // Drag to the top-left quarter and check the ghost preview before release.
      const q = await cdp.evaluate(`(() => {
        const w = OS.windows.filter(w => w.app.label === 'Retro Cluster').pop();
        const layer = document.querySelector('.windows-layer');
        const tx = 120, ty = Math.min(140, Math.floor(layer.clientHeight * 0.3));
        const r = w.el.getBoundingClientRect();
        const before = [w.el.offsetLeft, w.el.offsetTop, w.el.offsetWidth, w.el.offsetHeight];
        const tb = w.titlebar;
        const ev = (type, x, y, buttons) => new PointerEvent(type, {clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, buttons, pointerId: 31338, pointerType: 'mouse'});
        tb.dispatchEvent(ev('pointerdown', r.left + 80, r.top + 17, 1));
        for (let i = 1; i <= 8; i++) tb.dispatchEvent(ev('pointermove',
          Math.round(r.left + 80 - (r.left + 80 - tx) * i / 8),
          Math.round(r.top + 17 - (r.top + 17 - ty) * i / 8), 1));
        const p = document.querySelector('.snap-preview');
        const mid = {hidden: p.hidden, left: p.style.left, width: p.style.width};
        for (let i = 9; i <= 16; i++) tb.dispatchEvent(ev('pointermove', tx, ty, 1));
        tb.dispatchEvent(ev('pointerup', tx, ty, 0));
        return {mid, before, rect: [w.el.offsetLeft, w.el.offsetTop, w.el.offsetWidth, w.el.offsetHeight], snap: w.snapRect, free: w.freeRect};
      })()`);
      assert(!q.mid.hidden && q.mid.left === s0.rail + 'px', 'snap preview not shown for quarter: ' + JSON.stringify(q.mid));
      assert(q.snap && q.snap.width < q.before[2] && q.snap.height < q.before[3], 'quarter snap not applied: ' + JSON.stringify(q));
      assert(Math.abs(q.free.left - q.before[0]) <= 2 && Math.abs(q.free.top - q.before[1]) <= 2 && Math.abs(q.free.width - q.before[2]) <= 2 && Math.abs(q.free.height - q.before[3]) <= 2, 'quarter freeRect is not the pre-drag rect: ' + JSON.stringify(q.free) + ' vs ' + JSON.stringify(q.before));
    });

    await scenario('no uncaught page errors', async () => {
      const errs = await cdp.evaluate('window.__errs || []');
      assert(errs.length === 0, JSON.stringify(errs.slice(0, 5)));
    });

    const report = {
      ts: new Date().toISOString(),
      chrome: chrome,
      base: base,
      withQnn: WITH_QNN,
      results,
      ok: results.every((r) => r.ok),
      chromeErrors: cdp.errors.slice(0, 10),
    };
    await mkdir(path.join(HERE, 'out'), { recursive: true });
    await writeFile(path.join(HERE, 'out', 'report.json'), JSON.stringify(report, null, 2));
    if (!report.ok) {
      console.log('\nFAILED');
      process.exitCode = 1;
    } else {
      console.log(`\nOK — ${results.length} scenarios passed`);
    }
  } finally {
    await cleanup();
  }
}

main().catch(async (e) => {
  console.error('E2E runner error:', e.message);
  process.exitCode = 2;
});