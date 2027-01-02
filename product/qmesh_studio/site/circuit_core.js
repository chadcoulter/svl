/* ================================================================
   QMinSky circuit core — classical statevector simulator + Grover.

   This is a classical simulation of quantum mechanics: complex
   statevectors, unitary gates, and sampled measurements. It is not
   hardware and makes no timing/energy claims. n <= 16 keeps the
   statevector manageable; the UI caps the Bloch grid at 8 qubits.
   ================================================================ */
(function (root) {
  if (root.QMSCircuit) return;

  function canonical(v) {
    if (v === undefined) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    var keys = Object.keys(v).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) parts.push(JSON.stringify(keys[i]) + ':' + canonical(v[keys[i]]));
    return '{' + parts.join(',') + '}';
  }

  function mul(a, b) { return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re }; }
  function add(a, b) { return { re: a.re + b.re, im: a.im + b.im }; }
  function scale(a, s) { return { re: a.re * s, im: a.im * s }; }

  /* 2x2 complex unitary as [[a,b],[c,d]] with {re,im}. */
  function gateMatrix(type, angle) {
    var t = Number(angle || 0);
    var c = Math.cos(t / 2), s = Math.sin(t / 2);
    switch (type) {
      case 'h': return [{ re: 1/Math.SQRT2, im: 0 }, { re: 1/Math.SQRT2, im: 0 }, { re: 1/Math.SQRT2, im: 0 }, { re: -1/Math.SQRT2, im: 0 }];
      case 'x': return [{re:0,im:0},{re:1,im:0},{re:1,im:0},{re:0,im:0}];
      case 'y': return [{re:0,im:0},{re:0,im:-1},{re:0,im:1},{re:0,im:0}];
      case 'z': return [{re:1,im:0},{re:0,im:0},{re:0,im:0},{re:-1,im:0}];
      case 's': return [{re:1,im:0},{re:0,im:0},{re:0,im:0},{re:0,im:1}];
      case 'sdg': return [{re:1,im:0},{re:0,im:0},{re:0,im:0},{re:0,im:-1}];
      case 't': return [{re:1,im:0},{re:0,im:0},{re:0,im:0},{re:Math.cos(Math.PI/8),im:Math.sin(Math.PI/8)}];
      case 'tdg': return [{re:1,im:0},{re:0,im:0},{re:0,im:0},{re:Math.cos(Math.PI/8),im:-Math.sin(Math.PI/8)}];
      case 'rx': return [{re:c,im:0},{re:0,im:-s},{re:0,im:-s},{re:c,im:0}];
      case 'ry': return [{re:c,im:0},{re:-s,im:0},{re:s,im:0},{re:c,im:0}];
      case 'rz': return [{re:Math.cos(-t/2),im:Math.sin(-t/2)},{re:0,im:0},{re:0,im:0},{re:Math.cos(t/2),im:Math.sin(t/2)}];
      default: return null;
    }
  }

  function apply1Q(st, n, q, u) {
    if (!u) return;
    var shift = 1 << (n - 1 - q);
    for (var i = 0; i < (1 << n); i += 2 * shift) {
      for (var j = 0; j < shift; j++) {
        var a = i + j, b = a + shift;
        var A = { re: st.re[a], im: st.im[a] };
        var B = { re: st.re[b], im: st.im[b] };
        st.re[a] = u[0].re * A.re - u[0].im * A.im + u[1].re * B.re - u[1].im * B.im;
        st.im[a] = u[0].re * A.im + u[0].im * A.re + u[1].re * B.im + u[1].im * B.re;
        st.re[b] = u[2].re * A.re - u[2].im * A.im + u[3].re * B.re - u[3].im * B.im;
        st.im[b] = u[2].re * A.im + u[2].im * A.re + u[3].re * B.im + u[3].im * B.re;
      }
    }
  }

  function applyCX(st, n, c, t) {
    var cbit = 1 << (n - 1 - c), tbit = 1 << (n - 1 - t);
    for (var i = 0; i < (1 << n); i++) {
      if ((i & cbit) && !(i & tbit)) {
        var j = i ^ tbit;
        var tr = st.re[i], ti = st.im[i];
        st.re[i] = st.re[j]; st.im[i] = st.im[j];
        st.re[j] = tr; st.im[j] = ti;
      }
    }
  }

  function applyCZ(st, n, c, t) {
    var cbit = 1 << (n - 1 - c), tbit = 1 << (n - 1 - t);
    for (var i = 0; i < (1 << n); i++) {
      if ((i & cbit) && (i & tbit)) { st.re[i] = -st.re[i]; st.im[i] = -st.im[i]; }
    }
  }

  function applySWAP(st, n, a, b) {
    var abit = 1 << (n - 1 - a), bbit = 1 << (n - 1 - b);
    for (var i = 0; i < (1 << n); i++) {
      if (!(i & abit) && (i & bbit)) {
        var j = i ^ abit ^ bbit;
        var tr = st.re[i], ti = st.im[i];
        st.re[i] = st.re[j]; st.im[i] = st.im[j];
        st.re[j] = tr; st.im[j] = ti;
      }
    }
  }

  function simulate(spec) {
    var n = Math.max(1, Math.min(16, spec.n | 0));
    var dim = 1 << n;
    var re = new Float64Array(dim), im = new Float64Array(dim);
    re[0] = 1;
    var gates = spec.gates || [];
    for (var g = 0; g < gates.length; g++) {
      var gt = gates[g];
      if (gt.type === 'cx' || gt.type === 'cz' || gt.type === 'swap') {
        if (gt.type === 'cx') applyCX(stHolder(re, im), n, gt.q | 0, gt.q2 | 0);
        else if (gt.type === 'cz') applyCZ(stHolder(re, im), n, gt.q | 0, gt.q2 | 0);
        else applySWAP(stHolder(re, im), n, gt.q | 0, gt.q2 | 0);
      } else {
        var u = gateMatrix(gt.type, gt.angle);
        if (u) apply1Q(stHolder(re, im), n, gt.q | 0, u);
      }
    }
    return { n: n, re: re, im: im };
  }

  /* Small adapter so the gate helpers take a state object; kept explicit. */
  function stHolder(re, im) { return { re: re, im: im }; }

  function probabilities(st) {
    var out = new Float64Array(st.re.length);
    for (var i = 0; i < out.length; i++) out[i] = st.re[i] * st.re[i] + st.im[i] * st.im[i];
    return out;
  }

  function bits(index, n) {
    var s = '';
    for (var q = n - 1; q >= 0; q--) s += (index & (1 << q)) ? '1' : '0';
    return s;
  }

  function indexOfBits(bitsStr) {
    var idx = 0;
    for (var i = 0; i < bitsStr.length; i++) {
      idx = idx * 2 + (bitsStr.charAt(i) === '1' ? 1 : 0);
    }
    return idx;
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function sample(probs, shots, seed) {
    var counts = {};
    var rnd = mulberry32(seed >>> 0);
    var total = 0;
    for (var i = 0; i < probs.length; i++) total += probs[i];
    var cum = new Float64Array(probs.length);
    var acc = 0;
    for (var j = 0; j < probs.length; j++) { acc += probs[j] / (total || 1); cum[j] = acc; }
    for (var s = 0; s < shots; s++) {
      var r = rnd();
      var idx = 0;
      while (idx < cum.length - 1 && cum[idx] < r) idx++;
      var b = bits(idx, probs._n || 0);
      counts[b] = (counts[b] || 0) + 1;
    }
    return counts;
  }

  function run(spec, shots, seed) {
    shots = shots || 0;
    seed = seed == null ? 1234 : (seed >>> 0);
    var st = simulate(spec);
    var probs = probabilities(st);
    probs._n = st.n;
    var exact = [];
    for (var i = 0; i < probs.length; i++) exact.push({ bits: bits(i, st.n), prob: probs[i] });
    exact.sort(function (a, b) { return b.prob - a.prob; });
    var counts = shots > 0 ? sample(probs, shots, seed) : {};
    var top = exact.slice(0, 10).map(function (e) { return { bits: e.bits, prob: e.prob, count: counts[e.bits] || 0 }; });
    var target = null;
    if (spec.meta && spec.meta.target) {
      var tb = String(spec.meta.target);
      if (/^[01]+$/.test(tb) && tb.length === st.n) target = tb;
      else if (/^\d+$/.test(tb)) target = bits(parseInt(tb, 10), st.n);
    }
    var targetCount = target ? (counts[target] || 0) : 0;
    return {
      n: st.n,
      gates: spec.gates,
      shots: shots,
      seed: seed,
      counts: counts,
      top: top,
      target: target,
      targetCount: targetCount,
      targetProb: target ? (probs[indexOfBits(target)] || 0) : null,
      probabilities: exact.slice(0, 20)
    };
  }

  function bloch(st, n, q) {
    var dim = 1 << n;
    var shift = 1 << (n - 1 - q);
    var r00 = 0, r01 = 0, r10 = 0, r11 = 0;
    // rho[a][b] = sum_other psi(other,a) conj(ψ(other,b)).
    // For each basis state with q=0, its partner has q=1 and the same other bits.
    for (var base = 0; base < dim; base++) {
      if ((base >>> (n - 1 - q)) & 1) continue;
      var i0 = base, i1 = base ^ shift;
      r00 += st.re[i0] * st.re[i0] + st.im[i0] * st.im[i0];
      r01 += st.re[i1] * st.re[i0] + st.im[i1] * st.im[i0];
      r10 += st.re[i0] * st.re[i1] + st.im[i0] * st.im[i1];
      r11 += st.re[i1] * st.re[i1] + st.im[i1] * st.im[i1];
    }
    return {
      x: r01 + r10,
      y: r10 - r01,
      z: r00 - r11,
      p0: r00,
      p1: r11
    };
  }

  function groverSpec(n, target, maxK) {
    n = Math.max(1, Math.min(12, n | 0));
    var tb = String(target);
    if (/^\d+$/.test(tb)) tb = bits(parseInt(tb, 10), n);
    if (!/^[01]+$/.test(tb) || tb.length !== n) throw new Error('target must be ' + n + ' bits or an integer 0..' + ((1 << n) - 1));
    var N = 1 << n;
    var maxK2 = maxK || (Math.ceil(Math.PI / 4 * Math.sqrt(N)) + 2);
    var best = null;
    for (var k = 0; k <= maxK2; k++) {
      var gates = [];
      for (var q = 0; q < n; q++) gates.push({ type: 'h', q: q });
      for (var it = 0; it < k; it++) {
        gates.push({ type: 'oracle', q: null, target: tb });
        for (var q2 = 0; q2 < n; q2++) gates.push({ type: 'h', q: q2 });
        for (var q3 = 0; q3 < n; q3++) gates.push({ type: 'x', q: q3 });
        gates.push({ type: 'oracle', q: null, target: tb, diffusion: true });
        for (var q4 = 0; q4 < n; q4++) gates.push({ type: 'x', q: q4 });
        for (var q5 = 0; q5 < n; q5++) gates.push({ type: 'h', q: q5 });
      }
      var st = simulate({ n: n, gates: gates });
      var probs = probabilities(st);
      var tp = probs[indexOfBits(tb)] || 0;
      if (!best || tp > best.tp + 1e-15) best = { k: k, tp: tp, gates: gates, target: tb };
    }
    return { n: n, target: tb, gates: best.gates, meta: { grover: true, iterations: best.k, target: tb, targetProbability: best.tp } };
  }

  /* Apply the Grover oracle/diffusion markers used by groverSpec. */
  function applySpec(st, n, gates) {
    // The simulator treats 'oracle' with diffusion=true as the multi-controlled Z
    // after the X/H sandwich, and plain oracle as a phase flip on the target.
    for (var i = 0; i < gates.length; i++) {
      var g = gates[i];
      if (g.type === 'oracle') {
        if (g.diffusion) {
          // phase flip on |11..1> after the X/H wrapper is handled by the wrapper gates;
          // here apply the phase flip to the all-ones state (the wrapper has prepared it).
          var idx = (1 << n) - 1;
          st.re[idx] = -st.re[idx]; st.im[idx] = -st.im[idx];
        } else {
          var idx = indexOfBits(g.target);
          st.re[idx] = -st.re[idx]; st.im[idx] = -st.im[idx];
        }
      }
    }
    return st;
  }

  // Patch simulate to route Grover markers through applySpec.
  var baseSimulate = simulate;
  simulate = function (spec) {
    var n = Math.max(1, Math.min(16, spec.n | 0));
    var dim = 1 << n;
    var re = new Float64Array(dim), im = new Float64Array(dim);
    re[0] = 1;
    var st = { re: re, im: im };
    var gates = spec.gates || [];
    for (var g = 0; g < gates.length; g++) {
      var gt = gates[g];
      if (gt.type === 'oracle') { applySpec(st, n, [gt]); continue; }
      if (gt.type === 'cx' || gt.type === 'cz' || gt.type === 'swap') {
        if (gt.type === 'cx') applyCX(st, n, gt.q | 0, gt.q2 | 0);
        else if (gt.type === 'cz') applyCZ(st, n, gt.q | 0, gt.q2 | 0);
        else applySWAP(st, n, gt.q | 0, gt.q2 | 0);
      } else {
        var u = gateMatrix(gt.type, gt.angle);
        if (u) apply1Q(st, n, gt.q | 0, u);
      }
    }
    return { n: n, re: re, im: im };
  };

  root.QMSCircuit = {
    simulate: simulate,
    run: run,
    bloch: bloch,
    groverSpec: groverSpec,
    gateMatrix: gateMatrix,
    canonical: canonical,
    bits: bits,
    indexOfBits: indexOfBits
  };
})(typeof window !== 'undefined' ? window : globalThis);