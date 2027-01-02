/* qms_bus.js — room bus for the multiplayer apps over the host relay.
 *
 * Two sessions in different browsers (or different accounts) cannot share a
 * BroadcastChannel: that only spans one profile on one origin. The host
 * exposes a small relay instead:
 *
 *   GET  /collab/stream?room=…&sid=…&since=…   SSE, authorized by the cookie
 *   POST /collab/publish {room, sid, event}    one event, server-stamped seq
 *
 * A room keeps a bounded replay log plus the latest document snapshot, so a
 * late joiner converges from the first frame instead of waiting for the next
 * keystroke. The server stamps `by` with the account label, so a peer cannot
 * claim another identity, and enforces per-account publish quotas.
 *
 * Apps keep BroadcastChannel for same-profile tabs and add this bus when the
 * host answers /whoami. On a bare static server the bus reports "offline" and
 * changes nothing.
 */
(function (root) {
  'use strict';

  function genSid() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      }
    } catch (e) { /* fall through */ }
    return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function create(opts) {
    opts = opts || {};
    var room = String(opts.room || 'default').slice(0, 64);
    var sid = opts.sid || genSid();
    var onEvent = opts.onEvent || function () {};
    var onStatus = opts.onStatus || function () {};
    var state = { status: 'connecting', label: '', lastSeq: 0, closed: false, es: null, failures: 0 };
    var api = {
      room: room,
      sid: sid,
      get status() { return state.status; },
      get label() { return state.label; },
      publish: publish,
      close: close,
      info: function () { return { room: room, sid: sid, status: state.status, label: state.label, since: state.lastSeq }; },
    };

    function emit(status, detail) {
      state.status = status;
      try { onStatus(status, detail || '', api); } catch (e) { /* listener error */ }
    }

    function handle(raw) {
      var rec = null;
      try { rec = JSON.parse(raw); } catch (e) { return; }
      if (!rec || !rec.event || typeof rec.event !== 'object') return;
      if (typeof rec.seq === 'number' && rec.seq > state.lastSeq) state.lastSeq = rec.seq;
      var ev = rec.event;
      // A client already knows what it sent; the server hello must always pass
      // through because it carries the room snapshot.
      if (ev.sid && ev.sid === sid && ev.type !== 'hello') return;
      try { onEvent(ev, rec); } catch (e) { /* app handler error must not kill the stream */ }
    }

    function hostFetch() {
      return (root.QMSAUTH && root.QMSAUTH.fetch) ? root.QMSAUTH.fetch : fetch;
    }

    function start() {
      hostFetch()('/whoami', { cache: 'no-store' }).then(function (r) {
        return r.ok ? r.json() : null;
      }).then(function (who) {
        if (!who || who.authenticated !== true) {
          emit('offline', 'no host session; local tabs only');
          return;
        }
        state.label = (who.account && who.account.label) || who.label || '';
        if (typeof EventSource === 'undefined') {
          emit('offline', 'EventSource is unavailable in this browser');
          return;
        }
        openStream();
      }).catch(function () {
        emit('offline', 'host relay not reachable; local tabs only');
      });
    }

    function openStream() {
      var url = '/collab/stream?room=' + encodeURIComponent(room) +
        '&sid=' + encodeURIComponent(sid) + '&since=' + state.lastSeq;
      var es;
      try { es = new EventSource(url); } catch (e) { emit('offline', 'EventSource failed'); return; }
      state.es = es;
      es.onopen = function () {
        state.failures = 0;
        emit('live', state.label);
      };
      es.onmessage = function (ev) { handle(ev.data); };
      es.onerror = function () {
        if (state.closed) return;
        state.failures += 1;
        // EventSource reconnects on its own and replays from Last-Event-ID.
        emit('reconnecting', 'attempt ' + state.failures);
      };
    }

    function publish(event) {
      var body = JSON.stringify({ room: room, sid: sid, event: event || {} });
      return hostFetch()('/collab/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
      }).then(function (r) {
        if (r.ok) return r.json();
        return r.text().then(function (t) {
          var why = (root.QMSAUTH && root.QMSAUTH.describe)
            ? root.QMSAUTH.describe(r, t)
            : ('host relay HTTP ' + r.status);
          throw new Error(why);
        });
      });
    }

    function close() {
      state.closed = true;
      if (state.es) { try { state.es.close(); } catch (e) {} state.es = null; }
      emit('closed', '');
    }

    start();
    return api;
  }

  root.QMSBus = { create: create, genSid: genSid };
})(typeof window !== 'undefined' ? window : globalThis);
