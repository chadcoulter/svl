/*
 * tinybrowser/client.js — browser adapter for the qminsky_os shell.
 *
 * Loads the built @tinybrowser/wasm dist, creates one WASM browser/context/tab,
 * and exposes window.TinyBrowserApp.navigate(url) -> { url, html, screenshot }
 * for the legacy SVL transcript path.  window.TinyBrowserApp.open() returns a
 * persistent interactive session (navigate/click/type/press/scroll/back/
 * forward/reload/setViewport) backed by the adapter's Playwright page, so the
 * qminsky_os Browser app can drive the rendered page like a browser: clicks on
 * links, typing into form controls, wheel scrolling, history and reload.
 */
(function () {
  'use strict';

  // Classic script (no import.meta): capture the dist base from the script src.
  const CLIENT_BASE = new URL(
    './dist/wasm/',
    document.currentScript ? document.currentScript.src : document.baseURI
  );
  // The package calls fetch as a bare function; bind it to the window so Chrome
  // does not throw "Illegal invocation".
  const boundFetch = (input, init) => window.fetch(input, init);

  let readyPromise = null;
  let browser = null;
  let context = null;
  let tab = null;
  let playwright = null;
  let pctx = null;
  let page = null;
  let session = null;
  let initError = null;
  const sessions = new Map();
  let sessionSeq = 0;

  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  async function init() {
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      try {
        const [{ createTinyBrowser }, { instantiate }, helpers, pw] = await Promise.all([
          import('./dist/index.js'),
          import('./dist/wasm/tinybrowser.js'),
          import('./dist/browser.js'),
          import('./dist/playwright.js'),
        ]);
        browser = await createTinyBrowser({
          instantiate,
          module: helpers.createBrowserModuleLoader({
            baseUrl: CLIENT_BASE,
            fetch: boundFetch,
          }),
          wasi: helpers.createBrowserWasi(),
          transport: helpers.createProxyTransport({ endpoint: '/api/hop', fetch: boundFetch }),
        });
        // Legacy raw tab, kept for TinyBrowserApp.navigate().
        context = browser.createContext();
        tab = context.openTab('about:blank');
        tab.setViewport(1200, 900);
        // Interactive Playwright page: full input/action surface on the same
        // engine (mouse/keyboard/wheel, history, viewport, screenshots).
        playwright = pw.createPlaywright(browser);
        pctx = await playwright.newContext({ viewport: { width: 1200, height: 900 } });
        page = await pctx.newPage();
        return true;
      } catch (err) {
        initError = err;
        console.error('[tinybrowser] init failed', err);
        return false;
      }
    })();
    return readyPromise;
  }

  async function screenshotOf(p) {
    const png = await p.screenshot();
    return 'data:image/png;base64,' + bytesToBase64(png);
  }

  async function stateOf(p) {
    const [html, title, url] = await Promise.all([p.content(), p.title(), p.url()]);
    return {
      url,
      html,
      screenshot: await screenshotOf(p),
      title,
    };
  }

  async function settle(p) {
    // `goto` already waits for the load event. The adapter's timers are
    // coarse (a long tick can delay even a 50ms wait), and local static pages
    // do not need networkidle. Return immediately so the screenshot is taken
    // as soon as the load resolves.
    return;
  }

  async function gotoPage(p, url) {
    // The first navigation after creating the Playwright page can hang on a
    // cold WASM browser/transport and time out; an immediate retry succeeds
    // (the second attempt reuses the warmed connection). Retry only timeouts
    // so real navigation errors still fail fast.
    //
    // Wait for DOMContentLoaded, not the load event. Heavy sites (YouTube)
    // keep analytics/ad/tracker requests busy long after the document is
    // usable; waiting for 'load' makes the browser report a false timeout
    // and the OS shows a blank page even though the document committed.
    try {
      await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    } catch (e) {
      if (!e || !/timeout/i.test(String(e && e.message || e))) throw e;
      await p.goto(url, { waitUntil: 'load', timeout: 30000 });
    }
    // Give media/player iframes a moment to commit before the screenshot is
    // captured; the page is already interactive at DOMContentLoaded.
    await p.waitForTimeout(1200).catch(() => {});
    await settle(p);
    return stateOf(p);
  }

  async function currentUrl(p) {
    // Playwright's page.url() can lag the committed document by up to a second
    // after a form submission; reading location.href is immediate and avoids
    // treating the old URL as "still loading".
    try { return await p.evaluate(() => location.href); } catch (e) { /* fall back */ }
    try { return await p.url(); } catch (e) { return ''; }
  }

  async function waitForUrlChange(p, before, timeout = 2500) {
    // Prefer Playwright's navigation event: polling page.url()/location.href
    // can lag the committed document, and the event resolves in tens of ms.
    if (p.waitForURL) {
      try {
        await p.waitForURL((u) => String(u) !== before, { timeout });
        return await currentUrl(p);
      } catch (e) {
        return before;
      }
    }
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      let u = '';
      try { u = await currentUrl(p); } catch (e) { u = ''; }
      if (u && u !== before) return u;
      await new Promise((r) => setTimeout(r, 50));
    }
    return before;
  }

  async function clickPage(p, x, y) {
    // If the click lands on a link or a submit control, wait for the navigation
    // it starts. A fixed timer was both slow (the engine can tick ~900ms late)
    // and racy (it could capture the old document); polling the URL is immediate
    // when a link navigates and avoids the fixed delay.
    let startUrl = '';
    let isLink = false;
    let isSubmit = false;
    try {
      startUrl = await currentUrl(p);
      isLink = await p.evaluate(([cx, cy]) => {
        const el = document.elementFromPoint(cx, cy);
        const a = el && el.closest('a');
        return !!(a && a.href && a.href !== location.href);
      }, [x, y]).catch(() => false);
      isSubmit = await p.evaluate(([cx, cy]) => {
        const el = document.elementFromPoint(cx, cy);
        return !!(el && el.closest('button[type=submit], input[type=submit], input[type=image]'));
      }, [x, y]).catch(() => false);
    } catch (e) { /* ignore */ }
    await p.mouse.click(x, y);
    if (isLink || isSubmit) {
      await waitForUrlChange(p, startUrl, 2500);
    }
    return stateOf(p);
  }

  async function typePage(p, text) {
    await p.keyboard.type(text);
    await settle(p);
    return stateOf(p);
  }

  async function pressPage(p, key) {
    // Enter on a form control, button or link can navigate. Poll the URL after
    // the press so the caller never paints the pre-submit document.
    const activates = await p.evaluate(() => {
      const a = document.activeElement;
      if (!a) return false;
      if (a.matches('button,a') || a.isContentEditable) return true;
      return !!(a.matches('input,textarea,select') && a.closest('form'));
    }).catch(() => false);
    const before = await currentUrl(p);
    await p.keyboard.press(key);
    if (key === 'Enter' && activates) {
      await waitForUrlChange(p, before, 2500);
    }
    await settle(p);
    return stateOf(p);
  }

  async function scrollPage(p, dx, dy) {
    await p.mouse.wheel(dx, dy);
    await settle(p);
    return stateOf(p);
  }

  async function backPage(p) {
    await p.goBack();
    await settle(p);
    return stateOf(p);
  }

  async function forwardPage(p) {
    await p.goForward();
    await settle(p);
    return stateOf(p);
  }

  async function reloadPage(p) {
    await p.reload({ waitUntil: 'load', timeout: 20000 });
    await settle(p);
    return stateOf(p);
  }

  async function setViewportPage(p, width, height) {
    await p.setViewportSize({ width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)) });
    // A viewport change is a layout event, not a navigation. Do not screenshot
    // or wait: the resize observer calls this on every drag/maximize, and the
    // adapter's timers are coarse enough that even a 50ms wait cost ~900ms.
    return { url: p.url(), title: await p.title(), html: '', screenshot: '' };
  }

  // Persistent session used by the qminsky_os Browser app.
  async function open() {
    if (!(await init())) throw initError || new Error('tinybrowser unavailable');
    if (session) return session;
    session = {
      navigate: (url) => gotoPage(page, url),
      click: (x, y) => clickPage(page, x, y),
      type: (text) => typePage(page, text),
      press: (key) => pressPage(page, key),
      scroll: (dx, dy) => scrollPage(page, dx, dy),
      back: () => backPage(page),
      forward: () => forwardPage(page),
      reload: () => reloadPage(page),
      setViewport: (w, h) => setViewportPage(page, w, h),
      screenshot: () => screenshotOf(page),
      state: () => stateOf(page),
      // Expose request routing so the OS app can install an ad/tracker
      // blocker. The browser context route applies to the page(s) in it.
      route: (pattern, handler) => pctx.route(pattern, handler),
      unroute: (pattern, handler) => pctx.unroute(pattern, handler),
      // Test/debug handle; the app uses the methods above in normal operation.
      get page() { return page; },
    };
    window.__tinyBrowserSession = session;
    return session;
  }

  // One isolated context/page per caller, so multiple browser windows in the
  // OS never share a page.  `open()` remains the legacy shared session.
  // A page-in-a-context session: same methods as openSession(), but bound to
  // an existing page (and therefore sharing the context's cookies/storage and
  // request routes). The OS browser uses this for tabs; one context per window
  // keeps tab origin state identical to a real tab strip.
  function makePageSession(ctx, pg) {
    return {
      navigate: (url) => gotoPage(pg, url),
      click: (x, y) => clickPage(pg, x, y),
      type: (text) => typePage(pg, text),
      press: (key) => pressPage(pg, key),
      scroll: (dx, dy) => scrollPage(pg, dx, dy),
      back: () => backPage(pg),
      forward: () => forwardPage(pg),
      reload: () => reloadPage(pg),
      setViewport: (w, h) => setViewportPage(pg, w, h),
      screenshot: () => screenshotOf(pg),
      state: () => stateOf(pg),
      route: (pattern, handler) => ctx.route(pattern, handler),
      unroute: (pattern) => ctx.unroute(pattern),
      destroy: async () => {
        try { await pg.close(); } catch (e) { /* already gone */ }
      },
      get page() { return pg; },
    };
  }

  async function openPage(ctx, pg) {
    return makePageSession(ctx, pg);
  }

  async function openSession() {
    if (!(await init())) throw initError || new Error('tinybrowser unavailable');
    const id = 'sess-' + (++sessionSeq);
    const ctx = await playwright.newContext({ viewport: { width: 1200, height: 900 } });
    const pg = await ctx.newPage();
    const sess = makePageSession(ctx, pg);
    sessions.set(id, sess);
    return sess;
  }

  async function navigate(url) {
    if (!(await init())) throw initError || new Error('tinybrowser unavailable');
    const result = await tab.goto(url, { waitUntil: 'load', timeoutMs: 20000 });
    if (result && result.ok === false) {
      throw new Error((result && result.reason) || 'navigation failed');
    }
    await tab.waitForIdle({ waitUntil: 'quiet', timeoutMs: 3000 }).catch(() => {});
    const html = await tab.eval('document.documentElement.outerHTML');
    const finalUrl = (result && result.url) || tab.url();
    const png = await tab.screenshot({ format: 'png', width: 1200, height: 900 });
    return {
      url: finalUrl,
      html,
      screenshot: 'data:image/png;base64,' + bytesToBase64(png),
      title: tab.title(),
    };
  }

  window.TinyBrowserApp = {
    init,
    navigate,
    open,
    openSession,
    openPage,
    get ready() { return !!browser; },
    get error() { return initError; },
    get session() { return session; },
  };
})();