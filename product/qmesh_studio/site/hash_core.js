/*
 * hash_core.js — browser adapter for the SVL hash kernel (hash_svl.wasm).
 *
 * SHA-1/SHA-256/MD5 are computed by examples/hashes/hashes.svl; this adapter
 * only supplies the request bytes and decodes the hex reply.  The shell's
 * sha1sum / sha256sum / md5sum commands call HashSVL.hex(algo, bytes).
 */
(function (global) {
  'use strict';

  let modulePromise = null;
  let instancePromise = null;
  const sys = { req: new Uint8Array(0), out: [] };
  const EXPORT = { sha1: 'hashes_sha1_main', sha256: 'hashes_sha256_main', md5: 'hashes_md5_main' };

  function ensure() {
    if (!modulePromise) {
      modulePromise = fetch('hash_svl.wasm', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) throw new Error('hash_svl.wasm: HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => new WebAssembly.Module(b));
    }
    if (!instancePromise) {
      instancePromise = modulePromise.then((mod) => {
        const imports = {
          env: {
            req_byte: (i) => (i >= 0 && i < sys.req.length ? sys.req[i] : 0),
            req_len: () => sys.req.length,
            emit_byte: (b) => {
              sys.out.push(b & 255);
              return b & 255;
            },
            print: () => 0,
            print_int: () => 0,
          },
        };
        return WebAssembly.instantiate(mod, imports).then((r) => (r.instance ? r.instance : r));
      });
    }
    return instancePromise;
  }

  function parseHex(data) {
    if (!data.length || data[0] !== 2) throw new Error('hash kernel: bad reply');
    const n = ((data[1] << 24) >>> 0) + (data[2] << 16) + (data[3] << 8) + data[4];
    return new TextDecoder().decode(data.slice(5, 5 + n));
  }

  async function hex(algo, bytes) {
    const key = String(algo).toLowerCase();
    const name = EXPORT[key];
    if (!name) throw new Error('unknown hash algorithm: ' + algo);
    const inst = await ensure();
    sys.req = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(String(bytes));
    sys.out = [];
    const fn = inst.exports[name];
    if (typeof fn !== 'function') throw new Error('hash kernel export missing: ' + name);
    if (fn() !== 0) throw new Error('hash kernel failed: ' + key);
    return parseHex(Uint8Array.from(sys.out));
  }

  global.HashSVL = { hex };
})(window);
