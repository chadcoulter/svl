/*
 * LLMCore — a tiny character-level GPT for QMinSky OS.
 *
 * This is the token/embedding/attention-scale path promised by QNNText: a
 * small decoder-only transformer with learned token/position embeddings,
 * multi-head causal self-attention, a GELU MLP, pre-LN residual blocks and a
 * language head.  It is classically implemented and trained with AdamW and
 * exact manual back-propagation (no autodiff, no external ML dependency).
 *
 * The shell's `llm train` defaults to a bigger model (block 32, dModel 64,
 * 8 heads, 4 layers); the core also builds tiny configs (dModel 8, 1-2
 * layers) used by the fast Node gradient/count tests.  The Node test checks
 * every analytic gradient against finite differences.
 *
 * This is a prototype, not a production LLM: no BPE/tokenizer training, no
 * attention scaling beyond tiny models, no hardware/timing claims.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.LLMCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const QNN = (typeof QNNCore !== 'undefined') ? QNNCore : (typeof require === 'function' ? require('./qnn_core.js') : null);
  if (!QNN) throw new Error('QNNCore is required for the hybrid embedding');

  // ---------------------------------------------------------------- utilities

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gaussian(rng) {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function randn(rng, n, std) {
    const a = new Float64Array(n);
    for (let i = 0; i < n; i++) a[i] = std * gaussian(rng);
    return a;
  }

  function zeros(n) { return new Float64Array(n); }

  // GELU with the tanh approximation (Math.erf is not available in all JS
  // runtimes; the tanh form has a closed-form derivative).
  const GELU_K1 = 0.7978845608028654; // sqrt(2/pi)
  const GELU_K2 = 0.044715;

  function gelu(x) {
    const u = GELU_K1 * (x + GELU_K2 * x * x * x);
    return 0.5 * x * (1 + Math.tanh(u));
  }

  function geluDeriv(x) {
    const x2 = x * x;
    const u = GELU_K1 * (x + GELU_K2 * x2 * x);
    const t = Math.tanh(u);
    return 0.5 * (1 + t) + 0.5 * x * (1 - t * t) * GELU_K1 * (1 + 3 * GELU_K2 * x2);
  }

  function matmul(a, w, m, k, n) {
    const y = new Float64Array(m * n);
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < n; j++) {
        let s = 0;
        for (let t = 0; t < k; t++) s += a[i * k + t] * w[t * n + j];
        y[i * n + j] = s;
      }
    }
    return y;
  }

  function softmaxRows(logits, t, v) {
    const p = new Float64Array(t * v);
    for (let i = 0; i < t; i++) {
      let max = -Infinity;
      for (let j = 0; j < v; j++) max = Math.max(max, logits[i * v + j]);
      let sum = 0;
      for (let j = 0; j < v; j++) { const e = Math.exp(logits[i * v + j] - max); p[i * v + j] = e; sum += e; }
      for (let j = 0; j < v; j++) p[i * v + j] /= sum;
    }
    return p;
  }

  // ------------------------------------------------------------- layer norms

  function layerNormForward(x, gamma, beta, d) {
    const t = x.length / d;
    const y = new Float64Array(x.length);
    const mean = new Float64Array(t);
    const rstd = new Float64Array(t);
    for (let i = 0; i < t; i++) {
      let m = 0;
      for (let k = 0; k < d; k++) m += x[i * d + k];
      m /= d;
      let vv = 0;
      for (let k = 0; k < d; k++) { const dx = x[i * d + k] - m; vv += dx * dx; }
      vv /= d;
      const r = 1 / Math.sqrt(vv + 1e-5);
      mean[i] = m; rstd[i] = r;
      for (let k = 0; k < d; k++) y[i * d + k] = gamma[k] * (x[i * d + k] - m) * r + beta[k];
    }
    return { y, mean, rstd };
  }

  function layerNormBackward(dy, x, gamma, mean, rstd, d) {
    const t = x.length / d;
    const dx = new Float64Array(x.length);
    const dgamma = zeros(d);
    const dbeta = zeros(d);
    for (let i = 0; i < t; i++) {
      let sumDyG = 0, sumDyGxhat = 0;
      for (let k = 0; k < d; k++) {
        const dyg = dy[i * d + k] * gamma[k];
        dgamma[k] += dy[i * d + k] * (x[i * d + k] - mean[i]) * rstd[i];
        dbeta[k] += dy[i * d + k];
        const xhat = (x[i * d + k] - mean[i]) * rstd[i];
        sumDyG += dyg;
        sumDyGxhat += dyg * xhat;
      }
      for (let k = 0; k < d; k++) {
        const xhat = (x[i * d + k] - mean[i]) * rstd[i];
        dx[i * d + k] = (rstd[i] / d) * (d * dy[i * d + k] * gamma[k] - sumDyG - xhat * sumDyGxhat);
      }
    }
    return { dx, dgamma, dbeta };
  }

  // ---------------------------------------------------------------- attention

  // q/k/v/concat/Wo are [t,d] row-major; heads split the d axis into heads.
  function attentionForward(q, k, v, wo, cfg) {
    const t = q.length / cfg.dModel;
    const d = cfg.dModel;
    const dh = d / cfg.heads;
    const concat = new Float64Array(t * d);
    const probs = new Float64Array(cfg.heads * t * t);
    const scale = 1 / Math.sqrt(dh);
    const scores = new Float64Array(t * t);
    for (let h = 0; h < cfg.heads; h++) {
      const off = h * dh;
      for (let i = 0; i < t; i++) {
        for (let j = 0; j <= i; j++) {
          let s = 0;
          for (let c = 0; c < dh; c++) s += q[i * d + off + c] * k[j * d + off + c];
          scores[i * t + j] = s * scale;
        }
        for (let j = i + 1; j < t; j++) scores[i * t + j] = -Infinity;
        let max = -Infinity;
        for (let j = 0; j < t; j++) max = Math.max(max, scores[i * t + j]);
        let sum = 0;
        for (let j = 0; j < t; j++) {
          const e = Number.isFinite(scores[i * t + j]) ? Math.exp(scores[i * t + j] - max) : 0;
          probs[(h * t + i) * t + j] = e;
          sum += e;
        }
        for (let j = 0; j < t; j++) probs[(h * t + i) * t + j] /= sum;
        for (let j = 0; j < t; j++) {
          const p = probs[(h * t + i) * t + j];
          if (p === 0) continue;
          for (let c = 0; c < dh; c++) concat[i * d + off + c] += p * v[j * d + off + c];
        }
      }
    }
    const out = matmul(concat, wo, t, d, d);
    return { out, cache: { q, k, v, probs, concat, wo, heads: cfg.heads, dh, t, d } };
  }

  // dOut is the gradient wrt the attention output (after Wo).  Accumulates
  // dWq/dWk/dWv/dWo into grads and returns the gradient wrt the LN1 output.
  function attentionBackward(dOut, cache, h1, l, P, grads, trace) {
    const { q, k, v, probs, concat, wo, heads, dh, t, d } = cache;
    const Wq = P['l' + l + '_Wq'], Wk = P['l' + l + '_Wk'], Wv = P['l' + l + '_Wv'];
    const dWo = zeros(d * d);
    const dConcat = new Float64Array(t * d);
    for (let i = 0; i < t; i++) {
      for (let j = 0; j < d; j++) {
        const g = dOut[i * d + j];
        for (let c = 0; c < d; c++) {
          dWo[c * d + j] += concat[i * d + c] * g;
          dConcat[i * d + c] += g * wo[c * d + j];
        }
      }
    }
    const dWq = zeros(d * d), dWk = zeros(d * d), dWv = zeros(d * d);
    const dxh1 = new Float64Array(t * d);
    const dQf = new Float64Array(t * d), dKf = new Float64Array(t * d), dVf = new Float64Array(t * d);
    const scale = 1 / Math.sqrt(dh);
    for (let h = 0; h < heads; h++) {
      const off = h * dh;
      const dV = zeros(t * dh);
      const dS = new Float64Array(t * t);
      const dQ = new Float64Array(t * dh);
      const dK = new Float64Array(t * dh);
      // dV = probs^T dConcat_h (gradient wrt the per-head concat, before Wo)
      // dS = p * (dConcat_h V^T - rowsum)
      for (let i = 0; i < t; i++) {
        for (let j = 0; j < t; j++) {
          const p = probs[(h * t + i) * t + j];
          if (p === 0) continue;
          for (let c = 0; c < dh; c++) dV[j * dh + c] += p * dConcat[i * d + off + c];
        }
      }
      // softmax backward: dS = p * (dConcat_h V^T - rowsum)
      for (let i = 0; i < t; i++) {
        let rowSum = 0;
        for (let j = 0; j < t; j++) {
          let dot = 0;
          for (let c = 0; c < dh; c++) dot += dConcat[i * d + off + c] * v[j * d + off + c];
          dS[i * t + j] = dot;
          rowSum += probs[(h * t + i) * t + j] * dot;
        }
        for (let j = 0; j < t; j++) {
          const p = probs[(h * t + i) * t + j];
          dS[i * t + j] = p * (dS[i * t + j] - rowSum);
          if (j > i) dS[i * t + j] = 0;
        }
      }
      // dQ = dS K scale, dK = dS^T Q scale
      for (let i = 0; i < t; i++) {
        for (let j = 0; j < t; j++) {
          const s = dS[i * t + j];
          if (s === 0) continue;
          for (let c = 0; c < dh; c++) {
            dQ[i * dh + c] += s * k[j * d + off + c];
            dK[j * dh + c] += s * q[i * d + off + c];
          }
        }
      }
      for (let i = 0; i < t; i++) for (let c = 0; c < dh; c++) {
        dQ[i * dh + c] *= scale;
        dK[i * dh + c] *= scale;
      }
      // parameter gradients and input gradient for this head
      for (let i = 0; i < t; i++) {
        for (let c = 0; c < dh; c++) {
          const dq = dQ[i * dh + c], dk = dK[i * dh + c], dv = dV[i * dh + c];
          dQf[i * d + off + c] = dq;
          dKf[i * d + off + c] = dk;
          dVf[i * d + off + c] = dv;
          for (let r = 0; r < d; r++) {
            dWq[r * d + off + c] += h1[i * d + r] * dq;
            dWk[r * d + off + c] += h1[i * d + r] * dk;
            dWv[r * d + off + c] += h1[i * d + r] * dv;
            dxh1[i * d + r] += dq * Wq[r * d + off + c] + dk * Wk[r * d + off + c] + dv * Wv[r * d + off + c];
          }
        }
      }
    }
    if (trace) { trace.dQ = dQf; trace.dK = dKf; trace.dV = dVf; trace.dOut = dOut; }
    // accumulate
    grads['l' + l + '_Wo'] = addInto(grads['l' + l + '_Wo'], dWo);
    grads['l' + l + '_Wq'] = addInto(grads['l' + l + '_Wq'], dWq);
    grads['l' + l + '_Wk'] = addInto(grads['l' + l + '_Wk'], dWk);
    grads['l' + l + '_Wv'] = addInto(grads['l' + l + '_Wv'], dWv);
    return dxh1;
  }

  function addInto(a, b) {
    if (!a) return b.slice();
    for (let i = 0; i < a.length; i++) a[i] += b[i];
    return a;
  }

  // --------------------------------------------------------------- MLP block

  function mlpBackward(g, cache, l, P, grads, trace) {
    const { h2, z, a, W1, W2, b1, b2, t, d } = cache;
    const d4 = 4 * d;
    // m = a W2 + b2
    const dW2 = zeros(d4 * d);
    const db2 = zeros(d);
    const da = new Float64Array(t * d4);
    for (let i = 0; i < t; i++) {
      for (let j = 0; j < d; j++) {
        const gj = g[i * d + j];
        db2[j] += gj;
        for (let c = 0; c < d4; c++) {
          dW2[c * d + j] += a[i * d4 + c] * gj;
          da[i * d4 + c] += gj * W2[c * d + j];
        }
      }
    }
    // dz = da * gelu'(z)
    const dz = new Float64Array(t * d4);
    for (let i = 0; i < t * d4; i++) dz[i] = da[i] * geluDeriv(z[i]);
    // dW1 = h2^T dz, db1 = sum dz, dh2 = dz W1^T
    const dW1 = zeros(d * d4);
    const db1 = zeros(d4);
    const dh2 = new Float64Array(t * d);
    for (let i = 0; i < t; i++) {
      for (let c = 0; c < d4; c++) {
        const dzc = dz[i * d4 + c];
        db1[c] += dzc;
        for (let j = 0; j < d; j++) {
          dW1[j * d4 + c] += h2[i * d + j] * dzc;
          dh2[i * d + j] += dzc * W1[j * d4 + c];
        }
      }
    }
    grads['l' + l + '_W2'] = addInto(grads['l' + l + '_W2'], dW2);
    grads['l' + l + '_b2'] = addInto(grads['l' + l + '_b2'], db2);
    grads['l' + l + '_W1'] = addInto(grads['l' + l + '_W1'], dW1);
    grads['l' + l + '_b1'] = addInto(grads['l' + l + '_b1'], db1);
    if (trace) (trace.branches || (trace.branches = [])).push({ m: 'mlp', g: normVec(g), h2: normVec(h2), W1: normVec(W1), W2: normVec(W2), da: normVec(da), dz: normVec(dz), dh2: normVec(dh2) });
    return dh2; // gradient wrt the LN2 output h2
  }

  // ------------------------------------------------------------- transformer

  function quantumFeatures(probs, q, dim) {
    const out = new Float64Array(dim);
    for (let j = 0; j < dim; j++) {
      let s = 0;
      for (let b = 0; b < probs.length; b++) if ((b & (1 << j)) === 0) s += probs[b];
      out[j] = s;
    }
    return out;
  }

  // Exact parameter-shift Jacobian of the measured qubit-zero probabilities
  // with respect to the encoding angles.  The circuit multiplies each angle
  // by pi, so a 0.5 shift in normalized angle is a pi/2 rotation shift.
  function quantumJacobian(a, q, layers, fixedParams, dim) {
    const nAngles = a.length;
    const J = new Float64Array(dim * nAngles);
    const scale = Math.PI / 2;
    for (let j = 0; j < nAngles; j++) {
      const ap = Float64Array.from(a); ap[j] += 0.5;
      const am = Float64Array.from(a); am[j] -= 0.5;
      const fp = quantumFeatures(QNN.evalDistribution(fixedParams, q, layers, ap), q, dim);
      const fm = quantumFeatures(QNN.evalDistribution(fixedParams, q, layers, am), q, dim);
      for (let c = 0; c < dim; c++) J[c * nAngles + j] = (fp[c] - fm[c]) * scale;
    }
    return J;
  }

  function backwardEmbed(model, tokens, cache, dx, grads) {
    const embed = model.embed;
    const d = model.config.dModel;
    const qDim = embed.qDim;
    const P = model.P;
    for (let i = 0; i < tokens.length; i++) {
      const e = cache.embedCache[i];
      const tok = e.tok;
      const dFeat = new Float64Array(qDim);
      for (let c = 0; c < qDim; c++) {
        let s = 0;
        for (let k = 0; k < d; k++) s += dx[i * d + k] * embed.qProj[k * qDim + c];
        dFeat[c] = s;
      }
      for (let k = 0; k < d; k++) {
        const g = dx[i * d + k];
        grads.qBias[k] += g;
        for (let c = 0; c < qDim; c++) grads.qProj[k * qDim + c] += g * e.feats[c];
      }
      let da;
      if (embed.mode === 'quantum') {
        const circuit = embed.qTheta ? P.qTheta : embed.fixedParams;
        const J = quantumJacobian(e.a, embed.qQubits, embed.qLayers, circuit, qDim);
        da = new Float64Array(qDim);
        for (let c = 0; c < qDim; c++) for (let j = 0; j < qDim; j++) da[j] += dFeat[c] * J[c * qDim + j];
        if (embed.qTheta) {
          // Exact parameter-shift for the trainable circuit angles. The
          // encoding angles are multiplied by pi inside the circuit, so the
          // encoding Jacobian keeps its pi/2 scale while a raw circuit angle
          // shifts by +/- pi/2 and divides by two.
          const nTheta = embed.qTheta.length;
          for (let k = 0; k < nTheta; k++) {
            const pp = Float64Array.from(circuit); pp[k] += Math.PI / 2;
            const pm = Float64Array.from(circuit); pm[k] -= Math.PI / 2;
            const fp = quantumFeatures(QNN.evalDistribution(pp, embed.qQubits, embed.qLayers, e.a), embed.qQubits, qDim);
            const fm = quantumFeatures(QNN.evalDistribution(pm, embed.qQubits, embed.qLayers, e.a), embed.qQubits, qDim);
            let s = 0;
            for (let c = 0; c < qDim; c++) s += dFeat[c] * (fp[c] - fm[c]) * 0.5;
            grads.qTheta[k] += s;
          }
        }
      } else {
        da = dFeat;
      }
      for (let k = 0; k < d; k++) {
        let de = 0;
        for (let j = 0; j < qDim; j++) {
          const factor = 1 - e.a[j] * e.a[j];
          de += da[j] * factor * embed.qW[k * qDim + j];
          grads.qW[k * qDim + j] += da[j] * factor * P.tokEmb[tok + k];
        }
        grads.tokEmb[tok + k] += de;
      }
    }
  }

  function forwardSample(P, tokens, cfg, embed) {
    const t = tokens.length;
    const d = cfg.dModel;
    const v = cfg.vocab;
    const qDim = embed && embed.qDim ? embed.qDim : 0;
    let x = new Float64Array(t * d);
    const embedCache = qDim ? new Array(t) : null;
    for (let i = 0; i < t; i++) {
      const tok = tokens[i] * d;
      let q = null;
      if (embed) {
        const a = new Float64Array(qDim);
        for (let j = 0; j < qDim; j++) {
          let s = 0;
          for (let k = 0; k < d; k++) s += P.tokEmb[tok + k] * embed.qW[k * qDim + j];
          a[j] = Math.tanh(s);
        }
        let feats;
        if (embed.mode === 'quantum') {
          const circuit = embed.qTheta ? P.qTheta : embed.fixedParams;
          const probs = QNN.evalDistribution(circuit, embed.qQubits, embed.qLayers, a);
          feats = quantumFeatures(probs, embed.qQubits, qDim);
        } else {
          feats = a;
        }
        q = new Float64Array(d);
        for (let k = 0; k < d; k++) {
          let s = embed.qBias[k];
          for (let j = 0; j < qDim; j++) s += embed.qProj[k * qDim + j] * feats[j];
          q[k] = s;
        }
        embedCache[i] = { tok, a, feats };
      }
      for (let k = 0; k < d; k++) x[i * d + k] = P.tokEmb[tok + k] + P.posEmb[i * d + k] + (q ? q[k] : 0);
    }
    const layers = [];
    for (let l = 0; l < cfg.layers; l++) {
      const ln1g = P['l' + l + '_ln1g'], ln1b = P['l' + l + '_ln1b'];
      const Wq = P['l' + l + '_Wq'], Wk = P['l' + l + '_Wk'], Wv = P['l' + l + '_Wv'], Wo = P['l' + l + '_Wo'];
      const ln2g = P['l' + l + '_ln2g'], ln2b = P['l' + l + '_ln2b'];
      const W1 = P['l' + l + '_W1'], b1 = P['l' + l + '_b1'];
      const W2 = P['l' + l + '_W2'], b2 = P['l' + l + '_b2'];
      const ln1 = layerNormForward(x, ln1g, ln1b, d);
      const h1 = ln1.y;
      const q = matmul(h1, Wq, t, d, d);
      const k = matmul(h1, Wk, t, d, d);
      const vv = matmul(h1, Wv, t, d, d);
      const att = attentionForward(q, k, vv, Wo, cfg);
      const x1 = new Float64Array(t * d);
      for (let i = 0; i < t * d; i++) x1[i] = x[i] + att.out[i];
      const ln2 = layerNormForward(x1, ln2g, ln2b, d);
      const h2 = ln2.y;
      const z = matmul(h2, W1, t, d, 4 * d);
      const a = new Float64Array(t * 4 * d);
      for (let i = 0; i < t * 4 * d; i++) a[i] = gelu(z[i] + b1[i % (4 * d)]);
      const m = matmul(a, W2, t, 4 * d, d);
      const x2 = new Float64Array(t * d);
      for (let i = 0; i < t * d; i++) x2[i] = x1[i] + m[i] + b2[i % d];
      layers.push({
        x, h1, q, k, v: vv, att: att.cache, x1, h2, z, a, m, d,
        ln1g, ln1mean: Array.isArray(ln1.mean) ? ln1.mean : Array.from(ln1.mean),
        ln1rstd: Array.isArray(ln1.rstd) ? ln1.rstd : Array.from(ln1.rstd),
        ln2g, ln2mean: Array.isArray(ln2.mean) ? ln2.mean : Array.from(ln2.mean),
        ln2rstd: Array.isArray(ln2.rstd) ? ln2.rstd : Array.from(ln2.rstd),
      });
      x = x2;
    }
    const lnf = layerNormForward(x, P.lnf_g, P.lnf_b, d);
    const logits = matmul(lnf.y, P.lmHead, t, d, v);
    return { logits, cache: { layers, x, hf: lnf.y, meanF: Array.isArray(lnf.mean) ? lnf.mean : Array.from(lnf.mean), rstdF: Array.isArray(lnf.rstd) ? lnf.rstd : Array.from(lnf.rstd), t, d, v, embedCache } };
  }

  // dLogits is the scaled gradient of the loss wrt logits; accumulates all
  // parameter gradients and returns the gradient wrt the final LN input.
  function headBackward(dLogits, cache, P, grads) {
    const { t, d, v, hf, x, meanF, rstdF } = cache;
    const dW = new Float64Array(d * v);
    const dx = new Float64Array(t * d);
    for (let i = 0; i < t; i++) {
      for (let j = 0; j < v; j++) {
        const g = dLogits[i * v + j];
        if (g === 0) continue;
        for (let c = 0; c < d; c++) {
          dW[c * v + j] += hf[i * d + c] * g;
          dx[i * d + c] += g * P.lmHead[c * v + j];
        }
      }
    }
    const lnf = layerNormBackward(dx, x, P.lnf_g, meanF, rstdF, d);
    grads.lnf_g = addInto(grads.lnf_g, lnf.dgamma);
    grads.lnf_b = addInto(grads.lnf_b, lnf.dbeta);
    grads.lmHead = addInto(grads.lmHead, dW);
    return lnf.dx; // gradient wrt the last layer output
  }

  function layerBackward(g, cache, l, P, grads, trace) {
    const { x, h1, att, x1, ln1g, ln1mean, ln1rstd, ln2g, ln2mean, ln2rstd, d } = cache;
    const dxh2 = mlpBackward(g, {
      h2: cache.h2, z: cache.z, a: cache.a, x1,
      W1: P['l' + l + '_W1'], W2: P['l' + l + '_W2'],
      b1: P['l' + l + '_b1'], b2: P['l' + l + '_b2'],
      t: g.length / d, d,
    }, l, P, grads, trace);
    const ln2 = layerNormBackward(dxh2, x1, ln2g, ln2mean, ln2rstd, d);
    grads['l' + l + '_ln2g'] = addInto(grads['l' + l + '_ln2g'], ln2.dgamma);
    grads['l' + l + '_ln2b'] = addInto(grads['l' + l + '_ln2b'], ln2.dbeta);
    // The attention output is part of x1 = x + att.out, so the gradient wrt
    // att.out is the gradient wrt x1: g (residual from x2 = x1 + m + b2)
    // plus ln2.dx (gradient from the LN2/MLP path).
    if (trace) console.log('LN2', JSON.stringify({ dxh2: normVec(dxh2), x1: normVec(x1), mean: ln2mean, rstd: ln2rstd, gamma: normVec(ln2g), dx: normVec(ln2.dx), dg: normVec(ln2.dgamma), db: normVec(ln2.dbeta) }));
    const dOut = new Float64Array(g.length);
    for (let i = 0; i < g.length; i++) dOut[i] = g[i] + ln2.dx[i];
    const dxh1 = attentionBackward(dOut, att, h1, l, P, grads, trace);
    const ln1 = layerNormBackward(dxh1, x, ln1g, ln1mean, ln1rstd, d);
    grads['l' + l + '_ln1g'] = addInto(grads['l' + l + '_ln1g'], ln1.dgamma);
    grads['l' + l + '_ln1b'] = addInto(grads['l' + l + '_ln1b'], ln1.dbeta);
    if (trace) console.log('LN1', JSON.stringify({ dxh1: normVec(dxh1), x: normVec(x), mean: ln1mean, rstd: ln1rstd, gamma: normVec(ln1g), dx: normVec(ln1.dx), dg: normVec(ln1.dgamma), db: normVec(ln1.dbeta) }));
    const dx = new Float64Array(g.length);
    for (let i = 0; i < g.length; i++) dx[i] = g[i] + ln1.dx[i] + ln2.dx[i];
    if (trace) (trace.branches || (trace.branches = [])).push({ l, g: normVec(g), dxh1: normVec(dxh1), dxh2: normVec(dxh2), ln1: normVec(ln1.dx), ln2: normVec(ln2.dx), out: normVec(dx) });
    return dx;
  }

  function normVec(a) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * a[i];
    return Math.sqrt(s);
  }

  function zeroGrads(model) {
    const grads = {};
    for (const p of model.params) grads[p.name] = zeros(p.data.length);
    return grads;
  }

  // One sample, mean loss over its t positions (scale = 1/t), with gradients.
  // The optional trace collects the head/layer input gradients for debugging.
  function sampleGrads(model, tokens, targets, scale, trace) {
    const { logits, cache } = forwardSample(model.P, tokens, model.config, model.embed);
    const t = tokens.length;
    const v = model.config.vocab;
    const probs = softmaxRows(logits, t, v);
    const dLogits = new Float64Array(t * v);
    let loss = 0;
    for (let i = 0; i < t; i++) {
      const y = targets[i];
      const p = Math.max(1e-12, probs[i * v + y]);
      loss -= Math.log(p);
      for (let j = 0; j < v; j++) dLogits[i * v + j] = (probs[i * v + j] - (j === y ? 1 : 0)) * scale;
    }
    loss *= scale;
    const grads = zeroGrads(model);
    let dx = headBackward(dLogits, cache, model.P, grads);
    const dxLayers = [];
    if (trace) { trace.head = dx; trace.branches = []; trace.cache = cache; }
    for (let l = model.config.layers - 1; l >= 0; l--) {
      dx = layerBackward(dx, cache.layers[l], l, model.P, grads, trace);
      if (trace) dxLayers.push(dx);
    }
    if (trace) trace.layers = dxLayers;
    if (model.embed) backwardEmbed(model, tokens, cache, dx, grads);
    // dx is now the gradient wrt the embedding+position input.
    for (let i = 0; i < t; i++) {
      const tok = tokens[i] * model.config.dModel;
      for (let k = 0; k < model.config.dModel; k++) {
        grads.tokEmb[tok + k] += dx[i * model.config.dModel + k];
        grads.posEmb[i * model.config.dModel + k] += dx[i * model.config.dModel + k];
      }
    }
    return { loss, grads };
  }

  // ------------------------------------------------------------------- model

  // A deterministic ansatz for the quantum feature map.  By default the
  // circuit is fixed and the trainable parameters are the classical
  // projections qW/qProj.  With config.quantumTrainable the 12 circuit
  // angles are added to the parameter set and updated with exact
  // parameter-shift gradients, which makes it a true hybrid embedding.
  const Q_QUBITS = 3;
  const Q_LAYERS = 2;
  const Q_FIXED = (() => {
    const rnd = QNN.mulberry32(0x51ed270b);
    const p = QNN.buildParams(Q_QUBITS, Q_LAYERS);
    for (let i = 0; i < p.length; i++) p[i] = (rnd() * 2 - 1) * 0.55;
    return p;
  })();

  function createModel(config, seed) {
    const rng = mulberry32(seed || 1);
    const { vocab, block, dModel, heads, layers } = config;
    if (dModel % heads !== 0) throw new Error('dModel must be divisible by heads');
    const P = {};
    const params = [];
    function add(name, data) { P[name] = data; params.push({ name, data }); }
    add('tokEmb', randn(rng, vocab * dModel, 0.02));
    add('posEmb', randn(rng, block * dModel, 0.01));
    for (let l = 0; l < layers; l++) {
      add('l' + l + '_ln1g', new Float64Array(dModel).fill(1));
      add('l' + l + '_ln1b', zeros(dModel));
      add('l' + l + '_Wq', randn(rng, dModel * dModel, Math.sqrt(2 / dModel)));
      add('l' + l + '_Wk', randn(rng, dModel * dModel, Math.sqrt(2 / dModel)));
      add('l' + l + '_Wv', randn(rng, dModel * dModel, Math.sqrt(2 / dModel)));
      add('l' + l + '_Wo', randn(rng, dModel * dModel, Math.sqrt(2 / dModel)));
      add('l' + l + '_ln2g', new Float64Array(dModel).fill(1));
      add('l' + l + '_ln2b', zeros(dModel));
      add('l' + l + '_W1', randn(rng, dModel * 4 * dModel, Math.sqrt(2 / dModel)));
      add('l' + l + '_b1', zeros(4 * dModel));
      add('l' + l + '_W2', randn(rng, 4 * dModel * dModel, Math.sqrt(2 / dModel)));
      add('l' + l + '_b2', zeros(dModel));
    }
    add('lnf_g', new Float64Array(dModel).fill(1));
    add('lnf_b', zeros(dModel));
    add('lmHead', randn(rng, dModel * vocab, 0.02));
    let embed = null;
    if (config.embedMode) {
      const qDim = config.qDim || 3;
      const trainable = config.quantumTrainable === true;
      embed = {
        mode: config.embedMode,
        qDim,
        qQubits: Q_QUBITS,
        qLayers: Q_LAYERS,
        fixedParams: trainable ? null : Q_FIXED,
        qTheta: trainable ? Float64Array.from(Q_FIXED) : null,
        qW: randn(rng, dModel * qDim, 1 / Math.sqrt(dModel)),
        qProj: randn(rng, dModel * qDim, 1 / Math.sqrt(dModel)),
        qBias: zeros(dModel),
      };
      add('qW', embed.qW);
      add('qProj', embed.qProj);
      add('qBias', embed.qBias);
      if (trainable) add('qTheta', embed.qTheta);
    }
    const model = {
      config, P, params, embed,
      forward: (tokens) => forwardSample(P, tokens, config, embed),
      sampleGrads: (tokens, targets, scale, trace) => sampleGrads({ P, config, params, embed }, tokens, targets, scale, trace),
    };
    return model;
  }

  function countParams(config) {
    const { vocab, block, dModel, layers } = config;
    let n = vocab * dModel + block * dModel + 2 * dModel + dModel * vocab;
    if (config.embedMode) {
      const qDim = config.qDim || 3;
      n += 2 * dModel * qDim + dModel;
      if (config.quantumTrainable) n += Q_QUBITS * Q_LAYERS * 2;
    }
    for (let l = 0; l < layers; l++) {
      n += 2 * dModel;             // ln1 g/b
      n += 4 * dModel * dModel;    // q/k/v/o
      n += 2 * dModel;             // ln2 g/b
      n += 4 * dModel * dModel;    // W1
      n += 4 * dModel;             // b1
      n += 4 * dModel * dModel;    // W2
      n += dModel;                 // b2
    }
    return n;
  }

  // ---------------------------------------------------------------- trainer

  function createTrainer(prepared, config, options) {
    const opts = options || {};
    const lr = opts.lr == null ? 0.02 : opts.lr;
    const batchSize = opts.batch == null ? 8 : opts.batch;
    const weightDecay = opts.weightDecay == null ? 0.01 : opts.weightDecay;
    const clip = opts.clip == null ? 1.0 : opts.clip;
    const totalSteps = opts.totalSteps || 0;
    const warmup = Math.max(0, opts.warmup == null ? 0 : opts.warmup);
    const minLr = opts.minLr == null ? lr * 0.1 : opts.minLr;
    const useCosine = opts.cosine !== false && totalSteps > 0;
    const evalEvery = Math.max(0, opts.evalEvery || 0);
    const model = createModel(config, opts.seed || 1);
    const grads = zeroGrads(model);
    const m = model.params.map((p) => zeros(p.data.length));
    const v = model.params.map((p) => zeros(p.data.length));
    let stepCount = 0;
    const trainTokens = prepared.train.tokens;
    const valTokens = prepared.val.tokens;
    const block = config.block;

    function sampleBatch() {
      const inputs = new Int32Array(batchSize * block);
      const targets = new Int32Array(batchSize * block);
      for (let b = 0; b < batchSize; b++) {
        const maxStart = trainTokens.length - block - 1;
        const off = Math.max(0, Math.floor(rngNext() * (maxStart + 1)));
        for (let i = 0; i < block; i++) {
          inputs[b * block + i] = trainTokens[off + i];
          targets[b * block + i] = trainTokens[off + i + 1];
        }
      }
      return { inputs, targets };
    }
    // per-trainer RNG, separate from the model seed so data order is reproducible
    let rngState = (opts.seed || 1) ^ 0x9e3779b9;
    function rngNext() {
      rngState = (rngState + 0x6d2b79f5) >>> 0;
      let t = rngState;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    // Effective learning rate: linear warmup, then cosine decay to minLr.
    // With no totalSteps (tests, benchmarks) this is the constant base lr.
    function currentLr() {
      if (warmup > 0 && stepCount < warmup) return lr * (stepCount + 1) / warmup;
      if (!useCosine) return lr;
      const span = Math.max(1, totalSteps - warmup);
      const t = Math.min(1, Math.max(0, (stepCount - warmup) / span));
      return minLr + 0.5 * (lr - minLr) * (1 + Math.cos(Math.PI * t));
    }

    function step() {
      const { inputs, targets } = sampleBatch();
      for (let i = 0; i < model.params.length; i++) grads[model.params[i].name].fill(0);
      let loss = 0;
      const scale = 1 / (batchSize * block);
      for (let b = 0; b < batchSize; b++) {
        const tokens = Array.from(inputs.subarray(b * block, (b + 1) * block));
        const tg = Array.from(targets.subarray(b * block, (b + 1) * block));
        const r = model.sampleGrads(tokens, tg, scale);
        loss += r.loss;
        for (const p of model.params) {
          const g = grads[p.name];
          const rg = r.grads[p.name];
          for (let i = 0; i < g.length; i++) g[i] += rg[i];
        }
      }
      // clip
      let norm = 0;
      for (const p of model.params) { const g = grads[p.name]; for (let i = 0; i < g.length; i++) norm += g[i] * g[i]; }
      norm = Math.sqrt(norm);
      if (norm > clip && norm > 0) {
        const s = clip / norm;
        for (const p of model.params) { const g = grads[p.name]; for (let i = 0; i < g.length; i++) g[i] *= s; }
      }
      stepCount++;
      const lrNow = currentLr();
      const b1 = 0.9, b2 = 0.999, eps = 1e-8;
      for (let i = 0; i < model.params.length; i++) {
        const p = model.params[i];
        const g = grads[p.name];
        const mi = m[i], vi = v[i];
        for (let k = 0; k < p.data.length; k++) {
          const gi = g[k];
          mi[k] = b1 * mi[k] + (1 - b1) * gi;
          vi[k] = b2 * vi[k] + (1 - b2) * gi * gi;
          const mh = mi[k] / (1 - Math.pow(b1, stepCount));
          const vh = vi[k] / (1 - Math.pow(b2, stepCount));
          p.data[k] -= lrNow * mh / (Math.sqrt(vh) + eps);
          // Circuit angles are not decayed toward zero: that would bias the
          // ansatz to the identity rather than regularize it.
          if (weightDecay && p.name !== 'qTheta') p.data[k] -= lrNow * weightDecay * p.data[k];
        }
      }
      if (evalEvery > 0 && stepCount % evalEvery === 0) evaluateBest({ tokens: valTokens });
      return loss;
    }

    function evaluate(dataset) {
      const tokens = dataset.tokens;
      if (tokens.length < block + 1) return { loss: NaN, ppl: NaN, accuracy: NaN, n: 0 };
      const t0 = performance.now ? performance.now() : Date.now();
      let loss = 0, windows = 0, correct = 0, total = 0;
      for (let off = 0; off + block < tokens.length; off += block) {
        const arr = [];
        const tgt = [];
        for (let i = 0; i < block; i++) { arr.push(tokens[off + i]); tgt.push(tokens[off + i + 1]); }
        const { logits } = model.forward(arr);
        const probs = softmaxRows(logits, block, config.vocab);
        for (let i = 0; i < block; i++) {
          const y = tgt[i];
          loss -= Math.log(Math.max(1e-12, probs[i * config.vocab + y]));
          let pred = 0;
          for (let j = 1; j < config.vocab; j++) if (probs[i * config.vocab + j] > probs[i * config.vocab + pred]) pred = j;
          if (pred === y) correct++;
          total++;
        }
        windows++;
      }
      loss /= Math.max(1, windows * block);
      return { loss, ppl: Math.exp(Math.min(700, loss)), accuracy: total ? correct / total : NaN, n: windows * block, ms: (performance.now ? performance.now() : Date.now()) - t0 };
    }

    function generate(prompt, n, genOptions) {
      const opts = genOptions || {};
      const temperature = opts.temperature == null ? 1.0 : opts.temperature;
      const topK = opts.topK || 0;
      const seed = opts.seed == null ? 1 : opts.seed;
      const rng = mulberry32(seed);
      const promptTokens = Array.from(prepared.tokenizer.encode(prompt));
      let context = promptTokens.slice(-block);
      let out = prompt;
      for (let i = 0; i < n; i++) {
        if (context.length === 0) context = [prepared.tokenizer.encode(' ')[0] || 0];
        const logits = model.forward(context).logits;
        const row = logits.subarray((context.length - 1) * config.vocab, context.length * config.vocab);
        let next;
        if (temperature === 0) {
          let best = 0;
          for (let j = 1; j < row.length; j++) if (row[j] > row[best]) best = j;
          next = best;
        } else {
          const t = Math.max(1e-6, temperature);
          const scaled = new Float64Array(row.length);
          let max = -Infinity;
          for (let j = 0; j < row.length; j++) { scaled[j] = row[j] / t; if (scaled[j] > max) max = scaled[j]; }
          // top-k filter before softmax
          let threshold = -Infinity;
          if (topK > 0 && topK < row.length) {
            const sorted = Array.from(row).sort((a, b) => b - a);
            threshold = sorted[Math.min(topK, sorted.length) - 1] / t;
          }
          const probs = new Float64Array(row.length);
          let sum = 0;
          for (let j = 0; j < row.length; j++) {
            const val = scaled[j] >= threshold ? Math.exp(scaled[j] - max) : 0;
            probs[j] = val; sum += val;
          }
          let r = rng() * sum;
          next = row.length - 1;
          for (let j = 0; j < row.length; j++) { r -= probs[j]; if (r <= 0) { next = j; break; } }
        }
        context.push(next);
        if (context.length > block) context.shift();
        out += prepared.tokenizer.decode([next]);
      }
      return out;
    }

    // Best-on-validation checkpoint. The end of a run is not necessarily the
    // best model: late divergence on a small corpus is common, so keep the
    // lowest-val snapshot and restore it before sampling or reporting.
    let best = null;
    function evaluateBest(dataset) {
      const e = evaluate(dataset || { tokens: valTokens });
      if (!best || e.loss < best.loss) {
        best = {
          loss: e.loss, ppl: e.ppl, accuracy: e.accuracy, step: stepCount,
          params: model.params.map((p) => p.data.slice()),
        };
      }
      return e;
    }
    function restoreBest() {
      if (!best) return null;
      for (let i = 0; i < model.params.length; i++) model.params[i].data.set(best.params[i]);
      return best;
    }

    return {
      model, config, step, evaluate, generate, evaluateBest, restoreBest,
      get best() { return best; },
      get lr() { return currentLr(); },
      get stepCount() { return stepCount; },
      get params() { return model.params; },
    };
  }

  // ---------------------------------------------------------------- data

  function charTokenizer(corpus) {
    if (typeof corpus !== 'string' || corpus.length === 0) throw new Error('corpus must be a non-empty string');
    // Reserved control character: unseen input maps here instead of aborting inference.
    const UNK = '\u0001';
    const vocab = Array.from(new Set(corpus + UNK)).sort();
    const index = new Map(vocab.map((ch, i) => [ch, i]));
    const unk = index.get(UNK);
    return {
      vocab,
      index,
      size: vocab.length,
      encode: (s) => Array.from(s, (ch) => {
        const i = index.get(ch);
        return i === undefined ? unk : i;
      }),
      decode: (indices) => indices.map((i) => (vocab[i] === UNK ? '' : vocab[i])).join(''),
    };
  }

  function makeDataset(text, block, tokenizer) {
    if (typeof text !== 'string') throw new Error('text must be a string');
    if (!Number.isInteger(block) || block < 2) throw new Error('block must be an integer >= 2');
    if (!tokenizer || !tokenizer.encode) throw new Error('a charTokenizer is required');
    const tokens = tokenizer.encode(text);
    if (tokens.length < block + 1) throw new Error('corpus too small for the requested block');
    return { tokens: Int32Array.from(tokens), block, vocabSize: tokenizer.size, tokenizer };
  }

  function splitDataset(data, trainFrac) {
    const frac = trainFrac == null ? 0.9 : trainFrac;
    const cut = Math.max(1, Math.min(data.tokens.length - 2, Math.floor(data.tokens.length * frac)));
    return {
      train: { tokens: data.tokens.slice(0, cut), block: data.block, vocabSize: data.vocabSize, tokenizer: data.tokenizer },
      val: { tokens: data.tokens.slice(cut), block: data.block, vocabSize: data.vocabSize, tokenizer: data.tokenizer },
    };
  }

  function prepare(text, block, trainFrac) {
    const tokenizer = charTokenizer(text);
    const data = makeDataset(text, block, tokenizer);
    return Object.assign(splitDataset(data, trainFrac), { tokenizer, vocabSize: tokenizer.size });
  }

  // Like prepare(), but shrinks the context window when the corpus is too
  // short for a 90/10 split to leave at least block+1 tokens on each side.
  // This lets tiny corpora (and the OS shell's small /tiny.txt style inputs)
  // train instead of failing in makeDataset().
  function prepareAdaptive(text, maxBlock, trainFrac) {
    if (typeof text !== 'string') throw new Error('text must be a string');
    if (!Number.isInteger(maxBlock) || maxBlock < 2) throw new Error('maxBlock must be an integer >= 2');
    const tokenizer = charTokenizer(text);
    const tokens = tokenizer.encode(text);
    let block = Math.min(maxBlock, Math.floor(tokens.length / 2 - 1));
    if (block < 2) throw new Error('corpus too small: need at least 6 tokens for a 2-token window');
    block = Math.max(2, block);
    const need = block + 1;
    const frac = trainFrac == null ? 0.9 : trainFrac;
    let cut = Math.floor(tokens.length * frac);
    cut = Math.max(need, Math.min(tokens.length - need, cut));
    return {
      train: { tokens: Int32Array.from(tokens.slice(0, cut)), block, vocabSize: tokenizer.size, tokenizer },
      val: { tokens: Int32Array.from(tokens.slice(cut)), block, vocabSize: tokenizer.size, tokenizer },
      tokenizer, vocabSize: tokenizer.size, block,
    };
  }

  const DEMO = [
    'QMinSky is a small browser operating system for quantum simulation experiments.',
    'Its terminal runs a virtual filesystem, a scheduler, a qsim statevector engine and a tiny QNN lab.',
    'The photonic studio compares an exact real SO(4) synthesis with a fixed-point table and an ideal single-photon mesh.',
    'Every number in the studio is a code or model measurement, not a hardware calibration.',
    'The same discipline applies here: a tiny language model is a prototype, not a claim about production machines.',
    'It learns the rhythm of short sentences, then generates new ones from a prompt.',
    'Keep the vocabulary small, the context short, and the claims honest.',
    'A transformer is only a stepping stone until the data, tokens and attention scale with the problem.',
  ].join(' ');

  function demoCorpus() { return DEMO; }

  return {
    demoCorpus, charTokenizer, makeDataset, splitDataset, prepare, prepareAdaptive,
    createModel, createTrainer, countParams, sampleGrads, forwardSample,
    layerNormBackward, mlpBackward, attentionBackward, attentionForward,
  };
});