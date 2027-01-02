// Isolated check of the dQ/dK/dV (attention softmax backward) against finite
// differences of the attention output scalar sum(dOut * att.out).  This
// separates the attention dS/dQ/dK/dV from the dW/dxh1 indexing.
const L = require('./site/llm_core.js');

const cfg = { vocab: 7, block: 5, dModel: 8, heads: 2, layers: 1 };
const model = L.createModel(cfg, 123);
const tokens = [0, 1, 2, 3, 4];
const targets = [1, 2, 3, 4, 5];
const scale = 1 / 5;
const trace = {};
model.sampleGrads(tokens, targets, scale, trace);

const dOut = trace.dOut;
const dQ = trace.dQ, dK = trace.dK, dV = trace.dV;
const cache = trace.cache.layers[0].att;
const t = cache.t, d = cache.d, heads = cache.heads, dh = cache.dh;
const wo = cache.wo;
const q0 = cache.q.slice(), k0 = cache.k.slice(), v0 = cache.v.slice();
const cfgFwd = { dModel: d, heads: heads, block: cfg.block };
const scalar = (q, k, v) => {
  const { out } = L.attentionForward(q, k, v, wo, cfgFwd);
  let s = 0;
  for (let i = 0; i < t * d; i++) s += dOut[i] * out[i];
  return s;
};
const h = 1e-6;
// For a clean per-tensor FD, swap each tensor in turn.
function fdTensor(name, base, fixQ, fixK, fixV) {
  const arr = base.slice();
  const out = new Float64Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const old = arr[i];
    arr[i] = old + h;
    const lp = name === 'q' ? scalar(arr, fixK, fixV) : name === 'k' ? scalar(fixQ, arr, fixV) : scalar(fixQ, fixK, arr);
    arr[i] = old - h;
    const lm = name === 'q' ? scalar(arr, fixK, fixV) : name === 'k' ? scalar(fixQ, arr, fixV) : scalar(fixQ, fixK, arr);
    arr[i] = old;
    out[i] = (lp - lm) / (2 * h);
  }
  return out;
}
const fdQ = fdTensor('q', q0, q0, k0, v0);
const fdK = fdTensor('k', k0, q0, k0, v0);
const fdV = fdTensor('v', v0, q0, k0, v0);
const maxDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };
console.log('dQ max diff', maxDiff(dQ, fdQ));
console.log('dK max diff', maxDiff(dK, fdK));
console.log('dV max diff', maxDiff(dV, fdV));
console.log('dQ[0..3]', dQ.slice(0, 4), 'fd', fdQ.slice(0, 4));
console.log('dK[0..3]', dK.slice(0, 4), 'fd', fdK.slice(0, 4));
console.log('dV[0..3]', dV.slice(0, 4), 'fd', fdV.slice(0, 4));