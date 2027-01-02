// Differential test for the built qminsky_seed.wasm core.
//
// The expected values come from Node's crypto SHA-256 and the same integer
// arithmetic as qminsky_seed.py's q_seed; the wasm is the deliverable.  Run:
//   node test_seed_core.js
// Exit 0 only if every case matches all 16 result words.

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const wasmPath = path.join(__dirname, 'site', 'qminsky_seed.wasm');
const bytes = fs.readFileSync(wasmPath);

function expected(str) {
  const d = crypto.createHash('sha256').update(Buffer.from(str, 'utf8')).digest();
  const out = [];
  for (let i = 0; i < 4; i++) {
    const b = d.slice(i * 4, i * 4 + 4);
    out.push(b[0] % 1000, b[1] & 1, Math.floor((b[2] * 360) / 256), Math.floor((b[3] * 360) / 256));
  }
  return out;
}

function makeRunner(exports) {
  return function run(str) {
    const input = Buffer.from(str, 'utf8');
    const inH = exports.qminsky_seed_alloc(input.length + 16);
    for (let i = 0; i < input.length; i++) exports.qminsky_seed_set(inH, i, input[i]);
    const outH = exports.qminsky_seed_alloc(16);
    exports.qminsky_seed_seed(inH, input.length, outH);
    const out = [];
    for (let i = 0; i < 16; i++) out.push(exports.qminsky_seed_get(outH, i));
    return out;
  };
}

async function main() {
  const res = await WebAssembly.instantiate(bytes, {});
  const exports = (res && res.instance ? res.instance.exports : res.exports);
  const run = makeRunner(exports);
  const cases = [
    '',
    'a',
    'abc',
    'message digest',
    'scored_0892|1,2,3|4,5,6,7',
    'π|α,β|γ,δ,ε,ζ',
    'x'.repeat(200),
    'line1\nline2\r\ntab\there',
    '0123456789abcdef',
    'The quick brown fox jumps over the lazy dog',
    'y'.repeat(1000),
  ];
  let ok = true;
  for (const c of cases) {
    const got = run(c);
    const exp = expected(c);
    const same = JSON.stringify(got) === JSON.stringify(exp);
    if (!same) ok = false;
    console.log((same ? 'OK ' : 'FAIL ') + JSON.stringify(c.slice(0, 40)),
      same ? '' : `\n got ${got}\n exp ${exp}`);
  }
  console.log('RESULT', ok ? 'OK' : 'FAIL');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });