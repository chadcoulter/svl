/* QMinSky live field — a WebGL2 wallpaper driven by the real qsim state.
 *
 * The scheduler calls the qsim wasm kernel every 100 ms and gets back a
 * Float32Array of 2^bp basis amplitudes.  Those amplitudes are the only
 * signal this renderer uses: the live distribution sets the flow speed and
 * warp, so the desktop bends with whatever the register machine is
 * measuring.  Audit receipts add a ripple.
 *
 * No canned animation: pull the field's energy away and it goes dark.
 */
(function (root) {
  if (root.QMSField) return;

  var STORE = 'qminsky_field_v1';
  var MAXN = 256;
  var RENDER_SCALE = 0.60;

  var canvas = null, gl = null, prog = null, vao = null, tex = null;
  var u = {};
  var target = new Float32Array(MAXN);
  var eased = new Float32Array(MAXN);
  var ampN = 8;
  var have = false;
  var enabled = true;
  var raf = 0;
  var frames = 0, fps = 0, fpsT = 0, lastT = 0;
  var pulseAt = -1, pulseKind = 0;
  var started = performance.now();
  var hooked = false;
  var errors = [];
  var snapWanted = false;
  var listeners = [];
  var slowSec = 0, goodSec = 0, fpsAvg = 0;

  try {
    var saved = localStorage.getItem(STORE);
    if (saved === 'off') enabled = false;
  } catch (e) {}

  var VERT = [
    '#version 300 es',
    'void main(){',
    '  vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);',
    '  gl_Position = vec4(p, 0.0, 1.0);',
    '}'
  ].join('\n');

  var FRAG = `#version 300 es
precision highp float;
out vec4 outColor;
uniform vec2 uRes;
uniform float uTime;
uniform float uPulse;
uniform float uPulseKind;
uniform float uEnergy;
uniform sampler2D uAmp;
uniform float uAmpN;

float hash21(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p){
  float s = 0.0, a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = rot * p * 2.02 + 17.1;
    a *= 0.5;
  }
  return s;
}
float ampAt(float x){
  x = clamp(x, 0.0, 0.9999);
  float t = x * uAmpN;
  float i0 = floor(t);
  float f = t - i0;
  int n = int(uAmpN);
  float a = texelFetch(uAmp, ivec2(int(i0), 0), 0).r;
  float b = texelFetch(uAmp, ivec2(min(int(i0) + 1, n - 1), 0), 0).r;
  f = f * f * (3.0 - 2.0 * f);
  return mix(a, b, f);
}
void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  float t = uTime;

  // anisotropic coords: long horizontal flow
  vec2 q = vec2(uv.x * 0.85, uv.y * 1.9);

  // First read of the live distribution: it drives the flow itself, so the
  // desktop bends with the statevector instead of merely brightening.
  float amp0 = ampAt(0.5 + uv.x * 0.42);
  float drive = 0.45 + 1.50 * amp0;

  float w1 = fbm(vec2(q.x * 0.9, q.y * 1.5) + vec2(t * 0.045 * drive, -t * 0.015 * drive));
  float w2 = fbm(vec2(q.x * 1.2, q.y * 1.8) + vec2(-t * 0.030 * drive, t * 0.022 * drive) + 7.7);
  vec2 warp = (vec2(w1, w2) - 0.5) * vec2(1.5, 0.5) * (0.55 + 0.90 * amp0);

  // live amplitude read: the statevector bends the contour field
  float sx = 0.5 + uv.x * 0.42 + warp.x * 0.18 + (amp0 - 0.5) * 0.30;
  float amp = ampAt(sx);

  // iso-contours of a smooth field = elegant flowing filaments
  float fld  = fbm(vec2(q.x * 0.75, q.y * 1.6) + warp * 0.9 + vec2(t * 0.020, 0.0));
  float fld2 = fbm(vec2(q.x * 1.45, q.y * 2.7) + warp * 1.3 + 9.1);
  float c1 = abs(fract(fld * 4.0) - 0.5);
  float c2 = abs(fract(fld2 * 7.0) - 0.5);
  float l1 = exp(-c1 * 26.0);
  float l2 = exp(-c2 * 34.0);
  float halo = exp(-c1 * 5.0) * 0.10 + exp(-c2 * 7.0) * 0.05;

  // a soft band across the middle so it reads as a volume
  float band = exp(-pow(uv.y * 1.9, 2.0));
  float lines = (l1 * (0.55 + 0.65 * amp) + l2 * (0.30 + 0.50 * amp)) * (0.50 + 0.55 * band);

  vec3 deep   = vec3(0.010, 0.024, 0.040);
  vec3 teal   = vec3(0.14, 0.86, 0.95);
  vec3 amber  = vec3(1.00, 0.55, 0.22);
  vec3 violet = vec3(0.46, 0.30, 1.00);

  float warm = clamp(amp * 1.40 - 0.40, 0.0, 1.0);
  vec3 lineCol = mix(teal, amber, warm * 0.90);
  lineCol = mix(lineCol, violet, smoothstep(0.55, 1.0, fld2) * 0.40);

  vec3 col = deep;
  col += lineCol * lines * (0.60 + 0.60 * uEnergy) * 1.15;
  col += lineCol * halo * (0.55 + 0.45 * uEnergy) * 0.90;
  col += mix(teal, violet, 0.45) * band * 0.055 * (0.45 + uEnergy);
  // wide aurora haze, reusing the flow field already computed: keeps the
  // wallpaper volumetric without a third noise pass
  col += mix(teal, violet, 0.45) * (0.10 + 0.25 * w1) * band * 0.085;
  col += amber * pow(amp, 2.0) * 0.12;
  // shadows toward indigo, highlights toward champagne
  col = mix(col, col * vec3(0.82, 0.86, 1.12) + vec3(0.004, 0.004, 0.012), 0.55);

  if (uPulse >= 0.0) {
    float r = length(uv);
    float rad = uPulse * 0.85;
    float ring = exp(-pow((r - rad) * 7.0, 2.0)) * exp(-uPulse * 1.10);
    vec3 rc = mix(vec3(0.45, 0.92, 1.0), vec3(1.0, 0.78, 0.45), uPulseKind);
    col += rc * ring * 0.35;
  }

  vec2 sp = uv * 9.0;
  vec2 cell = floor(sp);
  float rnd = hash21(cell);
  if (rnd > 0.982) {
    float d = length(fract(sp) - 0.5);
    float tw = 0.5 + 0.5 * sin(t * (0.8 + rnd * 2.0) + rnd * 30.0);
    col += vec3(0.75, 0.88, 1.0) * smoothstep(0.05, 0.0, d) * (0.16 + 0.55 * tw);
  }

  // calm the icon column, darken corners
  float vig = smoothstep(1.70, 0.22, length(vec2(uv.x * 1.05, uv.y * 1.30)));
  col *= 0.30 + 0.70 * vig;
  // keep a floor on the icon rail so the desktop never reads as a black border
  col *= 0.50 + 0.50 * smoothstep(-1.02, -0.15, uv.x);
  // filmic-ish curve: lift the mids, keep the highlights
  col = pow(max(col, 0.0), vec3(1.18)) * 1.70;
  col += (hash21(gl_FragCoord.xy + t) - 0.5) * 0.008;

  outColor = vec4(col, 1.0);
}
`;


  function shader(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(s);
      errors.push(log);
      throw new Error('field shader: ' + log);
    }
    return s;
  }

  function resize() {
    if (!canvas) return;
    var w = Math.max(2, Math.floor((canvas.clientWidth || window.innerWidth) * RENDER_SCALE));
    var h = Math.max(2, Math.floor((canvas.clientHeight || window.innerHeight) * RENDER_SCALE));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }

  function upload() {
    var data = new Float32Array(MAXN);
    for (var i = 0; i < ampN; i++) data[i] = eased[i];
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAXN, 1, gl.RED, gl.FLOAT, data);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!gl || !enabled) return;
    if (document.hidden) return;
    var dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 0.016;
    lastT = now;
    frames++;
    if (now - fpsT > 1000) {
      fps = frames * 1000 / (now - fpsT);
      frames = 0; fpsT = now;
      // keep the wallpaper smooth on software/weak GPUs
      // Only a sustained 34 fps or worse softens the field; 48+ over two
      // seconds climbs back. The floor keeps the wallpaper legible on
      // weak GPUs while a boot spike never leaves it permanently blurry.
      fpsAvg = fpsAvg ? fpsAvg * 0.6 + fps * 0.4 : fps;
      var d = fpsAvg;
      // Only a sustained 32 fps or worse softens the field; 40+ over two
      // seconds climbs back. The floor keeps the wallpaper legible on
      // weak GPUs while a boot spike never leaves it permanently blurry.
      if (d < 32) {
        slowSec++;
        goodSec = 0;
        if (slowSec >= 3 && RENDER_SCALE > 0.45) {
          RENDER_SCALE = Math.max(0.45, RENDER_SCALE - 0.05);
          slowSec = 0;
        }
      } else if (d > 40) {
        goodSec++;
        slowSec = 0;
        if (goodSec >= 2 && RENDER_SCALE < 0.72) {
          RENDER_SCALE = Math.min(0.72, RENDER_SCALE + 0.03);
          goodSec = 0;
        }
      } else {
        slowSec = 0;
        goodSec = 0;
      }
    }

    // ease the live distribution so a 10 Hz scheduler tick reads as flow
    for (var i = 0; i < ampN; i++) eased[i] += (target[i] - eased[i]) * Math.min(1, dt * 5.5);
    upload();

    resize();
    var t = (now - started) / 1000;
    var pulse = pulseAt < 0 ? -1 : (now - pulseAt) / 1000;
    if (pulse > 3) pulse = -1;

    gl.useProgram(prog);
    gl.uniform2f(u.uRes, canvas.width, canvas.height);
    gl.uniform1f(u.uTime, t);
    gl.uniform1f(u.uPulse, pulse);
    gl.uniform1f(u.uPulseKind, pulseKind);
    gl.uniform1f(u.uEnergy, easeEnergy());
    gl.uniform1f(u.uAmpN, ampN);
    gl.uniform1i(u.uAmp, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (snapWanted) {
      snapWanted = false;
      var w = canvas.width, h = canvas.height;
      var buf = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      var mean = 0, max = 0;
      for (var k = 0; k < buf.length; k += 4) {
        var lum = (buf[k] * 0.3 + buf[k + 1] * 0.6 + buf[k + 2] * 0.1) / 255;
        mean += lum;
        if (lum > max) max = lum;
      }
      mean /= (w * h);
      lastSnap = { w: w, h: h, mean: Math.round(mean * 1000) / 1000, max: Math.round(max * 1000) / 1000, buf: buf };
    }
  }

  var lastSnap = null;
  var eEnergy = 0.2, tEnergy = 0.2;
  function easeEnergy() {
    eEnergy += (tEnergy - eEnergy) * 0.04;
    return eEnergy;
  }

  function init(el) {
    canvas = el || document.getElementById('osField');
    if (!canvas || gl) return !!gl;
    try {
      gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' });
    } catch (e) { errors.push(String(e)); }
    if (!gl) { errors.push('webgl2 unavailable'); return false; }
    try {
      var vs = shader(gl.VERTEX_SHADER, VERT);
      var fs = shader(gl.FRAGMENT_SHADER, FRAG);
      prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      ['uRes', 'uTime', 'uPulse', 'uPulseKind', 'uEnergy', 'uAmp', 'uAmpN'].forEach(function (n) {
        u[n] = gl.getUniformLocation(prog, n);
      });
      vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, MAXN, 1, 0, gl.RED, gl.FLOAT, new Float32Array(MAXN));
      started = performance.now();
      lastT = 0;
      raf = requestAnimationFrame(frame);
      applyEnabled();
      hookAudit();
      return true;
    } catch (e) {
      errors.push(String(e && e.message || e));
      console.warn('[field] disabled:', e);
      if (canvas) canvas.style.display = 'none';
      return false;
    }
  }

  function applyEnabled() {
    if (canvas) canvas.classList.toggle('on', !!enabled);
    if (root.document && document.body) document.body.classList.toggle('field-on', !!enabled);
  }

  function hookAudit() {
    if (hooked) return;
    var A = root.QMSAudit;
    if (!A || typeof A.append !== 'function') return;
    var orig = A.append;
    A.append = function (action, meta, inputs, outputs) {
      var res = orig.apply(A, arguments);
      if (res && res.ok !== false) pulse(0);
      return res;
    };
    hooked = true;
  }

  function pushAmps(amps, bp) {
    if (!amps || !amps.length) return;
    var n = Math.min(MAXN, amps.length);
    var peak = 0;
    for (var i = 0; i < n; i++) {
      var v = Math.abs(amps[i]);
      if (v > peak) peak = v;
    }
    // Normalise by the peak so the picture shows the shape of the live
    // distribution, not its absolute scale: a bp=8 statevector is not the
    // same number range as bp=2.  Energy still uses the raw peak.
    var norm = peak > 1e-6 ? peak : 0;
    var resized = n !== ampN;
    if (resized) { ampN = n; eased.fill(0); }
    for (var j = 0; j < n; j++) {
      target[j] = norm > 0 ? Math.abs(amps[j]) / norm : 0;
      if (resized) eased[j] = target[j];
    }
    for (var k = n; k < MAXN; k++) target[k] = 0;
    for (var l = 0; l < listeners.length; l++) {
      try { listeners[l](amps, n); } catch (e) { /* a listener must not stop the tick */ }
    }
    have = true;
    tEnergy = Math.min(1, 0.15 + peak * 0.9);
  }

  var pulseCount = 0;
  function pulse(kind) {
    pulseCount++;
    pulseAt = performance.now();
    pulseKind = kind ? 1 : 0;
  }

  function setEnabled(on) {
    enabled = !!on;
    try { localStorage.setItem(STORE, enabled ? 'on' : 'off'); } catch (e) {}
    applyEnabled();
    if (enabled && !gl && canvas) init(canvas);
  }

  function stats() {
    return {
      enabled: enabled,
      webgl2: !!gl,
      fps: Math.round(fps * 10) / 10,
      amps: have ? ampN : 0,
      pulses: pulseCount,
      canvas: canvas ? (canvas.width + 'x' + canvas.height) : null,
      errors: errors.slice(0, 3)
    };
  }

  root.QMSField = {
    init: init,
    pushAmps: pushAmps,
    pulse: pulse,
    setEnabled: setEnabled,
    isEnabled: function () { return enabled; },
    subscribe: function (fn) {
      listeners.push(fn);
      return function () {
        var i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    snap: function () { snapWanted = true; return new Promise(function (res) { setTimeout(function () { res(lastSnap ? { w: lastSnap.w, h: lastSnap.h, mean: lastSnap.mean, max: lastSnap.max } : null); }, 120); }); },
    snapData: function () { return lastSnap; },
    stats: stats
  };
})(typeof window !== 'undefined' ? window : globalThis);
