const fs = require('fs');
const bytes = fs.readFileSync(process.argv[2] || 'browser.wasm');
const mod = new WebAssembly.Module(bytes);
const resp = JSON.parse(fs.readFileSync(0, 'utf8'));
const statusLine = `HTTP/1.1 ${resp.status} OK\r\n`;
const headers = Object.entries(resp.headers || { 'Content-Type': 'text/html' })
  .map(([k, v]) => `${k}: ${v}\r\n`).join('');
const raw = statusLine + headers + '\r\n' + (resp.body || '');

let wasm = null;
const imports = { env: {
  out: (p, n) => {
    const u32 = new Uint32Array(wasm.memory.buffer);
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(u32[p / 4 + i] & 0xff);
    process.stdout.write(s);
    return 0;
  },
  print: (p, n) => {
    const u8 = new Uint8Array(wasm.memory.buffer);
    process.stdout.write(Buffer.from(u8.slice(p, p + n)).toString('utf8'));
    return 0;
  },
  print_int: (v) => { process.stdout.write(String(v)); return 0; },
}};

WebAssembly.instantiate(mod, imports).then((ex) => {
  wasm = (ex && ex.exports) ? ex.exports : ex;
  const h = wasm.web_browser_alloc(raw.length + 64);
  const dv = new DataView(wasm.memory.buffer);
  dv.setUint32(h, raw.length, true);
  dv.setUint32(h + 4, 0, true);
  for (let i = 0; i < raw.length; i++) dv.setUint32(h + 8 + 4 * i, raw.charCodeAt(i), true);
  const check = new DataView(wasm.memory.buffer).getUint32(h + 8, true);
  if (check !== raw.charCodeAt(0)) { console.error('HANDSHAKE FAIL', h, check, raw.charCodeAt(0)); process.exit(1); }
  const off = parseInt(process.argv[3] || '4', 10);
  const rc = wasm.web_browser_browser_parse(h + off, raw.length);
  if (rc === 0) { /* fallthrough */ }
  console.log(`\n[rc=${rc}]`);
});