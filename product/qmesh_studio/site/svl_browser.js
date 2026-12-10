/*
 * svl_browser.js — browser adapter for the SVL web browser engine.
 *
 * browser.svl owns HTML extraction (title/text/links) and response framing
 * (Content-Length / chunked).  This adapter supplies the bytes: the page
 * fetches the URL through the host proxy (/proxy?url=...), then feeds the raw
 * HTTP response to the wasm and prints the transcript.
 *
 * Browser: SvlBrowser.runFetch(url) -> { rc, output }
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
    const state = { exports: null, output: '' };

    const imports = { env: {
      out: (p, n) => {
        const mem = new Uint8Array(state.exports.memory.buffer);
        let s = '';
        for (let i = 0; i < n; i++) s += String.fromCharCode(mem[p + 4 * i] & 0xff);
        state.output += s;
        return 0;
      },
      print: (p, n) => {
        const mem = new Uint8Array(state.exports.memory.buffer);
        state.output += new TextDecoder().decode(mem.slice(p, p + n));
        return 0;
      },
      print_int: (v) => { state.output += String(v); return 0; },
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
    return { rc, output: state.output };
  }

  async function runFetch(url, wasmBytes) {
    const resp = await fetch('/proxy?url=' + encodeURIComponent(url), { cache: 'no-store' });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`host proxy HTTP ${resp.status}${text ? ': ' + text.trim() : ''}`);
    }
    const raw = new Uint8Array(await resp.arrayBuffer());
    return runResponse(raw, wasmBytes);
  }

  const api = { runResponse, runFetch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SvlBrowser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);