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

  function loadModule(bytes) {
    if (bytes) return Promise.resolve(new WebAssembly.Module(bytes));
    if (!modulePromise) {
      modulePromise = fetch('browser.wasm', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) throw new Error('browser.wasm: HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => new WebAssembly.Module(b));
    }
    return modulePromise;
  }

  async function runResponse(rawBytes, wasmBytes) {
    const mod = await loadModule(wasmBytes);
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    const state = { text: '', dom: '' };
    const decoder = new TextDecoder();
    let mode = 'text';

    const imports = { env: {
      out: (p, n) => {
        const mem = new Uint8Array(state.exports.memory.buffer);
        const chunk = new Uint8Array(n);
        for (let i = 0; i < n; i++) chunk[i] = mem[p + 4 * i] & 0xff;
        state[mode] += decoder.decode(chunk, { stream: true });
        return 0;
      },
      print: (p, n) => {
        const mem = new Uint8Array(state.exports.memory.buffer);
        state[mode] += new TextDecoder().decode(mem.slice(p, p + n));
        return 0;
      },
      print_int: (v) => { state[mode] += String(v); return 0; },
    }};

    const inst = await WebAssembly.instantiate(mod, imports);
    state.exports = inst.exports;
    const ex = inst.exports;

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
    const rc = ex.web_browser_browser_parse(h + 4, bytes.length);
    state.text += decoder.decode();
    decoder.decode(); // flush any trailing partial sequence

    // The DOM transcript is a second view of the same response.  It is emitted
    // as NODE/ATTR/TEXT lines; the OS app turns it into <img> and form controls.
    let rcDom = 0;
    if (typeof ex.web_browser_dom_parse === 'function') {
      mode = 'dom';
      state.dom = '';
      rcDom = ex.web_browser_dom_parse(h + 4, bytes.length);
      state.dom += decoder.decode();
      decoder.decode();
    }

    return { rc, rcDom, output: state.text, dom: state.dom };
  }

  async function runFetch(url, opts) {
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
    const resp = await fetch('/proxy?url=' + encodeURIComponent(url), init);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`host proxy HTTP ${resp.status}${text ? ': ' + text.trim() : ''}`);
    }
    const raw = new Uint8Array(await resp.arrayBuffer());
    return runResponse(raw, options.wasmBytes);
  }

  const api = { runResponse, runFetch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SvlBrowser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);