/*
 * svl_fetch.js — browser adapter for the SVL HTTP/1.1 client.
 *
 * The SVL module owns the HTTP protocol.  This adapter supplies the byte
 * stream: the browser/host fetches the URL through /proxy (same-origin host
 * proxy), then feeds the raw HTTP response to the SVL wasm through
 * net_connect/net_read.  net_write receives the request SVL builds; the host
 * already fetched the URL, so the adapter is the async-safe browser bridge.
 *
 * In browser usage: SvlFetch.runFetch(url) -> { rc, output, request }.
 * In Node tests:    SvlFetch.runResponse(rawResponseBytes, wasmBytes).
 */
(function (root) {
  'use strict';

  let modulePromise = null;

  function loadModule(bytes) {
    if (bytes) return Promise.resolve(new WebAssembly.Module(bytes));
    if (!modulePromise) {
      modulePromise = fetch('svl_fetch.wasm', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) throw new Error('svl_fetch.wasm: HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => new WebAssembly.Module(b));
    }
    return modulePromise;
  }

  async function runResponse(rawBytes, wasmBytes) {
    const mod = await loadModule(wasmBytes);
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    const state = {
      bytes,
      offset: 0,
      exports: null,
      request: '',
      output: '',
    };

    const imports = {
      env: {
        internet_mode: () => 1,
        net_connect: () => 1,

        net_write: (fd, buf, n) => {
          const mem = new Uint8Array(state.exports.memory.buffer);
          const out = new Uint8Array(n);
          for (let i = 0; i < n; i++) out[i] = mem[buf + 4 * i];
          state.request = new TextDecoder().decode(out);
          return n;
        },

        net_read: (fd, buf, max) => {
          const remaining = state.bytes.length - state.offset;
          if (remaining <= 0) return 0;
          const n = Math.min(max, remaining);
          const mem = new Uint8Array(state.exports.memory.buffer);
          const dv = new DataView(state.exports.memory.buffer);
          for (let i = 0; i < n; i++) {
            dv.setUint32(buf + 4 * i, state.bytes[state.offset + i], true);
          }
          state.offset += n;
          return n;
        },

        net_close: () => 0,

        append_lit: (dst, dlen, lit, cap) => {
          const mem = new Uint8Array(state.exports.memory.buffer);
          const dv = new DataView(state.exports.memory.buffer);
          const n = dv.getInt32(lit, true);
          if (n < 0 || dlen < 0 || dlen + n > cap) return -1;
          for (let i = 0; i < n; i++) {
            const b = mem[lit + 4 + i];
            dv.setUint32(dst + 4 * (dlen + i), b, true);
          }
          return dlen + n;
        },

        out: (p, n) => {
          // SVL buffers are word-packed: one byte per 32-bit slot, so out
          // reads n words and decodes them as UTF-8 (print() is the byte-based
          // form for string literals).
          const mem = new Uint8Array(state.exports.memory.buffer);
          const bytes = new Uint8Array(n);
          for (let i = 0; i < n; i++) bytes[i] = mem[p + 4 * i];
          state.output += new TextDecoder().decode(bytes);
        },

        eq_lit: (p, n, lit) => {
          const mem = new Uint8Array(state.exports.memory.buffer);
          const dv = new DataView(state.exports.memory.buffer);
          const ln = dv.getInt32(lit, true);
          if (ln !== n) return 0;
          for (let i = 0; i < n; i++) {
            const pw = dv.getUint32(p + 4 * i, true);
            const ch = mem[lit + 4 + i];
            if ((pw & 0xFF) !== ch) return 0;
          }
          return 1;
        },

        print: (p, n) => {
          const mem = new Uint8Array(state.exports.memory.buffer);
          state.output += new TextDecoder().decode(mem.slice(p, p + n));
        },

        print_int: (v) => {
          state.output += String(v);
        },
      },
    };

    const inst = await WebAssembly.instantiate(mod, imports);
    state.exports = inst.exports;
    const rc = state.exports.http_client_main();
    return { rc, output: state.output, request: state.request };
  }

  async function runFetch(url, wasmBytes) {
    const doFetch = (root.QMSAUTH && root.QMSAUTH.fetch) ? root.QMSAUTH.fetch : fetch;
    const resp = await doFetch('/proxy?url=' + encodeURIComponent(url), { cache: 'no-store' });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      const why = (root.QMSAUTH && root.QMSAUTH.describe)
        ? root.QMSAUTH.describe(resp, text)
        : `host proxy HTTP ${resp.status}${text ? ': ' + text.trim() : ''}`;
      throw new Error(why);
    }
    const raw = new Uint8Array(await resp.arrayBuffer());
    return runResponse(raw, wasmBytes);
  }

  const api = { runResponse, runFetch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SvlFetch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);