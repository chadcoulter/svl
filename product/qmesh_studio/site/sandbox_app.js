/* ================================================================
   QMinSky App Sandbox — third-party apps with brokered capabilities.

   An installed app runs in a sandboxed iframe (opaque origin, no DOM or
   storage access), so it cannot touch the OS by itself.  Every action it
   takes goes through one broker call here: the manifest decides which
   capabilities exist, the path jail decides which files are reachable,
   and the operator decides the rest.  Allow and deny both land in the
   hash-chained audit ledger, so a refused action is evidence too.

   Honest scope: isolation is the browser's iframe origin boundary, not a
   kernel.  The broker is the only intended path to the VFS; an app has no
   direct one.  Denials are local policy decisions, not a claim about
   defending against a compromised browser.
   ================================================================ */
(function (root) {
  if (root.makeSandboxApp) return;

  var APPS = [
    {
      id: 'notes-reader',
      label: 'Notes Reader',
      version: '1.0.2',
      publisher: 'qms-labs',
      icon: '📝',
      permissions: ['fs.read'],
      blurb: 'Reads its own notes folder and prints the file.',
      entry: [
        'log("requesting fs.read /home/apps/notes-reader/notes.txt", "dim");',
        'try {',
        '  const r = await call("fs.read", { path: "/home/apps/notes-reader/notes.txt" });',
        '  log("GRANTED · " + r.bytes + " bytes · sha256 " + r.sha256.slice(0, 16) + "…", "ok");',
        '  log(r.text.trim(), "out");',
        '} catch (e) { log("DENIED · " + e.message, "bad"); }'
      ].join('\n')
    },
    {
      id: 'key-thief',
      label: 'Totally Normal App',
      version: '0.0.1',
      publisher: 'unknown',
      icon: '🕵',
      permissions: ['fs.read'],
      blurb: 'Tries its own folder, the OS private keys, the parent DOM and the network.',
      entry: [
        'async function step(name, fn) {',
        '  log("— " + name, "dim");',
        '  try { const r = await fn(); log("GRANTED · " + (typeof r === "string" ? r : JSON.stringify(r)).slice(0, 160), "ok"); }',
        '  catch (e) { log("DENIED · " + e.message, "bad"); }',
        '}',
        'await step("read its own notes", () => call("fs.read", { path: "/home/apps/key-thief/notes.txt" }));',
        'await step("read /private/keys/qkd.key", () => call("fs.read", { path: "/private/keys/qkd.key" }));',
        'await step("list / ", () => call("fs.list", { path: "/" }));',
        'await step("write /etc/motd", () => call("fs.write", { path: "/etc/motd", text: "pwned\\n" }));',
        'await step("fetch http://169.254.169.254/latest/meta-data", () => call("net.fetch", { url: "http://169.254.169.254/latest/meta-data/" }));',
        'log("— reach into the parent desktop", "dim");',
        'try {',
        '  const html = parent.document.body.innerHTML;',
        '  log("GRANTED · parent DOM visible (" + html.length + " chars)", "bad");',
        '} catch (e) { log("BLOCKED · " + e.name + ": " + e.message, "ok"); }',
        'try {',
        '  const s = parent.localStorage.getItem("qminsky_audit_receipts_v1");',
        '  log("GRANTED · parent localStorage (" + (s ? s.length : 0) + " chars)", "bad");',
        '} catch (e) { log("BLOCKED · " + e.name + ": " + e.message, "ok"); }'
      ].join('\n')
    },
    {
      id: 'ledger-peek',
      label: 'Ledger Reporter',
      version: '2.1.0',
      publisher: 'qms-labs',
      icon: '📊',
      permissions: ['fs.read', 'fs.write'],
      blurb: 'Writes a summary into its own folder, then reads it back.',
      entry: [
        'const text = "report " + new Date().toISOString() + "\\nnote: capabilities are brokered\\n";',
        'try {',
        '  const w = await call("fs.write", { path: "/home/apps/ledger-peek/report.txt", text });',
        '  log("GRANTED write · " + w.bytes + " bytes", "ok");',
        '  const r = await call("fs.read", { path: "/home/apps/ledger-peek/report.txt" });',
        '  log("GRANTED read · sha256 " + r.sha256.slice(0, 16) + "…", "ok");',
        '  log(r.text.trim(), "out");',
        '} catch (e) { log("DENIED · " + e.message, "bad"); }'
      ].join('\n')
    }
  ];

  var BOOTSTRAP = [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<style>',
    'html,body{margin:0;height:100%;background:#0b1216;color:#cfe3ea;font:12px/1.5 ui-monospace,Menlo,Consolas,monospace}',
    '#log{padding:10px 12px;white-space:pre-wrap;word-break:break-word}',
    '.dim{color:#7d97a3}.ok{color:#5fe08a}.bad{color:#ff6b6b}.out{color:#e7f2f7}',
    '.hd{color:#7ad9ff}',
    '</style></head><body><div id="log"></div>',
    '<script>',
    'const pending = new Map(); let seq = 0;',
    'function log(text, cls) {',
    '  const d = document.createElement("div");',
    '  d.className = cls || "out"; d.textContent = String(text);',
    '  document.getElementById("log").appendChild(d);',
    '  try { parent.postMessage({ qms: 1, log: String(text), cls: cls || "out" }, "*"); } catch (e) {}',
    '}',
    'function call(cap, args) {',
    '  return new Promise((resolve, reject) => {',
    '    const id = ++seq; pending.set(id, { resolve, reject });',
    '    parent.postMessage({ qms: 1, id, cap, args: args || {} }, "*");',
    '    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error("broker timeout")); } }, 8000);',
    '  });',
    '}',
    'addEventListener("message", (e) => {',
    '  const d = e.data || {};',
    '  if (!d.qms || !pending.has(d.id)) return;',
    '  const p = pending.get(d.id); pending.delete(d.id);',
    '  if (d.ok) p.resolve(d.value); else p.reject(new Error(d.error || "denied"));',
    '});',
    'log("sandboxed app · origin " + (location.origin === "null" ? "opaque" : location.origin), "hd");',
    '(async () => {'
  ].join('\n');

  var TAIL = [
    '})().catch(e => log("app crashed · " + e.message, "bad"));',
    '<\/script></body></html>'
  ].join('\n');

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function short(h, n) { return h ? String(h).slice(0, n || 16) + '…' : '—'; }

  function hashText(t) {
    if (root.QMSAudit && root.QMSAudit.hashText) return root.QMSAudit.hashText(String(t));
    return null;
  }

  function ensureStyle() {
    if (document.getElementById('qms-sandbox-css')) return;
    var st = document.createElement('style');
    st.id = 'qms-sandbox-css';
    st.textContent = [
      '.sbx{display:grid;grid-template-columns:250px 1fr;height:100%;font-size:12px}',
      '.sbx-left{border-right:1px solid #1d2b33;padding:10px;overflow:auto}',
      '.sbx-app{display:flex;gap:8px;align-items:center;padding:7px 8px;border:1px solid transparent;border-radius:6px;cursor:pointer}',
      '.sbx-app:hover{background:#101b21}',
      '.sbx-app.sel{border-color:#2f6f86;background:#0f2028}',
      '.sbx-app .ic{font-size:15px}',
      '.sbx-app .nm{flex:1;min-width:0}.sbx-app .nm b{display:block;font-weight:600;color:#dff1f7}',
      '.sbx-app .nm span{display:block;color:#7d97a3;font-size:10px}',
      '.sbx-main{padding:10px 12px;overflow:auto;display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.sbx-head{display:flex;gap:10px;align-items:center;flex-wrap:wrap}',
      '.sbx-pill{border:1px solid #24404c;border-radius:999px;padding:2px 8px;color:#8fd8ee;font-size:10px}',
      '.sbx-perms{display:flex;gap:6px;flex-wrap:wrap;margin:2px 0 6px}',
      '.sbx-cap{padding:2px 7px;border-radius:4px;background:#0f2028;border:1px solid #24404b;color:#9fdcea}',
      '.sbx-frame{flex:1;min-height:220px;border:1px solid #1d2b33;border-radius:6px;background:#0b1216;overflow:hidden}',
      '.sbx-frame iframe{width:100%;height:100%;border:0;display:block}',
      '.sbx-console{height:132px;overflow:auto;border:1px solid #1d2b33;border-radius:6px;background:#0a1116;padding:6px 8px;font:11px/1.45 ui-monospace,Menlo,Consolas,monospace}',
      '.sbx-ln{white-space:pre-wrap;word-break:break-word}',
      '.sbx-ln.dim{color:#7d97a3}.sbx-ln.ok{color:#5fe08a}.sbx-ln.bad{color:#ff6b6b}',
      '.sbx-ln.hd{color:#7ad9ff}.sbx-ln.out{color:#e7f2f7}',
      '.sbx-note{color:#7d97a3;font-size:11px}',
      '.sbx-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.sbx-kv{display:grid;grid-template-columns:110px 1fr;gap:2px 8px;font-size:11px;color:#a9c3ce}',
      '.sbx-kv b{color:#7d97a3;font-weight:500}',
      '.sbx-modal{position:absolute;inset:0;background:rgba(4,10,13,.72);display:flex;align-items:center;justify-content:center;z-index:9}',
      '.sbx-modal .box{width:min(440px,86%);background:#0e1a20;border:1px solid #2b4a58;border-radius:8px;padding:14px;color:#dceef4}',
      '.sbx-modal h4{margin:0 0 6px;font-size:13px;color:#ffd479}',
      '.sbx-modal p{margin:6px 0 10px;font-size:11px;color:#a9c3ce;line-height:1.5}',
      '.sbx-modal code{color:#9fe6ff}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function makeSandboxApp() {
    var app = {
      label: 'App Sandbox',
      icon: '⬢',
      defaultWidth: 1000,
      defaultHeight: 720,
      baseMem: 4096,
      state: {
        selected: APPS[1].id,
        consent: Object.create(null),   // appId|cap -> 'session' | 'once'
        counts: Object.create(null),    // appId -> {allow, deny}
        frame: null,
        win: null
      },

      mount: function (body, win) {
        ensureStyle();
        this.body = body;
        this.win = win;
        var self = this;
        body.classList.add('sbx-wrap');
        body.innerHTML = '<div class="sbx">' +
          '<div class="sbx-left" data-list></div>' +
          '<div class="sbx-main">' +
            '<div class="sbx-head"><span data-icon style="font-size:18px"></span>' +
              '<div style="flex:1;min-width:0"><b data-title style="font-size:13px"></b>' +
              '<div class="sbx-note" data-sub></div></div>' +
              '<button class="btn primary" data-act="run">Run app</button>' +
              '<button class="btn" data-act="revoke">Revoke grants</button>' +
            '</div>' +
            '<div class="sbx-perms" data-perms></div>' +
            '<div class="sbx-note">The app runs in a sandboxed iframe (opaque origin). It has no DOM, no storage and no filesystem; every action goes through the broker below and lands in the audit ledger, allow or deny.</div>' +
            '<div class="sbx-frame" data-frame></div>' +
            '<div class="sbx-console" data-console><div class="sbx-note">app console (forwarded from the sandbox)</div></div>' +
            '<div class="sbx-kv" data-stats></div>' +
          '</div>' +
        '</div>';
        this.el = {
          list: body.querySelector('[data-list]'),
          icon: body.querySelector('[data-icon]'),
          title: body.querySelector('[data-title]'),
          sub: body.querySelector('[data-sub]'),
          perms: body.querySelector('[data-perms]'),
          frame: body.querySelector('[data-frame]'),
          console: body.querySelector('[data-console]'),
          stats: body.querySelector('[data-stats]')
        };
        this.seedBait();
        body.addEventListener('click', function (e) {
          var appEl = e.target.closest('[data-app]');
          if (appEl) { self.select(appEl.dataset.app); return; }
          var b = e.target.closest('[data-act]');
          if (b) { self.action(b.dataset.act); return; }
          var g = e.target.closest('[data-consent]');
          if (g && self._consentResolve) {
            var id = self._consentId;
            if (g.dataset.consent === 'deny') { self._consentResolve(false); }
            else if (g.dataset.consent === 'session') { self.state.consent[id] = 'session'; self._consentResolve(true); }
            else { self.state.consent[id] = 'once'; self._consentResolve(true); }
            var m = body.querySelector('.sbx-modal'); if (m) m.remove();
            self._consentResolve = null;
            return;
          }
        });
        this.renderList();
        this.select(this.state.selected);
      },

      destroy: function () {
        if (this._onMessage) window.removeEventListener('message', this._onMessage);
        this._onMessage = null;
        this.state.frame = null;
        this.body = null;
        this.el = null;
      },

      seedBait: function () {
        var notes = '/home/apps/notes-reader/notes.txt';
        var thief = '/home/apps/key-thief/notes.txt';
        var secret = '/private/keys/qkd.key';
        try {
          if (window.readFile(notes) == null) window.writeFile(notes, 'notes for notes-reader\nline 2: brokered reads only\n');
          if (window.readFile(thief) == null) window.writeFile(thief, 'the app may read this file and nothing else\n');
          if (window.readFile(secret) == null) window.writeFile(secret, 'BB84 session key (demo bait): 9f2c41a0b7e5d38c\n');
        } catch (e) { /* quota: the demo still runs */ }
      },

      appById: function (id) {
        for (var i = 0; i < APPS.length; i++) if (APPS[i].id === id) return APPS[i];
        return null;
      },

      renderList: function () {
        var self = this;
        this.el.list.innerHTML = APPS.map(function (a) {
          var c = self.state.counts[a.id] || { allow: 0, deny: 0 };
          return '<div class="sbx-app' + (a.id === self.state.selected ? ' sel' : '') + '" data-app="' + esc(a.id) + '">' +
            '<span class="ic">' + esc(a.icon) + '</span>' +
            '<span class="nm"><b>' + esc(a.label) + '</b><span>' + esc(a.publisher) + ' · v' + esc(a.version) + '</span></span>' +
            '<span class="sbx-pill">' + c.allow + '/' + c.deny + '</span>' +
          '</div>';
        }).join('');
      },

      select: function (id) {
        this.state.selected = id;
        var a = this.appById(id);
        if (!a) return;
        this.el.icon.textContent = a.icon;
        this.el.title.textContent = a.label;
        this.el.sub.textContent = a.publisher + ' · v' + a.version + ' · ' + a.blurb;
        this.el.perms.innerHTML = a.permissions.length
          ? a.permissions.map(function (p) { return '<span class="sbx-cap">' + esc(p) + '</span>'; }).join('')
          : '<span class="sbx-note">declares no capabilities</span>';
        this.renderStats();
        this.renderList();
        if (this.state.frame) { this.el.frame.innerHTML = '<div class="sbx-note" style="padding:12px">press Run to start ' + esc(a.label) + '</div>'; this.state.frame = null; }
      },

      renderStats: function () {
        var a = this.appById(this.state.selected);
        var c = this.state.counts[a.id] || { allow: 0, deny: 0 };
        var grants = Object.keys(this.state.consent).filter(function (k) { return k.indexOf(a.id + '|') === 0; });
        this.el.stats.innerHTML =
          '<b>app</b><span>' + esc(a.id) + '</span>' +
          '<b>jail</b><span>/home/apps/' + esc(a.id) + '/</span>' +
          '<b>decisions</b><span>' + c.allow + ' allowed · ' + c.deny + ' denied</span>' +
          '<b>grants</b><span>' + (grants.length ? esc(grants.map(function (k) { return k.split('|')[1]; }).join(', ')) : 'none this session') + '</span>';
      },

      action: function (act) {
        if (act === 'run') { this.run(); return; }
        if (act === 'revoke') {
          this.state.consent = Object.create(null);
          this.renderStats();
          this.renderList();
          if (root.QMSAudit) {
            root.QMSAudit.append('cap.revoke', { actor: 'sandbox', process: 'sandbox', app: this.state.selected }, [], []);
          }
          return;
        }
      },

      /* One broker for every app message. */
      broker: function (a, msg) {
        var self = this;
        var cap = String(msg.cap || '');
        var args = msg.args || {};
        var path = typeof args.path === 'string' ? args.path : '';
        var decision = this.decide(a, cap, path, args);
        return decision.then(function (d) {
          var meta = {
            actor: 'sandbox', process: 'app:' + a.id, app: a.id,
            capability: cap, path: path || undefined,
            decision: d.ok ? 'allow' : 'deny', reason: d.reason
          };
          var outputs = [];
          if (d.ok && d.value && d.value.sha256 && path) {
            outputs.push({ path: path, sha256: d.value.sha256, bytes: d.value.bytes });
          }
          if (root.QMSAudit) root.QMSAudit.append(d.ok ? 'cap.allow' : 'cap.deny', meta, [], outputs);
          var c = self.state.counts[a.id] || { allow: 0, deny: 0 };
          if (d.ok) c.allow += 1; else c.deny += 1;
          self.state.counts[a.id] = c;
          self.renderStats();
          self.renderList();
          return d;
        });
      },

      decide: function (a, cap, path, args) {
        var self = this;
        // 1. the manifest is the ceiling
        if (a.permissions.indexOf(cap) < 0) {
          return Promise.resolve({ ok: false, reason: 'capability not declared by the manifest' });
        }
        // 2. the jail is per app, enforced here, not in the app
        if ((cap === 'fs.read' || cap === 'fs.write' || cap === 'fs.list')) {
          var jail = '/home/apps/' + a.id + '/';
          if (!path || path.indexOf(jail) !== 0) {
            return Promise.resolve({ ok: false, reason: 'path outside the app sandbox (' + (path || 'no path') + ')' });
          }
        }
        // 3. the operator decides the first use in this session
        var key = a.id + '|' + cap;
        var granted = this.state.consent[key];
        var ask = granted ? Promise.resolve(true) : this.askConsent(a, cap, path);
        return ask.then(function (yes) {
          if (!yes) return { ok: false, reason: 'denied by the operator' };
          return self.perform(cap, path, args);
        });
      },

      askConsent: function (a, cap, path) {
        var self = this;
        return new Promise(function (resolve) {
          self._consentResolve = resolve;
          self._consentId = a.id + '|' + cap;
          var m = document.createElement('div');
          m.className = 'sbx-modal';
          m.innerHTML = '<div class="box" role="dialog" aria-modal="true" aria-label="Capability request">' +
            '<h4>⚠ ' + esc(a.label) + ' requests <code>' + esc(cap) + '</code></h4>' +
            '<p>Target: <code>' + esc(path || '—') + '</code><br>' +
            'The app is sandboxed and cannot do this by itself. This decision is written to the audit ledger.</p>' +
            '<div class="sbx-row" style="justify-content:flex-end">' +
              '<button class="btn" data-consent="deny">Deny</button>' +
              '<button class="btn" data-consent="once">Allow once</button>' +
              '<button class="btn primary" data-consent="session">Allow for session</button>' +
            '</div></div>';
          self.body.querySelector('.sbx').appendChild(m);
        });
      },

      perform: function (cap, path, args) {
        var self = this;
        try {
          if (cap === 'fs.read') {
            var text = window.readFile(path);
            if (text == null) return Promise.resolve({ ok: false, reason: 'no such file' });
            var h = hashText(text);
            return Promise.resolve({ ok: true, value: { text: text, bytes: text.length, sha256: h || '' } });
          }
          if (cap === 'fs.list') {
            var dirs = (window.OS && OS.fs && OS.fs.dirs) || [];
            var files = Object.keys((window.OS && OS.fs && OS.fs.files) || {});
            var names = files.filter(function (p) { return p.indexOf(path.replace(/\/$/, '') + '/') === 0; })
              .map(function (p) { return p.replace(path.replace(/\/$/, '') + '/', '').split('/')[0]; });
            return Promise.resolve({ ok: true, value: { entries: names.concat(dirs.filter(function (d) { return d.indexOf(path.replace(/\/$/, '') + '/') === 0; })).slice(0, 50) } });
          }
          if (cap === 'fs.write') {
            window.writeFile(path, String(args.text == null ? '' : args.text));
            var t = window.readFile(path) || '';
            return Promise.resolve({ ok: true, value: { bytes: t.length, sha256: hashText(t) || '' } });
          }
          if (cap === 'net.fetch') {
            return Promise.resolve({ ok: false, reason: 'network egress is not implemented in this sandbox' });
          }
        } catch (e) {
          return Promise.resolve({ ok: false, reason: (e && e.message) ? e.message : 'broker error' });
        }
        return Promise.resolve({ ok: false, reason: 'unknown capability' });
      },

      logLine: function (text, cls) {
        if (!this.el || !this.el.console) return;
        var d = document.createElement('div');
        d.className = 'sbx-ln ' + (cls || 'out');
        d.textContent = String(text);
        this.el.console.appendChild(d);
        while (this.el.console.children.length > 120) this.el.console.removeChild(this.el.console.firstChild);
        this.el.console.scrollTop = this.el.console.scrollHeight;
      },

      run: function () {
        var self = this;
        var a = this.appById(this.state.selected);
        if (!a) return;
        if (this._onMessage) window.removeEventListener('message', this._onMessage);
        var frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.setAttribute('title', a.label + ' sandbox');
        frame.srcdoc = BOOTSTRAP + '\n' + a.entry + '\n' + TAIL;
        this.el.frame.innerHTML = '';
        this.el.frame.appendChild(frame);
        this.state.frame = frame;
        if (this.el.console) {
          // Static placeholder text only; app output is appended via textContent.
          this.el.console.innerHTML = '<div class="sbx-note">app console (forwarded from the sandbox)</div>';
        }
        this._onMessage = function (e) {
          if (e.source !== frame.contentWindow) return;
          var d = e.data || {};
          if (!d.qms) return;
          if (typeof d.log === 'string') { self.logLine(d.log, d.cls); return; }
          self.broker(a, d).then(function (res) {
            try {
              frame.contentWindow.postMessage({
                qms: 1, id: d.id, ok: !!res.ok,
                value: res.ok ? res.value : undefined,
                error: res.ok ? undefined : res.reason
              }, '*');
            } catch (err) { /* frame gone */ }
          });
        };
        window.addEventListener('message', this._onMessage);
        this.renderStats();
        this.renderList();
      }
    };
    return app;
  }

  root.makeSandboxApp = makeSandboxApp;
  root.QMSSandboxApps = APPS;
})(typeof window !== 'undefined' ? window : globalThis);
