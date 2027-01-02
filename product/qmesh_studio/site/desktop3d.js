/* QMinSky 3D desktop — spatial window mode.
 *
 * The window layer becomes a tilted plane in CSS 3D: a global camera
 * (yaw/pitch) orbits the whole desktop, each window floats at its own depth,
 * the focused window pops forward, and the pointer adds a little parallax.
 * Off by default; `3d on` (or the topbar 3D button) switches.
 *
 * This is presentation, not physics: it does not change window geometry or
 * hit-testing (browsers hit-test transformed elements correctly), it only
 * changes how the layer is projected.
 */
(function (root) {
  if (root.QMS3D) return;

  var STORE = 'qminsky_d3d_v1';
  var enabled = false;
  var yaw = 0, pitch = 0, tYaw = 0, tPitch = 0;
  var camYaw = 0, camPitch = 0; // committed orbit, parallax rides on top
  var drag = null, raf = 0, last = 0;
  var layer = null, desk = null, btn = null;
  var activeEl = null;
  var params = { maxYaw: 34, maxPitch: 20, baseYaw: -13, basePitch: 7.5, near: 130, far: -260, step: 46 };

  try { enabled = localStorage.getItem(STORE) === 'on'; } catch (e) {}

  function windows() {
    if (!layer) return [];
    return Array.prototype.slice.call(layer.querySelectorAll('.window'));
  }

  function isActive(el) {
    return el.classList.contains('d3d-active') || el.classList.contains('active') ||
      el === activeEl || (el.dataset && el.dataset.d3dActive === '1');
  }

  function apply() {
    if (!enabled || !layer) return;
    var vw = desk.clientWidth || window.innerWidth;
    var vh = desk.clientHeight || window.innerHeight;
    layer.style.transform = 'perspective(1700px) rotateX(' + pitch.toFixed(2) + 'deg) rotateY(' + yaw.toFixed(2) + 'deg)';

    var list = windows();
    var focus = null;
    for (var i = 0; i < list.length; i++) if (isActive(list[i])) focus = list[i];
    if (!focus && list.length) focus = list[list.length - 1];

    for (var k = 0; k < list.length; k++) {
      var el = list[k];
      var x = el.offsetLeft + el.offsetWidth / 2;
      var y = el.offsetTop + el.offsetHeight / 2;
      var nx = (x / vw) * 2 - 1;
      var ny = (y / vh) * 2 - 1;
      var z = el === focus ? params.near : Math.max(params.far, -((k + 1) * params.step));
      el.classList.toggle('d3d-dim', el !== focus);
      // side windows angle toward the camera centre, so the plane reads as a room
      var ry = -nx * 6.5;
      var rx = ny * 4.0;
      var lift = el === focus ? 1.0 : 0.965;
      el.style.transform =
        'translateZ(' + z.toFixed(1) + 'px) rotateY(' + ry.toFixed(2) + 'deg) rotateX(' + rx.toFixed(2) + 'deg) scale(' + lift + ')';
      el.style.transformOrigin = 'center center';
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!enabled) return;
    var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;
    yaw += (tYaw - yaw) * Math.min(1, dt * 6);
    pitch += (tPitch - pitch) * Math.min(1, dt * 6);
    apply();
  }

  function onMove(e) {
    if (!enabled) return;
    var vw = desk.clientWidth || 1;
    var vh = desk.clientHeight || 1;
    if (drag) {
      tYaw = clamp(drag.yaw + (e.clientX - drag.x) * 0.12, -params.maxYaw, params.maxYaw);
      tPitch = clamp(drag.pitch - (e.clientY - drag.y) * 0.10, -params.maxPitch, params.maxPitch);
      return;
    }
    // light parallax so the desktop breathes without moving the pointer
    var px = (e.clientX / vw - 0.5) * 2;
    var py = (e.clientY / vh - 0.5) * 2;
    if (!drag) {
      tYaw = clamp(camYaw + px * 6, -params.maxYaw, params.maxYaw);
      tPitch = clamp(camPitch - py * 4.5, -params.maxPitch, params.maxPitch);
    }
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function onDown(e) {
    if (!enabled) return;
    var win = e.target.closest ? e.target.closest('.window') : null;
    if (win) {
      activeEl = win;
      windows().forEach(function (el) {
        el.classList.toggle('d3d-active', el === win);
      });
      return;
    }
    // drag the empty desktop to orbit
    drag = { x: e.clientX, y: e.clientY, yaw: tYaw, pitch: tPitch };
    desk.style.cursor = 'grabbing';
  }

  function onUp() {
    if (drag) { camYaw = tYaw; camPitch = tPitch; }
    drag = null;
    if (desk) desk.style.cursor = '';
  }

  function resetCamera() {
    camYaw = params.baseYaw;
    camPitch = params.basePitch;
    tYaw = camYaw;
    tPitch = camPitch;
    drag = null;
  }

  function setEnabled(on) {
    enabled = !!on;
    try { localStorage.setItem(STORE, enabled ? 'on' : 'off'); } catch (e) {}
    if (!desk) { desk = document.getElementById('desktop'); layer = document.querySelector('.windows-layer'); }
    if (!desk) return;
    desk.classList.toggle('d3d', enabled);
    if (layer) {
      if (!enabled) {
        layer.style.transform = '';
        windows().forEach(function (el) {
          el.style.transform = '';
          el.style.transformOrigin = '';
        });
      } else {
        resetCamera();
        yaw = 0; pitch = 0; // ease into the presentation view
      }
    }
    if (btn) btn.classList.toggle('on', enabled);
    if (enabled && !raf) raf = requestAnimationFrame(frame);
  }

  function toggle() { setEnabled(!enabled); return enabled; }

  function init() {
    desk = document.getElementById('desktop');
    layer = document.querySelector('.windows-layer');
    if (!desk || !layer) return false;

    // discoverability: a small 3D button in the topbar
    var right = desk.querySelector('.tb-right');
    if (right && !document.getElementById('d3dBtn')) {
      btn = document.createElement('button');
      btn.id = 'd3dBtn';
      btn.type = 'button';
      btn.className = 'tb-btn d3d-btn';
      btn.title = 'Spatial desktop (3d toggle)';
      btn.textContent = '3D';
      btn.addEventListener('click', function () { toggle(); });
      right.insertBefore(btn, right.firstChild);
    } else {
      btn = document.getElementById('d3dBtn');
    }

    desk.addEventListener('pointermove', onMove);
    desk.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    desk.addEventListener('dblclick', function (e) {
      if (enabled && !(e.target.closest && e.target.closest('.window'))) resetCamera();
    });
    window.addEventListener('keydown', function (e) {
      if (!enabled) return;
      if (e.key === 'Escape') resetCamera();
    });

    // new windows opened while 3D is on must get a transform too
    var mo = new MutationObserver(function () { if (enabled) apply(); });
    mo.observe(layer, { childList: true, subtree: false });

    setEnabled(enabled);
    return true;
  }

  root.QMS3D = {
    init: init,
    setEnabled: setEnabled,
    toggle: toggle,
    isEnabled: function () { return enabled; },
    reset: resetCamera,
    status: function () {
      return { enabled: enabled, yaw: Math.round(yaw * 10) / 10, pitch: Math.round(pitch * 10) / 10, windows: windows().length };
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
