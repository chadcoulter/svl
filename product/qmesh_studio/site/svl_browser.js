/*
 * svl_browser.js — browser adapter for the SVL web browser engine.
 *
 * browser.svl owns HTML extraction (title/text/links) and response framing
 * (Content-Length / chunked).  This adapter supplies the bytes: the page
 * fetches the URL through the host proxy (/proxy?url=...), then feeds the raw
 * HTTP response to the wasm and prints the transcript.  The same wasm export
 * `web_browser_dom_parse` emits a flat NODE/ATTR/TEXT transcript that the OS
 * browser app uses to render images and form controls.
 *
 * Browser: SvlBrowser.runFetch(url, opts) -> { rc, output, dom }
 *   opts: { method, body, headers } for POST/PUT-style submissions.
 * Node:    SvlBrowser.runResponse(rawResponseBytes, wasmBytes)
 */
(function (root) {
  'use strict';

  let modulePromise = null;
  let moduleBytes = null;
  let engineCache = null;

  function loadModule(bytes) {
    if (bytes) {
      // Cache the compiled module for repeated calls with the same artifact.
      // (The OS passes browser.wasm on every parse; recompiling it per
      // navigation was measurable on small pages.)
      if (modulePromise && moduleBytes && moduleBytes.length === bytes.length) {
        let same = true;
        for (let i = 0; i < bytes.length; i++) {
          if (moduleBytes[i] !== bytes[i]) { same = false; break; }
        }
        if (same) return modulePromise;
      }
      modulePromise = Promise.resolve(new WebAssembly.Module(bytes));
      moduleBytes = bytes;
      return modulePromise;
    }
    if (!modulePromise) {
      modulePromise = fetch('browser.wasm', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) throw new Error('browser.wasm: HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => {
          moduleBytes = new Uint8Array(b);
          return new WebAssembly.Module(b);
        });
    }
    return modulePromise;
  }

  function sameWasm(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // One compiled module + one instance, reused across navigations.  The module
  // exports heap_reset, which resets the bump allocator so the next parse starts
  // from a clean heap without paying for a fresh WebAssembly.Memory each time.
  // Output buffer: the SVL engine calls out/print many times per parse (one
  // per node/attribute/text).  The old adapter allocated a Uint8Array and pushed
  // a chunk per call, then concatenated them at the end; with the engine cached
  // that transport was ~284ms for 20k <abbr> vs ~10ms when the imports
  // discarded output.  Buffering into one growable array removes the per-call
  // allocation and the final concatenation.  The module/engine cache below also
  // avoids recompiling/reinstantiating on every navigation.
  function makeOutputBuffer() {
    let buf = new Uint8Array(131072);
    let len = 0;
    function ensure(n) {
      if (len + n <= buf.length) return;
      let cap = buf.length;
      while (cap < len + n) cap *= 2;
      const nb = new Uint8Array(cap);
      nb.set(buf.subarray(0, len));
      buf = nb;
    }
    return {
      reset() { len = 0; },
      appendWord(mem, p, n) {
        ensure(n);
        for (let i = 0; i < n; i++) buf[len + i] = mem[p + 4 * i] & 0xff;
        len += n;
      },
      append(mem, p, n) {
        ensure(n);
        buf.set(mem.subarray(p, p + n), len);
        len += n;
      },
      appendString(s) {
        const b = new TextEncoder().encode(s);
        ensure(b.length);
        buf.set(b, len);
        len += b.length;
      },
      text() { return new TextDecoder().decode(buf.subarray(0, len)); },
    };
  }

  async function getEngine(wasmBytes) {
    const mod = await loadModule(wasmBytes);
    const ref = wasmBytes || moduleBytes;
    if (engineCache && sameWasm(engineCache.ref, ref)) return engineCache;
    const state = { exports: null, mode: 'text', text: makeOutputBuffer(), dom: makeOutputBuffer() };
    const imports = { env: {
      out: (p, n) => {
        const mem = new Uint8Array(state.exports.memory.buffer);
        const b = state.mode === 'dom' ? state.dom : state.text;
        b.appendWord(mem, p, n);
        return 0;
      },
      print: (p, n) => {
        const mem = new Uint8Array(state.exports.memory.buffer);
        const b = state.mode === 'dom' ? state.dom : state.text;
        b.append(mem, p, n);
        return 0;
      },
      print_int: (v) => {
        const b = state.mode === 'dom' ? state.dom : state.text;
        b.appendString(String(v));
        return 0;
      },
    }};
    const inst = await WebAssembly.instantiate(mod, imports);
      state.exports = inst.exports;
      engineCache = { ref, exports: inst.exports, state };
      return engineCache;
  }

  let responseQueue = Promise.resolve();

  async function runResponse(rawBytes, wasmBytes) {
    // Serialize parses: the engine owns one wasm instance and its output
    // buffer, so overlapping navigations would otherwise interleave chunks.
    const result = responseQueue.then(() => runResponseInner(rawBytes, wasmBytes));
    responseQueue = result.then(() => {}, () => {});
    return result;
  }

  async function runResponseInner(rawBytes, wasmBytes) {
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    const eng = await getEngine(wasmBytes);
    const ex = eng.exports;
    const state = eng.state;
    if (typeof ex.heap_reset === 'function') ex.heap_reset();
    state.text.reset();
    state.dom.reset();

    // zeros-style response buffer: length word, reserved word, then one byte
    // per 32-bit word (the layout browser.svl indexes as s[1], s[2], ...).
    const h = ex.web_browser_alloc(bytes.length + 64);
    const mem = new Uint8Array(ex.memory.buffer);
    const dv = new DataView(ex.memory.buffer);
    dv.setUint32(h, bytes.length, true);
    dv.setUint32(h + 4, 0, true);
    for (let i = 0; i < bytes.length; i++) dv.setUint32(h + 8 + 4 * i, bytes[i], true);

    // The export ABI passes the string handle shifted by one word; h + 4 is
    // the handle the module expects (verified against the compiled wasm).
    state.mode = 'text';
    const rc = ex.web_browser_browser_parse(h + 4, bytes.length);
    const textOut = state.text.text();
    state.text.reset();

    // The DOM transcript is a second view of the same response.  It is emitted
    // as NODE/ATTR/TEXT lines; the OS app turns it into <img> and form controls.
    let rcDom = 0;
    let domOut = '';
    if (typeof ex.web_browser_dom_parse === 'function') {
      state.mode = 'dom';
      rcDom = ex.web_browser_dom_parse(h + 4, bytes.length);
      domOut = state.dom.text();
    }

    return { rc, rcDom, output: textOut, dom: domOut, mode: 'static' };
  }

  function parseRawResponse(raw) {
    // The host proxy rebuilds the upstream response with CRLF headers and a
    // dechunked/decompressed body. Parse just enough to preserve the status
    // and content type when we swap in a JS-rendered DOM.
    const limit = Math.min(raw.length, 256 * 1024);
    const headText = new TextDecoder('latin1').decode(raw.subarray(0, limit));
    const sep = headText.indexOf('\r\n\r\n');
    const head = sep >= 0 ? headText.slice(0, sep) : headText;
    const lines = head.split('\r\n');
    const statusLine = lines[0] || '';
    const m = statusLine.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/);
    const status = m ? Number(m[1]) : 200;
    const headers = Object.create(null);
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const value = line.slice(idx + 1).trim();
      if (Object.prototype.hasOwnProperty.call(headers, key)) headers[key] += ', ' + value;
      else headers[key] = value;
    }
    return { ok: sep >= 0, status, headers, bodyStart: sep >= 0 ? sep + 4 : 0 };
  }

  function rebuildRawResponse(raw, html) {
    const meta = parseRawResponse(raw);
    if (!meta.ok) return raw;
    const headText = new TextDecoder('latin1').decode(raw.subarray(0, meta.bodyStart));
    const lines = headText.split('\r\n');
    const out = [lines[0] || 'HTTP/1.1 200 OK'];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      // The new body is already dechunked/decompressed and its length changed.
      if (key === 'content-length' || key === 'content-encoding' ||
          key === 'transfer-encoding' || key === 'connection') continue;
      out.push(line);
    }
    const htmlBytes = new TextEncoder().encode(html);
    out.push('Content-Length: ' + htmlBytes.length);
    out.push('Connection: close');
    const headBytes = new TextEncoder().encode(out.join('\r\n') + '\r\n\r\n');
    const result = new Uint8Array(headBytes.length + htmlBytes.length);
    result.set(headBytes, 0);
    result.set(htmlBytes, headBytes.length);
    return result;
  }

  async function fetchRaw(url, opts) {
    const options = opts || {};
    const method = (options.method || 'GET').toUpperCase();
    const init = { method, cache: 'no-store' };
    if (method !== 'GET' && options.body !== undefined) {
      init.body = options.body;
      init.headers = Object.assign(
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        options.headers || {}
      );
    } else if (options.headers) {
      init.headers = options.headers;
    }
    const doFetch = (root.QMSAUTH && root.QMSAUTH.fetch) ? root.QMSAUTH.fetch : fetch;
    const resp = await doFetch('/proxy?url=' + encodeURIComponent(url), init);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      const why = (root.QMSAUTH && root.QMSAUTH.describe)
        ? root.QMSAUTH.describe(resp, text)
        : `host proxy HTTP ${resp.status}${text ? ': ' + text.trim() : ''}`;
      throw new Error(why);
    }
    const raw = new Uint8Array(await resp.arrayBuffer());
    return { raw, meta: parseRawResponse(raw) };
  }

  function hasScript(raw, meta) {
    const body = raw.subarray(meta.bodyStart);
    const cap = Math.min(body.length, 4 * 1024 * 1024);
    const head = new TextDecoder('utf-8').decode(body.subarray(0, cap));
    return /<script\b/i.test(head);
  }

  async function runFetch(url, opts) {
    const options = opts || {};
    const method = (options.method || 'GET').toUpperCase();
    const { raw, meta } = await fetchRaw(url, options);
    // HTML with a <script> is not a static document: let the host engine run
    // it, then parse the resulting DOM with the same wasm.  Script-free pages
    // and POSTs take the single-fetch static path (opts.js:false forces it).
    if (method === 'GET' && options.js !== false && hasScript(raw, meta)) {
      const hydrated = await hydrateFromRaw(url, options, raw, meta);
      if (hydrated) return hydrated;
    }
    return runResponse(raw, options.wasmBytes);
  }

  // GET HTML pages: let TinyBrowser execute the page, then feed the final
  // DOM back through the same SVL wasm parser. The transcript and DOM are
  // produced by browser.wasm, so the OS app keeps rendering text/links/forms
  // with the same code path; only the input bytes are the post-JS document.
  //
  // Boundary: the host engine owns JavaScript execution (it is a real browser
  // engine); SVL owns HTTP response framing and the HTML -> transcript/DOM
  // conversion. runFetch therefore auto-selects this path when the response
  // is HTML and contains a <script>, and stays a single fetch + single parse
  // for script-free pages. Pass {js:false} to force the static path.
    async function hydrateFromRaw(url, opts, raw, meta) {
      const options = opts || {};
      if ((options.method || 'GET').toUpperCase() !== 'GET') return null;
      if (typeof window === 'undefined' || !window.TinyBrowserApp) return null;
      const ctype = String(meta.headers['content-type'] || '');
      const body = raw.subarray(meta.bodyStart);
      const head = new TextDecoder('utf-8').decode(body.subarray(0, 2048));
      const looksHtml = /text\/html|application\/xhtml\+xml/i.test(ctype) ||
        (!/json|text\/plain|image\/|application\/(?!xhtml\+xml)/i.test(ctype) &&
         /^\s*<(!doctype\s+html|html|head|body)/i.test(head));
      if (!looksHtml) return null;

      let html = null;
      let finalUrl = url;
      try {
        if (window.TinyBrowserApp.ready === false) await window.TinyBrowserApp.init();
        const session = await window.TinyBrowserApp.open();
        if (session) {
          const nav = await session.navigate(url);
          if (nav && nav.html) {
            html = nav.html;
            finalUrl = nav.url || finalUrl;
          }
        }
        // No networkidle/settle wait here: the adapter's timers are coarse
        // (a 150ms evaluate can take ~2s) and session.navigate already waits
        // for the load event. The Real browser owns late/interactive scripts.
      } catch (e) {
        // Fall through to the static transcript below.
        return null;
      }
      if (!html) return null;

      const rebuilt = rebuildRawResponse(raw, html);
      const result = await runResponse(rebuilt, options.wasmBytes);
      if (result.rc !== 0) return null;
      result.mode = 'js';
      result.finalUrl = finalUrl;
      return result;
    }

    async function runFetchJs(url, opts) {
      const options = opts || {};
      const { raw, meta } = await fetchRaw(url, options);
      const hydrated = await hydrateFromRaw(url, options, raw, meta);
      if (hydrated) return hydrated;
      return runResponse(raw, options.wasmBytes);
    }

  const api = { runResponse, runFetch, runFetchJs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SvlBrowser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);