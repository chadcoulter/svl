/* qms_auth.js — client half of the host token policy.
 *
 * The host serves the desktop with an HttpOnly `qms_token` cookie, so every
 * same-origin request (fetch, <img>, EventSource, WebSocket handshake) is
 * authorized without JavaScript seeing the token.  This module covers the
 * remaining cases:
 *
 *   - token in the page URL (?token=…): capture it once, keep it for the
 *     session, then strip it from the address bar so it does not sit in
 *     history, screenshots or a shared link;
 *   - hosts that authorize by header instead of cookie: every fetch made
 *     through QMSAuth.fetch carries X-QMS-Token;
 *   - honest errors: a 401/403/429 becomes a sentence that names the cause
 *     (no token, disabled account, quota scope with used/limit and a retry
 *     time) instead of "HTTP 429".
 *
 * Loaded before the app scripts; falls back to plain fetch if an app cannot
 * see it (e.g. Node tests of svl_browser.js).
 */
(function (root) {
  'use strict';

  var STORE = 'qms.token';
  var mem = null;

  function cleanUrl() {
    if (typeof location === 'undefined' || !location.href) return null;
    try {
      var u = new URL(location.href);
      var t = u.searchParams.get('token') || u.searchParams.get('tok');
      if (!t) return null;
      u.searchParams.delete('token');
      u.searchParams.delete('tok');
      var qs = u.searchParams.toString();
      if (typeof history !== 'undefined' && history.replaceState) {
        history.replaceState(history.state, '', u.pathname + (qs ? '?' + qs : '') + u.hash);
      }
      return t;
    } catch (e) {
      return null;
    }
  }

  function token() {
    if (mem) return mem;
    var t = null;
    try { t = sessionStorage.getItem(STORE); } catch (e) { /* private mode */ }
    if (!t) t = cleanUrl();
    if (t) {
      try { sessionStorage.setItem(STORE, t); } catch (e) { /* quota/private mode */ }
    }
    mem = t || null;
    return mem;
  }

  function headers(extra) {
    var h = {};
    var k;
    if (extra) {
      for (k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) h[k] = extra[k];
    }
    var t = token();
    if (t) h['X-QMS-Token'] = t;
    return h;
  }

  function fetchQ(input, init) {
    var opts = {};
    var k;
    if (init) for (k in init) if (Object.prototype.hasOwnProperty.call(init, k)) opts[k] = init[k];
    if (!opts.credentials) opts.credentials = 'same-origin';
    opts.headers = headers(opts.headers);
    return fetch(input, opts);
  }

  function retryAfter(resp) {
    try {
      var v = resp && resp.headers && resp.headers.get('Retry-After');
      return v ? String(v) : '';
    } catch (e) { return ''; }
  }

  function details(body) {
    if (!body) return null;
    try { return JSON.parse(body); } catch (e) { return null; }
  }

  /* Turn an unsuccessful host response into a sentence a user can act on. */
  function explain(resp, body) {
    var status = (resp && resp.status) || 0;
    const data = details(body);
    const retry = retryAfter(resp);
    const wait = retry ? ' — retry in ' + retry + 's' : '';
    if (status === 401) {
      return 'not signed in to the host; reopen the desktop with ?token=…';
    }
    if (status === 403) {
      var why = data && (data.error || data.detail);
      if (data && data.authenticated === false) why = why || 'token missing or not valid';
      return 'host service refused: ' + (why || 'token missing, wrong or disabled');
    }
    if (status === 429) {
      if (data && data.error === 'quota') {
        var scope = data.scope || 'quota';
        var used = data.used != null ? data.used : '?';
        var limit = data.limit != null ? data.limit : '?';
        return 'account quota reached: ' + scope + ' ' + used + '/' + limit + wait;
      }
      return 'host rate limit' + wait;
    }
    var tailText = '';
    if (typeof body === 'string' && body.trim()) {
      var msg = (data && (data.error || data.detail)) || body.trim();
      tailText = ': ' + String(msg).slice(0, 160);
    }
    return 'host proxy HTTP ' + status + tailText + wait;
  }

  var api = {
    token: token,
    headers: headers,
    fetch: fetchQ,
    describe: explain,
    reset: function () { mem = null; try { sessionStorage.removeItem('qms.token'); } catch (e) {} },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QMSAUTH = api;
})(typeof window !== 'undefined' ? window : globalThis);
