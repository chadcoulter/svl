/* QMinSky Interference — a quantum interference hologram.
 *
 * A 1/2/NxN grating is modelled as a real statevector:
 *   q0  path  (one qubit)
 *   q1  marker (one qubit; only when the path is recorded)
 *   q2..q(2log2N)  grating (2 qubits per slit)
 *
 * The path coherence is the partial trace of the path qubit after the
 * marker is traced out (or projected onto X when the quantum eraser runs).
 * The path coherence and phase drive the hologram's visibility and fringe
 * phase. The hologram is a schematic of the interference; the statevector
 * drives the qubit-level coherence/eraser, not a diffraction integral.
 */
(function (root) {
  if (root.makeInterferenceApp) return;

  var TWO_PI = Math.PI * 2;

  function clamp(x, a, b) {
    return x < a ? a : (x > b ? b : x);
  }

  function projWeight(mRow, mCol, outcome) {
    // After the eraser's H on the marker, a Z measurement is an X measurement
    // of the original marker. + keeps marker 0, - keeps marker 1.
    var keep = outcome > 0 ? 0 : 1;
    return (mRow === keep && mCol === keep) ? 1 : 0;
  }

  function coherence(re, im, n, markerOutcome) {
    var dim = re.length;
    var pr = re;
    var pi = im;
    var pathBit = n - 1;
    var markerBit = n - 2;
    if (markerOutcome !== null) {
      pr = new Float64Array(dim);
      pi = new Float64Array(dim);
      // Project the marker (q1, bit n-2) onto the computational basis after the
      // eraser's H. That is equivalent to measuring the original marker in X,
      // which is what restores the interference fringes. The path (q0) is
      // the most significant bit and the grating qubits are the low bits, so
      // the source index is path<<(n-1) | marker<<(n-2) | grating.
      var maskOther = ~(1 << pathBit) & ~(1 << markerBit);
      for (var idx = 0; idx < dim; idx++) {
        var path = (idx >> pathBit) & 1;
        var other = idx & maskOther;
        for (var m2 = 0; m2 < 2; m2++) {
          var sre = 0;
          var sim = 0;
          for (var m = 0; m < 2; m++) {
            var w = projWeight(m2, m, markerOutcome);
            var src = (other | (m << markerBit)) | (path << pathBit);
            sre += w * re[src];
            sim += w * im[src];
          }
          var dst = (other | (m2 << markerBit)) | (path << pathBit);
          pr[dst] = sre;
          pi[dst] = sim;
        }
      }
      var norm2 = 0;
      for (var k = 0; k < dim; k++) norm2 += pr[k] * pr[k] + pi[k] * pi[k];
      if (norm2 < 1e-18) {
        return { v: 0, phase: 0, x: 0, y: 0, z: 0, rho00: 0, rho11: 0 };
      }
      var inv = 1 / Math.sqrt(norm2);
      for (var q = 0; q < dim; q++) {
        pr[q] *= inv;
        pi[q] *= inv;
      }
    }

    // Partial trace over every qubit except q0 (the path, bit n-1).
    var rho00 = 0;
    var rho11 = 0;
    var re01 = 0;
    var im01 = 0;
    for (var i = 0; i < dim; i++) {
      if ((i >> pathBit) & 1) continue;
      var j = i ^ (1 << pathBit);
      rho00 += pr[i] * pr[i] + pi[i] * pi[i];
      rho11 += pr[j] * pr[j] + pi[j] * pi[j];
      re01 += pr[i] * pr[j] + pi[i] * pi[j];
      im01 += pr[i] * pi[j] - pi[i] * pr[j];
    }
    var denom = Math.sqrt(Math.max(1e-18, rho00 * rho11));
    var total = rho00 + rho11;
    return {
      v: clamp(Math.hypot(re01, im01) / denom, 0, 1),
      phase: Math.atan2(im01, re01),
      x: total > 1e-18 ? (2 * re01) / total : 0,
      y: total > 1e-18 ? (2 * im01) / total : 0,
      z: total > 1e-18 ? (rho00 - rho11) / total : 0,
      rho00: rho00,
      rho11: rho11
    };
  }

  function waveColor(lambda) {
    // Rough visible-spectrum RGB, 380-750 nm, used for the beam highlight.
    var l = clamp(lambda, 380, 750);
    var r = 0;
    var g = 0;
    var b = 0;
    if (l < 440) {
      r = -(l - 440) / (440 - 380);
      b = 1;
    } else if (l < 490) {
      g = (l - 440) / (490 - 440);
      b = 1;
    } else if (l < 510) {
      g = 1;
      b = -(l - 510) / (510 - 490);
    } else if (l < 580) {
      r = (l - 510) / (580 - 510);
      g = 1;
    } else if (l < 645) {
      r = 1;
      g = -(l - 645) / (645 - 580);
    } else {
      r = 1;
    }
    var falloff = 0.55 + 0.45 * Math.sin(Math.PI * (l - 380) / (750 - 380));
    return [r * falloff, g * falloff, b * falloff];
  }

  function sphere(ctx, cx, cy, radius, vec, color, label) {
    ctx.save();
    ctx.strokeStyle = 'rgba(150, 180, 200, 0.28)';
    ctx.fillStyle = 'rgba(4, 12, 18, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy, radius, radius * 0.42, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(150, 180, 200, 0.16)';
    ctx.stroke();
    ctx.strokeStyle = 'rgba(150, 180, 200, 0.18)';
    ctx.beginPath();
    ctx.moveTo(cx - radius, cy);
    ctx.lineTo(cx + radius, cy);
    ctx.moveTo(cx, cy - radius);
    ctx.lineTo(cx, cy + radius);
    ctx.stroke();
    var px = cx + vec.x * radius * 0.86;
    var py = cy - vec.y * radius * 0.86 - vec.z * radius * 0.22;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(px, py, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = 'rgba(200, 220, 235, 0.72)';
    ctx.fillText(label, cx - radius * 0.7, cy + radius * 1.25);
    ctx.restore();
  }

  function makeInterferenceApp() {
    var teardown = null;

    var app = {
      label: 'Interference',
      icon: '◈',
      defaultWidth: 1040,
      defaultHeight: 720,
      baseMem: 2048,

      mount: function (body) {
        var host = document.createElement('div');
        host.className = 'interference-app';
        host.innerHTML =
          '<canvas class="interference-canvas"></canvas>' +
          '<canvas class="interference-overlay"></canvas>' +
          '<div class="holo-hud">' +
          '<span class="holo-live"><i></i>live</span>' +
          '<span class="holo-stat" data-states>n=8 · 256 amp</span>' +
          '<span class="holo-stat" data-coherence>coherence 100%</span>' +
          '<span class="holo-stat" data-fps>-- fps</span>' +
          '</div>' +
          '<div class="holo-readout" data-readout>4×4 slit grid · λ 532 nm · click the plate to collapse</div>' +
          '<div class="holo-hint">click plate → collapse · R rephase · space play · F fullscreen</div>' +
          '<div class="holo-panel">' +
          '<div class="holo-panel-head">' +
          '<div><div class="holo-title">Interference</div>' +
          '<div class="holo-sub">grating × marker · live statevector</div></div>' +
          '<button class="btn icon-btn" data-act="fs" title="Fullscreen">⛶</button>' +
          '</div>' +
          '<section class="holo-section">' +
          '<div class="holo-label">Grating <span class="holo-dim">q2..qN</span></div>' +
          '<div class="holo-seg" data-slits>' +
          '<button type="button" data-n="1">1</button>' +
          '<button type="button" data-n="2">2</button>' +
          '<button type="button" data-n="4" class="on">4</button>' +
          '<button type="button" data-n="8">8</button>' +
          '</div>' +
          '<label class="holo-field"><span>Wavelength <b data-lambda>532 nm</b></span>' +
          '<input type="range" data-lambda-range min="380" max="750" step="1" value="532" /></label>' +
          '<label class="holo-field"><span>Relative phase <b data-phase>0.00 rad</b></span>' +
          '<input type="range" data-phase-range min="0" max="6.2832" step="0.001" value="0" /></label>' +
          '<div class="holo-row">' +
          '<button type="button" class="btn" data-act="recorded" aria-pressed="false">Path recorded</button>' +
          '<button type="button" class="btn" data-act="eraser" aria-pressed="false" disabled>Quantum eraser</button>' +
          '</div>' +
          '<div class="holo-row">' +
          '<button type="button" class="btn" data-act="outcome" disabled>Outcome −1</button>' +
          '<button type="button" class="btn" data-act="rephase">Rephase</button>' +
          '</div>' +
          '<div class="holo-row">' +
          '<button type="button" class="btn" data-act="play">Play</button>' +
          '<button type="button" class="btn" data-act="clear">Clear impacts</button>' +
          '</div>' +
          '</section>' +
          '<section class="holo-section">' +
          '<div class="holo-label">Path coherence</div>' +
          '<canvas class="holo-canvas holo-bloch" data-bloch width="320" height="160"></canvas>' +
          '<canvas class="holo-canvas holo-histo" data-histo width="420" height="120"></canvas>' +
          '<div class="holo-readout-small" data-state>path coherent · fringes visible</div>' +
          '<dl class="holo-kv" data-kv></dl>' +
          '</section>' +
          '<section class="holo-section">' +
          '<div class="holo-label">Circuit <span class="holo-dim" data-gatecount>0 gates</span></div>' +
          '<pre class="holo-circuit" data-circuit></pre>' +
          '<div class="holo-note">statevector simulator, not hardware. ' +
          'Recording entangles path+marker; the eraser projects the marker on X ' +
          '(choose the outcome) and restores the interference fringes with a marker-dependent phase. ' +
          'The hologram is a schematic of the path interference; the histogram is click impacts, not simulated detections. ' +
          'The phase readout is the path-state relative phase (the ρ10 matrix element); the conventional ρ01 phase has the opposite sign. ' +
          'The path q0 x/y/z is the Bloch vector (unit length for a pure path); the coherence/visibility are separate.</div>' +
          '</section>' +
          '</div>' +
          '<div class="holo-fail" data-fail hidden></div>';

        body.appendChild(host);

        var el = {
          host: host,
          canvas: host.querySelector('.interference-canvas'),
          overlay: host.querySelector('.interference-overlay'),
          fail: host.querySelector('[data-fail]'),
          states: host.querySelector('[data-states]'),
          coherence: host.querySelector('[data-coherence]'),
          fps: host.querySelector('[data-fps]'),
          readout: host.querySelector('[data-readout]'),
          state: host.querySelector('[data-state]'),
          kv: host.querySelector('[data-kv]'),
          bloch: host.querySelector('[data-bloch]'),
          histo: host.querySelector('[data-histo]'),
          circuit: host.querySelector('[data-circuit]'),
          gatecount: host.querySelector('[data-gatecount]'),
          lambdaVal: host.querySelector('[data-lambda]'),
          phaseVal: host.querySelector('[data-phase]'),
          lambdaRange: host.querySelector('[data-lambda-range]'),
          phaseRange: host.querySelector('[data-phase-range]'),
          recorded: host.querySelector('[data-act="recorded"]'),
          eraser: host.querySelector('[data-act="eraser"]'),
          outcome: host.querySelector('[data-act="outcome"]'),
          play: host.querySelector('[data-act="play"]'),
          rephase: host.querySelector('[data-act="rephase"]'),
          clear: host.querySelector('[data-act="clear"]'),
          fs: host.querySelector('[data-act="fs"]'),
          seg: host.querySelector('[data-slits]')
        };

        var self = {
          alive: true,
          host: host,
          el: el,
          canvas: el.canvas,
          overlay: el.overlay,
          overlayCtx: el.overlay.getContext('2d'),
          gl: null,
          prog: null,
          vao: null,
          u: {},
          slits: 4,
          lambda: 532,
          phase: 0,
          playing: false,
          playAcc: 0,
          recorded: false,
          eraser: false,
          outcome: 1,
          collapseT: 0,
          collapseTarget: 0,
          impactCount: 0,
          impacts: [],
          rings: [],
          histo: new Float32Array(64),
          lastClick: { x: 0.5, y: 0.5 },
          clickN: { x: 0.5, y: 0.5 },
          clickUv: { x: 0, y: 0 },
          pointer: { x: 0, y: 0 },
          quality: 1,
          fps: 0,
          frames: 0,
          fpsAcc: 0,
          hudAcc: 0,
          lastNow: 0,
          spec: null,
          state: null,
          coherence: { v: 1, phase: 0, x: 0, y: 0, z: 1 },
          raf: 0,
          hudTimer: 0,
          observer: null,
          resizeHandler: null,
          keyHandler: null
        };

        // ---- rendering -------------------------------------------------

        function compile(type, src) {
          var sh = self.gl.createShader(type);
          self.gl.shaderSource(sh, src);
          self.gl.compileShader(sh);
          if (!self.gl.getShaderParameter(sh, self.gl.COMPILE_STATUS)) {
            var log = self.gl.getShaderInfoLog(sh);
            self.gl.deleteShader(sh);
            throw new Error('shader compile: ' + log);
          }
          return sh;
        }

        function bootGL() {
          var gl = self.canvas.getContext('webgl2', {
            antialias: false,
            alpha: false,
            depth: false,
            stencil: false,
            powerPreference: 'high-performance'
          });
          if (!gl) throw new Error('WebGL2 is not available in this browser.');
          self.gl = gl;

          var vsSrc = '#version 300 es\nin vec2 aPos;\nvoid main() { gl_Position = vec4(aPos, 0.0, 1.0); }';
          var fsSrc = [
            '#version 300 es',
            'precision highp float;',
            'out vec4 outColor;',
            'const float TWO_PI = 6.28318530718;',
            'uniform vec2 uRes;',
            'uniform float uTime;',
            'uniform float uPhase;',
            'uniform float uVis;',
            'uniform int uSlits;',
            'uniform vec3 uWave;',
            'uniform float uLambda;',
            'uniform float uCollapse;',
            'uniform vec2 uClick;',
            'uniform vec2 uPointer;',
            '',
            'float hash(vec2 p) {',
            '  p = fract(p * vec2(123.34, 456.21));',
            '  p += dot(p, p + 45.32);',
            '  return fract(p.x * p.y);',
            '}',
            '',
            'void main() {',
            '  vec2 frag = gl_FragCoord.xy;',
            '  vec2 res = uRes;',
            '  float aspect = res.x / res.y;',
            '  vec2 uv = (frag / res - 0.5) * vec2(aspect, 1.0) * 2.0;',
            '  uv += uPointer * 0.012;',
            '  float t = uTime;',
            '',
            '  float beamY = 0.12 * sin(uv.x * 2.2 + t * 0.7);',
            '  float beam = exp(-pow((uv.y - beamY) / 0.085, 2.0));',
            '  beam *= smoothstep(-1.8, -1.0, uv.x) * (1.0 - smoothstep(-0.55, -0.38, uv.x));',
            '  float source = exp(-dot((uv - vec2(-1.65, beamY)) * vec2(1.0, 1.4), vec2(1.0, 1.4)) * 6.0);',
            '',
            '  float bx = -0.42;',
            '  float band = smoothstep(bx - 0.075, bx - 0.045, uv.x) * (1.0 - smoothstep(bx + 0.045, bx + 0.075, uv.x));',
            '  float N = float(uSlits);',
            '  float holes = 0.0;',
            '  if (uSlits > 1) {',
            '    for (int i = 0; i < 8; i++) {',
            '      if (float(i) >= N) break;',
            '      for (int j = 0; j < 8; j++) {',
            '        if (float(j) >= N) break;',
            '        float fx = float(i) / max(N - 1.0, 1.0) - 0.5;',
            '        float fy = float(j) / max(N - 1.0, 1.0) - 0.5;',
            '        float hx = bx + fx * 0.10;',
            '        float hy = fy * 1.55;',
            '        float d = dot(uv - vec2(hx, hy), uv - vec2(hx, hy));',
            '        holes += exp(-d * 900.0);',
            '      }',
            '    }',
            '  } else {',
            '    float d = dot(uv - vec2(bx, 0.0), uv - vec2(bx, 0.0));',
            '    holes = exp(-d * 900.0);',
            '  }',
            '  holes *= smoothstep(-0.62, -0.46, uv.x) * (1.0 - smoothstep(-0.34, -0.20, uv.x));',
            '',
            '  vec3 barrierCol = mix(vec3(0.015, 0.035, 0.05), vec3(0.05, 0.12, 0.16), 0.4 + 0.6 * abs(uv.x - bx) * 8.0);',
            '  vec3 base = vec3(0.004, 0.010, 0.018);',
            '  base += uWave * beam * 0.55;',
            '  base += uWave * source * 1.4;',
            '  base = mix(base, barrierCol, band);',
            '  base += uWave * holes * 2.2;',
            '',
            '  float cx = (N - 1.0) * 0.5;',
            '  float cy = (N - 1.0) * 0.5;',
            '  float scale = 550.0 / max(uLambda, 1.0);',
            '  float kx = TWO_PI * N * 1.15 * scale / 3.2;',
            '  float ky = TWO_PI * N * 0.85 * scale / 2.6;',
            '  float re = 0.0;',
            '  float im = 0.0;',
            '  for (int i = 0; i < 8; i++) {',
            '    if (float(i) >= N) break;',
            '    for (int j = 0; j < 8; j++) {',
            '      if (float(j) >= N) break;',
            '      float th = kx * (float(i) - cx) * uv.x + ky * (float(j) - cy) * uv.y;',
            '      if (float(i) >= N * 0.5) th += uPhase;',
            '      re += cos(th);',
            '      im += sin(th);',
            '    }',
            '  }',
            '  float cross = re * re + im * im;',
            '  float incoh = N * N;',
            '  float env = exp(-pow((uv.x - 0.15) / 1.15, 2.0) - pow(uv.y / 1.25, 2.0));',
            '  float I = uVis * (cross / incoh) + (1.0 - uVis) * (0.35 + 0.65 * env);',
            '  float mask = smoothstep(-0.42, -0.12, uv.x);',
            '  I *= mask * (0.55 + 0.45 * env);',
            '',
            '  float d2 = dot(uv - uClick, uv - uClick);',
            '  float spot = exp(-d2 * 260.0) * 3.0 + exp(-d2 * 60.0) * 0.8;',
            '  I = mix(I, spot, uCollapse);',
            '',
            '  float scan = 0.985 + 0.015 * sin(frag.y * 1.7);',
            '  float grain = (hash(frag + fract(t) * 100.0) - 0.5) * 0.025;',
            '  I *= scan;',
            '',
            '  vec3 screenCol = mix(vec3(0.006, 0.014, 0.028), vec3(0.04, 0.42, 0.62), pow(clamp(I, 0.0, 1.5), 0.55));',
            '  screenCol = mix(screenCol, uWave * 1.35, smoothstep(0.35, 1.1, I) * 0.85);',
            '  screenCol = mix(screenCol, vec3(1.0, 0.86, 0.62), smoothstep(0.9, 1.8, I) * 0.75);',
            '  screenCol += uWave * pow(I, 4.0) * 1.4;',
            '  screenCol += vec3(0.05, 0.12, 0.18) * grain;',
            '  float vig = 1.0 - 0.45 * dot(uv * vec2(0.75, 1.0), uv * vec2(0.75, 1.0));',
            '  screenCol *= clamp(vig, 0.0, 1.4);',
            '  vec3 col = mix(base, screenCol, smoothstep(-0.45, -0.12, uv.x));',
            '  col += vec3(1.0, 0.9, 0.7) * spot * uCollapse;',
            '  outColor = vec4(col, 1.0);',
            '}'
          ].join('\n');

          var vs = compile(self.gl.VERTEX_SHADER, vsSrc);
          var fs = compile(self.gl.FRAGMENT_SHADER, fsSrc);
          var prog = self.gl.createProgram();
          self.gl.attachShader(prog, vs);
          self.gl.attachShader(prog, fs);
          self.gl.bindAttribLocation(prog, 0, 'aPos');
          self.gl.linkProgram(prog);
          if (!self.gl.getProgramParameter(prog, self.gl.LINK_STATUS)) {
            throw new Error('program link: ' + self.gl.getProgramInfoLog(prog));
          }
          self.gl.deleteShader(vs);
          self.gl.deleteShader(fs);
          self.prog = prog;

          var vao = self.gl.createVertexArray();
          self.gl.bindVertexArray(vao);
          var buf = self.gl.createBuffer();
          self.gl.bindBuffer(self.gl.ARRAY_BUFFER, buf);
          self.gl.bufferData(self.gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), self.gl.STATIC_DRAW);
          self.gl.enableVertexAttribArray(0);
          self.gl.vertexAttribPointer(0, 2, self.gl.FLOAT, false, 0, 0);
          self.gl.bindVertexArray(null);
          self.vao = vao;

          var names = {
            uRes: 'uRes', uTime: 'uTime', uPhase: 'uPhase', uVis: 'uVis',
            uSlits: 'uSlits', uWave: 'uWave', uLambda: 'uLambda',
            uCollapse: 'uCollapse', uClick: 'uClick', uPointer: 'uPointer'
          };
          self.u = {};
          for (var n in names) {
            self.u[names[n]] = self.gl.getUniformLocation(prog, names[n]);
          }
        }

        // ---- simulation -------------------------------------------------

        function recompute() {
          var C = root.QMSCircuit;
          if (!C || !C.simulate) throw new Error('circuit_core.js is not loaded.');
          var gq = self.slits === 1 ? 0 : Math.log2(self.slits) * 2;
          var n = gq + 2;
          var gates = [];
          for (var q = 2; q < n; q++) gates.push({ type: 'h', q: q });
          gates.push({ type: 'h', q: 0 });
          gates.push({ type: 'rz', q: 0, angle: self.phase });
          if (self.recorded) gates.push({ type: 'cx', q: 0, q2: 1 });
          if (self.eraser) gates.push({ type: 'h', q: 1 });
          var spec = {
            n: n,
            gates: gates,
            meta: { slits: self.slits, phase: self.phase, recorded: self.recorded, eraser: self.eraser }
          };
          var st = C.simulate(spec);
          var coh = coherence(st.re, st.im, n, self.eraser ? self.outcome : null);
          self.spec = spec;
          self.state = st;
          self.coherence = coh;
          self.n = n;
          self.dim = st.re.length;

          var gqLabel = gq === 0 ? 'none · single slit' : '×' + gq;
          var rows = [];
          rows.push('q0 path    H  Rz(' + self.phase.toFixed(2) + ')  ' + (self.recorded ? 'CNOT→' : '────') + (self.eraser ? '  H  M_X' : '  ───'));
          rows.push('q1 marker  ' + (self.recorded ? '←CNOT' : '────') + (self.eraser ? '  H  M_X' : '  ───'));
          rows.push(gq === 0 ? 'grating    H none · single slit' : 'q2..q' + (n - 1) + '    H ' + gqLabel);
          self.el.circuit.textContent = rows.join('\n');
          self.el.gatecount.textContent = spec.gates.length + ' gate' + (spec.gates.length === 1 ? '' : 's');

          self.el.circuit.textContent = rows.join('\n');
          self.el.gatecount.textContent = spec.gates.length + ' gate' + (spec.gates.length === 1 ? '' : 's');

          updateHud();
          renderPanel();
        }

        // ---- hud / panel -------------------------------------------------

        function updateHud() {
          var coh = self.coherence || { v: 0, phase: 0, x: 0, y: 0, z: 1 };
          var disp = (1 - self.collapseT) * coh.v;
          var collapsed = self.collapseT > 0.5;
          var pathVec = collapsed ? { x: 0, y: 0, z: 0 } : coh;
          var markerVec;
          if (self.eraser) markerVec = { x: self.outcome, y: 0, z: 0 };
          else if (self.recorded) markerVec = { x: 0, y: 0, z: 0 };
          else markerVec = { x: 0, y: 0, z: 1 };
          self.el.states.textContent = 'n=' + self.n + ' · ' + self.dim + ' amp';
          self.el.coherence.textContent = 'coherence ' + Math.round(disp * 100) + '%';
          self.el.fps.textContent = Math.round(self.fps) + ' fps';
          self.el.readout.innerHTML = '<b>' + self.slits + '×' + self.slits + ' slit grid</b> · λ ' +
            self.lambda + ' nm · ' + (collapsed ? 'collapsed · click Rephase' : 'click the plate to collapse');
          self.el.state.textContent = collapsed
            ? 'collapsed · path mixed · click Rephase'
            : (self.eraser
              ? 'marker measured X=' + (self.outcome > 0 ? '+1' : '−1') + ' · path coherence ' + Math.round(coh.v * 100) + '%'
              : (self.recorded ? 'marker entangled · fringes hidden' : 'path coherent · fringes visible'));
          self.el.kv.innerHTML =
            '<div><dt>path q0</dt><dd>x ' + pathVec.x.toFixed(2) + ' · y ' + pathVec.y.toFixed(2) + ' · z ' + pathVec.z.toFixed(2) + '</dd></div>' +
            '<div><dt>marker q1</dt><dd>' + (self.eraser ? 'measured X=' + (self.outcome > 0 ? '+1' : '−1') : (self.recorded ? 'entangled' : '|0>')) + '</dd></div>' +
            '<div><dt>coherence</dt><dd>' + Math.round(disp * 100) + '%</dd></div>' +
            '<div><dt>visibility</dt><dd>' + Math.round(disp * 100) + '%</dd></div>' +
            '<div><dt>phase</dt><dd>' + coh.phase.toFixed(2) + ' rad</dd></div>';
          self.el.lambdaVal.textContent = self.lambda + ' nm';
          self.el.phaseVal.textContent = self.phase.toFixed(2) + ' rad';
          if (self.el.play) self.el.play.textContent = self.playing ? 'Pause' : 'Play';
          self.el.recorded.setAttribute('aria-pressed', self.recorded ? 'true' : 'false');
          self.el.eraser.setAttribute('aria-pressed', self.eraser ? 'true' : 'false');
          self.el.eraser.disabled = !self.recorded;
          self.el.outcome.disabled = !self.eraser;
          self.el.outcome.textContent = 'Outcome ' + (self.outcome > 0 ? '+1' : '−1');
          var buttons = self.el.seg.querySelectorAll('[data-n]');
          for (var i = 0; i < buttons.length; i++) {
            buttons[i].classList.toggle('on', Number(buttons[i].getAttribute('data-n')) === self.slits);
          }
        }

        function drawHisto() {
          var c = self.el.histo;
          var ctx = c.getContext('2d');
          var w = c.width;
          var h = c.height;
          ctx.clearRect(0, 0, w, h);
          ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
          ctx.fillRect(0, 0, w, h);
          var max = 1;
          for (var i = 0; i < self.histo.length; i++) if (self.histo[i] > max) max = self.histo[i];
          var bw = w / self.histo.length;
          for (var b = 0; b < self.histo.length; b++) {
            var v = self.histo[b] / max;
            var bh = Math.max(1, v * (h - 18));
            var x = b * bw;
            var grad = ctx.createLinearGradient(0, h - bh, 0, h);
            grad.addColorStop(0, 'rgba(120, 240, 255, 0.9)');
            grad.addColorStop(1, 'rgba(40, 120, 220, 0.12)');
            ctx.fillStyle = grad;
            ctx.fillRect(x + 1, h - bh - 10, Math.max(1, bw - 2), bh);
          }
          ctx.strokeStyle = 'rgba(120, 220, 255, 0.45)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(0, h - 12);
          ctx.lineTo(w, h - 12);
          ctx.stroke();
          if (self.lastClick) {
            var lx = self.lastClick.x * w;
            ctx.strokeStyle = 'rgba(255, 184, 107, 0.7)';
            ctx.beginPath();
            ctx.moveTo(lx, 8);
            ctx.lineTo(lx, h - 12);
            ctx.stroke();
          }
          ctx.fillStyle = 'rgba(160, 190, 205, 0.65)';
          ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
          ctx.fillText('clicks · ' + self.impactCount + ' impacts', 8, 12);
        }

        function drawBloch() {
          var c = self.el.bloch;
          var ctx = c.getContext('2d');
          var w = c.width;
          var h = c.height;
          ctx.clearRect(0, 0, w, h);
          var path = self.collapseT > 0.5 ? { x: 0, y: 0, z: 0 } : self.coherence;
          var marker;
          if (self.eraser) marker = { x: self.outcome, y: 0, z: 0 };
          else if (self.recorded) marker = { x: 0, y: 0, z: 0 };
          else marker = { x: 0, y: 0, z: 1 };
          sphere(ctx, w * 0.34, h * 0.5, Math.min(w, h) * 0.32, path, '#38e6ff',
            'path q0');
          sphere(ctx, w * 0.74, h * 0.5, Math.min(w, h) * 0.32, marker, '#ffb86b',
            self.eraser ? ('marker X=' + (self.outcome > 0 ? '+1' : '−1')) :
              (self.recorded ? 'marker entangled' : 'marker |0>'));
        }

        function renderPanel() {
          drawBloch();
          drawHisto();
        }

        // ---- events ------------------------------------------------------

        function setSlits(n) {
          if (self.slits === n) return;
          self.slits = n;
          recompute();
        }

        function setRecorded(on) {
          self.recorded = on;
          if (on) self.eraser = false;
          recompute();
        }

        function setEraser(on) {
          if (!self.recorded) return;
          self.eraser = on;
          recompute();
        }

        function setOutcome(v) {
          self.outcome = v;
          recompute();
        }

        function rephase() {
          self.collapseTarget = 0;
          self.collapseT = 0;
          updateHud();
          renderPanel();
        }

        function clear() {
          self.impacts.length = 0;
          self.rings.length = 0;
          self.histo.fill(0);
          self.impactCount = 0;
          self.lastClick = { x: 0.5, y: 0.5 };
          updateHud();
          renderPanel();
        }

        function togglePlay() {
          self.playing = !self.playing;
          updateHud();
        }

        function collapse(ev) {
          var rect = self.canvas.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) return;
          var nx = clamp((ev.clientX - rect.left) / rect.width, 0, 1);
          var ny = clamp((ev.clientY - rect.top) / rect.height, 0, 1);
          var aspect = rect.width / rect.height;
          self.clickN = { x: nx, y: ny };
          self.clickUv = { x: (nx - 0.5) * 2 * aspect, y: 1 - 2 * ny };
          self.collapseT = 1;
          self.collapseTarget = 1;
          self.lastClick = { x: nx, y: ny };
          var bin = Math.floor(nx * self.histo.length) % self.histo.length;
          self.histo[bin] += 1;
          self.impactCount += 1;
          var now = performance.now() / 1000;
          self.impacts.push({
            x: ev.clientX - rect.left,
            y: ev.clientY - rect.top,
            t: now,
            life: 7,
            vx: (nx - 0.5) * 2,
            vy: (1 - ny - 0.5) * 2
          });
          self.rings.push({ x: ev.clientX - rect.left, y: ev.clientY - rect.top, t0: now, life: 1.1 });
          updateHud();
          renderPanel();
        }

        function resize() {
          if (!self.alive) return;
          var w = self.host.clientWidth;
          var h = self.host.clientHeight;
          if (w < 2 || h < 2) return;
          var dpr = Math.min(1.5, window.devicePixelRatio || 1) * self.quality;
          var cw = Math.max(2, Math.floor(w * dpr));
          var ch = Math.max(2, Math.floor(h * dpr));
          if (self.canvas.width !== cw || self.canvas.height !== ch) {
            self.canvas.width = cw;
            self.canvas.height = ch;
          }
          if (self.overlay.width !== w || self.overlay.height !== h) {
            self.overlay.width = Math.max(2, Math.floor(w));
            self.overlay.height = Math.max(2, Math.floor(h));
          }
          if (self.gl) self.gl.viewport(0, 0, self.canvas.width, self.canvas.height);
        }

        function frame(now) {
          if (!self.alive) return;
          self.raf = requestAnimationFrame(frame);
          if (document.hidden) return;
          var dt = Math.min(0.1, (now - (self.lastNow || now)) / 1000);
          self.lastNow = now;
          self.frames += 1;
          self.fpsAcc += dt;
          if (self.fpsAcc > 0.5) {
            self.fps = self.frames / self.fpsAcc;
            self.frames = 0;
            self.fpsAcc = 0;
            if (self.fps < 38 && self.quality > 0.65) self.quality = Math.max(0.65, self.quality - 0.08);
            else if (self.fps > 55 && self.quality < 1) self.quality = Math.min(1, self.quality + 0.04);
            resize();
            updateHud();
            renderPanel();
          }
          if (self.playing) {
            self.playAcc += dt;
            if (self.playAcc > 0.1) {
              self.playAcc = 0;
              self.phase = (self.phase + 0.45) % TWO_PI;
              self.el.phaseRange.value = String(self.phase);
              recompute();
            }
          }
          var prev = self.collapseT;
          self.collapseT += (self.collapseTarget - self.collapseT) * Math.min(1, dt * 7);
          if (Math.abs(self.collapseT - self.collapseTarget) < 0.001) self.collapseT = self.collapseTarget;
          if (Math.abs(self.collapseT - prev) > 1e-5) {
            self.hudAcc += dt;
            if (self.hudAcc > 0.2) {
              self.hudAcc = 0;
              updateHud();
              renderPanel();
            }
          }
          if (!self.gl) return;
          var gl = self.gl;
          gl.useProgram(self.prog);
          gl.bindVertexArray(self.vao);
          var wave = waveColor(self.lambda);
          gl.uniform2f(self.u.uRes, self.canvas.width, self.canvas.height);
          gl.uniform1f(self.u.uTime, now / 1000);
          gl.uniform1f(self.u.uPhase, self.collapseT > 0.99 ? self.phase : (self.coherence.v > 0.02 ? self.coherence.phase : self.phase));
          gl.uniform1f(self.u.uVis, (1 - self.collapseT) * self.coherence.v);
          gl.uniform1i(self.u.uSlits, self.slits);
          gl.uniform3f(self.u.uWave, wave[0], wave[1], wave[2]);
          gl.uniform1f(self.u.uLambda, self.lambda);
          gl.uniform1f(self.u.uCollapse, self.collapseT);
          gl.uniform2f(self.u.uClick, self.clickUv.x, self.clickUv.y);
          gl.uniform2f(self.u.uPointer, self.pointer.x, self.pointer.y);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          drawOverlay(now / 1000);
        }

        function drawOverlay(t) {
          var c = self.overlay;
          var ctx = self.overlayCtx;
          var w = c.width;
          var h = c.height;
          if (!ctx) return;
          ctx.clearRect(0, 0, w, h);
          for (var i = self.rings.length - 1; i >= 0; i--) {
            var r = self.rings[i];
            var k = (t - r.t0) / r.life;
            if (k >= 1) {
              self.rings.splice(i, 1);
              continue;
            }
            ctx.strokeStyle = 'rgba(120, 240, 255, ' + ((1 - k) * 0.8).toFixed(3) + ')';
            ctx.lineWidth = 2 * (1 - k) + 0.5;
            ctx.beginPath();
            ctx.arc(r.x, r.y, 10 + k * 130, 0, Math.PI * 2);
            ctx.stroke();
          }
          for (var j = self.impacts.length - 1; j >= 0; j--) {
            var s = self.impacts[j];
            var kk = (t - s.t) / s.life;
            if (kk >= 1) {
              self.impacts.splice(j, 1);
              continue;
            }
            var a = Math.pow(1 - kk, 1.5);
            ctx.strokeStyle = 'rgba(140, 240, 255, ' + (a * 0.5).toFixed(3) + ')';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(s.x, s.y);
            ctx.lineTo(s.x - s.vx * kk * 40, s.y - s.vy * kk * 40);
            ctx.stroke();
            var g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, 18);
            g.addColorStop(0, 'rgba(255, 255, 255, ' + a.toFixed(3) + ')');
            g.addColorStop(0.25, 'rgba(140, 240, 255, ' + (a * 0.8).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(80, 160, 255, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(s.x, s.y, 18, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        function dispose() {
          if (!self.alive) return;
          self.alive = false;
          if (self.raf) cancelAnimationFrame(self.raf);
          if (self.hudTimer) clearInterval(self.hudTimer);
          if (self.observer) self.observer.disconnect();
          if (self.resizeHandler) window.removeEventListener('resize', self.resizeHandler);
          if (self.keyHandler) window.removeEventListener('keydown', self.keyHandler);
          if (self.gl) {
            try {
              var lose = self.gl.getExtension('WEBGL_lose_context');
              if (lose) lose.loseContext();
            } catch (e) { /* ignore */ }
          }
          self.el.host.remove();
        }

        // ---- boot -------------------------------------------------------

        function boot() {
          try {
            if (!root.QMSCircuit || !root.QMSCircuit.simulate) {
              throw new Error('circuit_core.js is not loaded.');
            }
            bootGL();
            resize();
            recompute();
            self.resizeHandler = resize;
            window.addEventListener('resize', resize);
            self.keyHandler = function (ev) {
              if (ev.target && /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) return;
              if (ev.key === 'r' || ev.key === 'R') rephase();
              else if (ev.key === ' ') { ev.preventDefault(); togglePlay(); }
              else if (ev.key === 'c' || ev.key === 'C') clear();
              else if (ev.key === 'f' || ev.key === 'F') fullscreen();
            };
            window.addEventListener('keydown', self.keyHandler);
            if (typeof ResizeObserver !== 'undefined') {
              self.observer = new ResizeObserver(resize);
              self.observer.observe(self.host);
            }
            self.hudTimer = setInterval(function () {
              if (!self.alive) return;
              updateHud();
              renderPanel();
            }, 500);
            self.raf = requestAnimationFrame(frame);
          } catch (err) {
            showFail(err && err.message ? err.message : String(err));
          }
        }

        teardown = dispose;
        boot();

        function showFail(msg) {
          self.alive = false;
          if (self.raf) cancelAnimationFrame(self.raf);
          if (self.hudTimer) clearInterval(self.hudTimer);
          if (self.observer) self.observer.disconnect();
          if (self.resizeHandler) window.removeEventListener('resize', self.resizeHandler);
          if (self.keyHandler) window.removeEventListener('keydown', self.keyHandler);
          host.classList.add('is-fail');
          el.fail.hidden = false;
          el.fail.textContent = 'Interference unavailable: ' + msg;
        }

        function fullscreen() {
          try {
            if (document.fullscreenElement) document.exitFullscreen();
            else if (self.host.requestFullscreen) self.host.requestFullscreen();
          } catch (e) { /* ignore */ }
        }

        // ---- events ------------------------------------------------------

        el.canvas.addEventListener('pointerdown', function (ev) {
          if (ev.button !== 0 && ev.pointerType === 'mouse') return;
          var rect = self.canvas.getBoundingClientRect();
          var nx = clamp((ev.clientX - rect.left) / rect.width, 0, 1);
          var ny = clamp((ev.clientY - rect.top) / rect.height, 0, 1);
          var moved = 0;
          var startX = ev.clientX;
          var startY = ev.clientY;
          function move(e2) {
            moved = Math.max(moved, Math.abs(e2.clientX - startX), Math.abs(e2.clientY - startY));
          }
          function up(e2) {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            if (moved < 6) collapse(e2);
          }
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          window.addEventListener('pointercancel', up);
        });

        el.host.addEventListener('pointermove', function (ev) {
          var rect = self.host.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) return;
          self.pointer.x = clamp(((ev.clientX - rect.left) / rect.width - 0.5) * 2, -1, 1);
          self.pointer.y = clamp(((ev.clientY - rect.top) / rect.height - 0.5) * 2, -1, 1);
        });

        function onPanelClick(ev) {
          var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-act], button[data-n]') : null;
          if (!btn) return;
          if (btn.hasAttribute('data-n')) {
            setSlits(Number(btn.getAttribute('data-n')));
            return;
          }
          var act = btn.getAttribute('data-act');
          if (act === 'recorded') setRecorded(!self.recorded);
          else if (act === 'eraser') setEraser(!self.eraser);
          else if (act === 'outcome') setOutcome(-self.outcome);
          else if (act === 'rephase') rephase();
          else if (act === 'clear') clear();
          else if (act === 'play') togglePlay();
          else if (act === 'fs') fullscreen();
        }

        el.host.addEventListener('click', onPanelClick);

        el.lambdaRange.addEventListener('input', function () {
          self.lambda = Number(el.lambdaRange.value);
          updateHud();
        });

        el.phaseRange.addEventListener('input', function () {
          self.playing = false;
          self.phase = Number(el.phaseRange.value);
          updateHud();
          recompute();
        });

        boot();
      },

      destroy: function () {
        if (teardown) teardown();
      }
    };

    return app;
  }

  root.makeInterferenceApp = makeInterferenceApp;
})(window);