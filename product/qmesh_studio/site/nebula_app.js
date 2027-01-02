/* QMinSky Nebula — a GPU particle field over the live qsim state.
 *
 * 48k points sit on a torus shell.  The vertex shader reads the scheduler's
 * own 2^bp basis amplitudes (fed by QMSField.pushAmps on every qsim tick) and
 * pushes each point outward by the amplitude of the basis state it is bound
 * to, so the ring is literally shaped by what the register machine measured.
 * A receipt fires a collapse wave through it.
 *
 * WebGL2 points with additive blending: no textures, no dependencies.
 * Drag to orbit, wheel to zoom, click to collapse, ⛶ for fullscreen.
 */
(function (root) {
  if (root.makeNebulaApp) return;

  var COUNT = 32000;

  var VERT = `#version 300 es
precision highp float;
uniform mat4 uView;
uniform mat4 uProj;
uniform float uTime;
uniform float uEnergy;
uniform float uCollapse;
uniform float uPointScale;
uniform sampler2D uAmp;
uniform float uAmpN;
uniform float uGlow;
in vec3 aPos;
in float aSeed;
in float aBasis;
in float aLayer;
out vec3 vColor;
out float vAlpha;

float ampAt(float x) {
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

void main() {
  float p = ampAt(aBasis / 256.0);

  // slow orbit of the whole ring; the polar ring counter-rotates
  float spin = uTime * (aLayer < 0.5 ? 0.12 : -0.16);
  float c = cos(spin), s = sin(spin);
  vec3 d = vec3(c * aPos.x - s * aPos.z, aPos.y, s * aPos.x + c * aPos.z);

  // the live state pushes points outward; tiny biological shimmer on top
  float rad = 1.0 + 0.55 * (p - 0.30) + 0.045 * sin(uTime * 0.9 + aSeed * 41.0);
  vec3 pos = d * rad;
  pos.y += 0.10 * sin(uTime * 0.55 + aSeed * 13.0);
  pos.xz *= 1.0 + 0.04 * sin(uTime * 0.4 + aSeed * 7.0);

  // collapse wave on a receipt
  if (uCollapse >= 0.0) {
    float r = length(pos);
    float w = sin(6.0 * r - uCollapse * 11.0) * exp(-uCollapse * 2.0);
    pos += normalize(pos + 1e-4) * w * 0.18;
  }

  vec4 mv = uView * vec4(pos, 1.0);
  gl_Position = uProj * mv;
  gl_PointSize = clamp(uPointScale * (0.70 + 2.6 * p) / max(0.15, -mv.z), 1.0, 18.0) * (1.0 + 2.0 * uGlow);

  float heat = clamp(p * 1.35 - 0.28, 0.0, 1.0);
  vec3 teal   = vec3(0.20, 0.92, 1.00);
  vec3 amber  = vec3(1.00, 0.62, 0.24);
  vec3 violet = vec3(0.55, 0.34, 1.00);
  vec3 col = mix(teal, amber, heat);
  col = mix(col, violet, 0.35 * smoothstep(0.35, 1.0, aSeed));
  col *= 0.45 + 0.55 * uEnergy;

  vColor = pow(col, vec3(0.9)) * 1.15;
  vAlpha = (0.06 + 0.42 * p) * (1.0 - 0.72 * uGlow);
  // aerial perspective: the far side is dimmer, smaller and cooler, so the
  // two rings read as a volume instead of a flat ring of dots
  float dz = smoothstep(-5.0, -1.2, mv.z);
  vAlpha *= 0.10 + 0.90 * dz;
  vColor *= mix(vec3(0.35, 0.48, 0.75), vec3(1.0), dz);

}
`;

  var FRAG = `#version 300 es
precision highp float;
in vec3 vColor;
in float vAlpha;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  // tight core + faint halo: sparks, not fog
  float core = exp(-r2 * 46.0);
  float halo = exp(-r2 * 7.0) * 0.22;
  float a = (core + halo) * vAlpha;
  if (a < 0.004) discard;
  outColor = vec4(vColor * a, a);
}
`;

  function perspective(fovy, aspect, near, far) {
    var f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0
    ]);
  }

  function lookAt(eye, target, up) {
    var zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    var zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
    var xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    var xl = Math.hypot(xx, xy, xz) || 1; xx /= xl; xy /= xl; xz /= xl;
    var yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1
    ]);
  }

  function makeNebulaApp() {
    var app = {
      label: 'Nebula', icon: '◍', defaultWidth: 880, defaultHeight: 580, baseMem: 3072,

      mount(body) {
        // static markup only; no user data is interpolated here
        body.innerHTML =
          '<div class="nebula-host">' +
            '<canvas class="nebula-canvas"></canvas>' +
            '<div class="nebula-hud">' +
              '<span class="nebula-live"><i></i>live statevector</span>' +
              '<span class="nebula-stat" data-states>— basis states</span>' +
              '<span class="nebula-stat" data-fps>— fps</span>' +
            '</div>' +
            '<div class="nebula-readout" data-readout>waiting for a qsim batch…</div>' +
            '<div class="nebula-hint">drag to orbit · wheel to zoom · click to collapse</div>' +
            '<button class="nebula-fs" type="button" title="fullscreen">⛶</button>' +
          '</div>';
        this.host = body.querySelector('.nebula-host');
        this.canvas = body.querySelector('.nebula-canvas');
        this.statesEl = body.querySelector('[data-states]');
        this.fpsEl = body.querySelector('[data-fps]');
        this.readEl = body.querySelector('[data-readout]');
        this.yaw = 0.10; this.pitch = 0.30; this.dist = 3.2;
        this.fps = 0; this.frames = 0; this.fpsT = 0;
        this.collapseAt = -1;
        this.ampN = 0; this.peak = 0;
        this.alive = true;
        this.drawCount = COUNT;
        this.scale = 0.7;
        this._boot();
      },

      _boot() {
        var gl = this.canvas.getContext('webgl2', { antialias: false, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
        if (!gl) {
          this.host.innerHTML = '<div class="nebula-fail">Nebula needs WebGL2. This browser or GPU is not exposing it.</div>';
          return;
        }
        this.gl = gl;
        try {
          this._compile();
          this._geometry();
          this._input();
          this._resize();
          var self = this;
          this._onFrame = function (t) { self._frame(t); };
          this._raf = requestAnimationFrame(this._onFrame);
          this._sub = root.QMSField && QMSField.subscribe ? QMSField.subscribe(function (amps, bp) { self._onAmps(amps, bp); }) : null;
          this._hud = setInterval(function () { self._hudTick(); }, 400);
        } catch (e) {
          console.warn('[nebula]', e);
          this.host.innerHTML = '<div class="nebula-fail">Nebula failed to start: ' + String(e && e.message || e) + '</div>';
        }
      },

      _compile() {
        var gl = this.gl;
        function sh(type, src) {
          var s = gl.createShader(type);
          gl.shaderSource(s, src);
          gl.compileShader(s);
          if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
          return s;
        }
        var p = gl.createProgram();
        gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
        gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
        gl.useProgram(p);
        this.prog = p;
        this.u = {};
        ['uView', 'uProj', 'uTime', 'uEnergy', 'uCollapse', 'uPointScale', 'uAmp', 'uAmpN', 'uGlow'].forEach(function (n) {
          this.u[n] = gl.getUniformLocation(p, n);
        }, this);

        this.tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 256, 1, 0, gl.RED, gl.FLOAT, new Float32Array(256));

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.disable(gl.DEPTH_TEST);
      },

      _geometry() {
        var gl = this.gl;
        var pos = new Float32Array(COUNT * 3);
        var seed = new Float32Array(COUNT);
        var basis = new Float32Array(COUNT);
        var layer = null;
        var R = 1.0, r = 0.24;
        layer = new Float32Array(COUNT);
        var ringMod = 100, ringShare = 32; // interleaved so drawCount cuts sample both layers
        var tiltX = 1.12, tiltZ = 0.38;
        var cx = Math.cos(tiltX), sx = Math.sin(tiltX);
        var cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
        for (var i = 0; i < COUNT; i++) {
          if ((i % ringMod) >= ringShare) {
            // spherical shell: the state cloud
            var th = Math.random() * Math.PI * 2;
            var ph = Math.acos(2 * Math.random() - 1);
            var rad = 1.0 + (Math.random() - 0.5) * 0.16;
            pos[i * 3] = rad * Math.sin(ph) * Math.cos(th);
            pos[i * 3 + 1] = rad * Math.cos(ph) * 0.92;
            pos[i * 3 + 2] = rad * Math.sin(ph) * Math.sin(th);
          } else {
            // thin tilted equator ring: the orbit that makes the 3D read
            var a = Math.random() * Math.PI * 2;
            var rr2 = 1.52 + (Math.random() - 0.5) * 0.05;
            var x = Math.cos(a) * rr2, y0 = (Math.random() - 0.5) * 0.04, z = Math.sin(a) * rr2;
            var y1 = y0 * cx - z * sx, z1 = y0 * sx + z * cx;
            pos[i * 3] = x * cz - y1 * sz;
            pos[i * 3 + 1] = x * sz + y1 * cz;
            pos[i * 3 + 2] = z1;
            layer[i] = 1;
          }
          seed[i] = Math.random();
          basis[i] = i % 256;
        }
        var vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        this._attr(gl, 0, pos, 'aPos', 3);
        this._attr(gl, 1, seed, 'aSeed', 1);
        this._attr(gl, 2, basis, 'aBasis', 1);
        this._attr(gl, 3, layer, 'aLayer', 1);
        this.vao = vao;
      },

      _attr(gl, loc, data, name, size) {
        var b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        var l = gl.getAttribLocation(this.prog, name);
        gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0);
      },

      _input() {
        var self = this, drag = null, moved = 0;
        this.canvas.addEventListener('pointerdown', function (e) {
          drag = { x: e.clientX, y: e.clientY, yaw: self.yaw, pitch: self.pitch };
          moved = 0;
          self.canvas.setPointerCapture(e.pointerId);
        });
        this.canvas.addEventListener('pointermove', function (e) {
          if (!drag) return;
          var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          moved += Math.abs(dx) + Math.abs(dy);
          self.yaw = drag.yaw + dx * 0.008;
          self.pitch = Math.max(-1.2, Math.min(1.2, drag.pitch + dy * 0.006));
        });
        this.canvas.addEventListener('pointerup', function (e) {
          if (drag && moved < 6) self.collapseAt = performance.now();
          drag = null;
        });
        this.canvas.addEventListener('wheel', function (e) {
          e.preventDefault();
          self.dist = Math.max(1.6, Math.min(8, self.dist + e.deltaY * 0.0016));
        }, { passive: false });
        var fs = this.host.querySelector('.nebula-fs');
        if (fs) fs.addEventListener('click', function () {
          if (document.fullscreenElement) document.exitFullscreen();
          else if (self.host.requestFullscreen) self.host.requestFullscreen();
        });
      },

      _resize() {
        var c = this.canvas;
        var dpr = Math.min(1.0, window.devicePixelRatio || 1) * this.scale;
        var w = Math.max(2, Math.floor(c.clientWidth * dpr));
        var h = Math.max(2, Math.floor(c.clientHeight * dpr));
        if (c.width !== w || c.height !== h) {
          c.width = w; c.height = h;
          this.gl.viewport(0, 0, w, h);
        }
      },

      _onAmps(amps, bp) {
        if (!this.alive || !this.gl) return;
        var n = Math.min(256, amps.length);
        var data = new Float32Array(256);
        var peak = 0;
        for (var i = 0; i < n; i++) {
          var v = Math.abs(amps[i]);
          data[i] = v;
          if (v > peak) peak = v;
        }
        this.ampN = n;
        this.peak = peak;
        this.energy = Math.min(1, 0.18 + peak * 0.85);
        var gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, this.tex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RED, gl.FLOAT, data);
      },

      _frame(now) {
        if (!this.alive || !this.gl) return;
        this._raf = requestAnimationFrame(this._onFrame);
        if (document.hidden) return;
        this.frames++;
        if (now - this.fpsT > 1000) {
          this.fps = this.frames * 1000 / (now - this.fpsT);
          this.frames = 0; this.fpsT = now;
          // degrade the field rather than the frame rate on weak GL
          // adapt resolution first (cheap win), then point count
          if (this.fps < 30 && this.scale > 0.50) this.scale = Math.max(0.50, this.scale - 0.05);
          else if (this.fps > 55 && this.scale < 1.0) this.scale = Math.min(1.0, this.scale + 0.05);
          else if (this.fps < 24 && this.drawCount > 16000) this.drawCount = Math.floor(this.drawCount * 0.85);
          else if (this.fps > 56 && this.drawCount < COUNT) this.drawCount = Math.min(COUNT, Math.floor(this.drawCount * 1.10) + 1);
        }
        this._resize();
        var gl = this.gl;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(this.prog);
        gl.bindVertexArray(this.vao);

        var t = now / 1000;
        var aspect = this.canvas.width / this.canvas.height;
        var eye = [
          this.dist * Math.cos(this.pitch) * Math.sin(this.yaw),
          this.dist * Math.sin(this.pitch),
          this.dist * Math.cos(this.pitch) * Math.cos(this.yaw)
        ];
        this.yaw += 0.0009;
        gl.uniformMatrix4fv(this.u.uView, false, lookAt(eye, [0, 0, 0], [0, 1, 0]));
        gl.uniformMatrix4fv(this.u.uProj, false, perspective(0.9, aspect, 0.1, 40));
        gl.uniform1f(this.u.uTime, t);
        gl.uniform1f(this.u.uEnergy, this.energy == null ? 0.25 : this.energy);
        gl.uniform1f(this.u.uPointScale, this.canvas.height * 0.020);
        gl.uniform1f(this.u.uAmpN, Math.max(2, this.ampN));
        gl.uniform1f(this.u.uCollapse, this.collapseAt < 0 ? -1 : (now - this.collapseAt) / 1000);
        gl.uniform1i(this.u.uAmp, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.tex);
        // bloom pass when there is headroom; software GL falls back to one pass
        if (this.fps >= 40) {
          gl.uniform1f(this.u.uGlow, 1.0);
          gl.drawArrays(gl.POINTS, 0, this.drawCount);
        }
        gl.uniform1f(this.u.uGlow, 0.0);
        gl.drawArrays(gl.POINTS, 0, this.drawCount);
      },

      _hudTick() {
        if (!this.alive) return;
        if (this.statesEl) this.statesEl.textContent = (this.ampN || 0) + ' basis states';
        if (this.fpsEl) this.fpsEl.textContent = Math.round(this.fps) + ' fps';
        if (this.readEl) {
          var rec = (typeof OS !== 'undefined' && OS.lastRec) || null;
          this.readEl.textContent = rec
            ? 'peak p ' + (this.peak ? this.peak.toFixed(3) : '—') + ' · scheduler picked ' + (rec.selected || '—') + ' (pid ' + (rec.selectedPid == null ? '—' : rec.selectedPid) + ')'
            : 'waiting for a qsim batch…';
        }
      },

      destroy() {
        this.alive = false;
        if (this._raf) cancelAnimationFrame(this._raf);
        if (this._hud) clearInterval(this._hud);
        if (this._sub) { try { this._sub(); } catch (e) {} }
        if (this.gl) { try { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch (e) {} }
      }
    };
    return app;
  }

  root.makeNebulaApp = makeNebulaApp;
})(window);
