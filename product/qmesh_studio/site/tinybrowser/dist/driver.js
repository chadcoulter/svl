import { cookieFromWit, decodeDomString, storageStateFromWit, storageStateToWit, tabStateFromWit, tabStateToWit, } from "./state.js";
import { CdpAdapter, CdpSession } from "./cdp.js";
import { BrowserDisposedError, DomNodeError, resourceDispose } from "./types.js";
import { WebDriverAdapter, WebDriverCore } from "./webdriver.js";
import { HostBridge } from "./transport.js";
import { createMinimalWasi } from "./wasi.js";
export const HOST_INTERFACE = "tinybrowser:browser/host";
export const DEFAULT_NAVIGATION_BUDGET = {
    timeoutMs: 25_000,
    maxSteps: 10_000,
    maxIdleSteps: 400,
};
const POST_MOUNT_SETTLE_MS = 350;
const PUMP_SLICE_MS = 250;
const MIN_LOAD_TICK_MS = 50;
const NETWORK_IDLE_MS = 500;
// https://tc39.es/ecma262/#sec-systemtimezoneidentifier
function hostTimeZone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
function identityToWit(identity) {
    if (identity === "tinybrowser")
        return { tag: "tinybrowser" };
    if (identity === "chrome")
        return { tag: "chrome" };
    return { tag: "custom", val: identity.userAgent };
}
class PromptRouter {
    #global;
    #active;
    constructor(handler) {
        this.#global = handler;
    }
    run(scope, operation) {
        const previous = this.#active;
        this.#active = scope;
        try {
            return operation();
        }
        finally {
            this.#active = previous;
        }
    }
    handle(frame, kind, message, defaultValue) {
        const scope = this.#active;
        const handler = scope?.tab?.promptHandler ??
            scope?.context?.promptHandler ??
            this.#global;
        if (handler === undefined)
            return { tag: "dismissed" };
        const prompt = {
            frame,
            kind,
            message,
            ...(defaultValue === undefined ? {} : { defaultValue }),
        };
        return handler(prompt);
    }
}
function frameId(frame) {
    if (frame === undefined)
        return 0n;
    if (typeof frame === "bigint") {
        if (frame < 0n || frame > 18446744073709551615n) {
            throw new RangeError("frame must be an unsigned 64-bit integer");
        }
        return frame;
    }
    if (!Number.isSafeInteger(frame) || frame < 0) {
        throw new RangeError("frame must be a non-negative safe integer");
    }
    return BigInt(frame);
}
function modifiers(value) {
    const resolved = value ?? 0;
    if (!Number.isInteger(resolved) || resolved < 0 || resolved > 255) {
        throw new RangeError("modifiers must be an unsigned 8-bit integer");
    }
    return resolved;
}
function rawPointerEvent(payload) {
    return {
        x: payload.x,
        y: payload.y,
        button: payload.button,
        modifiers: modifiers(payload.modifiers),
    };
}
function rawInputEvent(event) {
    switch (event.tag) {
        case "pointer-move":
            return { tag: "pointer-move", val: rawPointerEvent(event.val) };
        case "pointer-down":
            return { tag: "pointer-down", val: rawPointerEvent(event.val) };
        case "pointer-up":
            return { tag: "pointer-up", val: rawPointerEvent(event.val) };
        case "double-click":
            return { tag: "double-click", val: rawPointerEvent(event.val) };
        case "touch-start":
            return { tag: "touch-start", val: rawPointerEvent(event.val) };
        case "touch-move":
            return { tag: "touch-move", val: rawPointerEvent(event.val) };
        case "touch-end":
            return { tag: "touch-end", val: rawPointerEvent(event.val) };
        case "touch-cancel":
            return { tag: "touch-cancel", val: rawPointerEvent(event.val) };
        case "wheel":
            return {
                tag: "wheel",
                val: {
                    x: event.val.x,
                    y: event.val.y,
                    deltaX: event.val.deltaX,
                    deltaY: event.val.deltaY,
                    modifiers: modifiers(event.val.modifiers),
                },
            };
        case "key-down":
            return { tag: "key-down", val: rawKeyEvent(event.val) };
        case "key-up":
            return { tag: "key-up", val: rawKeyEvent(event.val) };
        case "insert-text":
            return { tag: "insert-text", val: event.val };
        default: {
            const exhaustive = event;
            return exhaustive;
        }
    }
}
function rawKeyEvent(value) {
    if (typeof value === "string")
        return { key: value, modifiers: 0 };
    return { key: value.key, modifiers: modifiers(value.modifiers) };
}
function domErrorPayload(error) {
    if (!(error instanceof Error))
        return undefined;
    const payload = Reflect.get(error, "payload");
    if (typeof payload !== "object" || payload === null)
        return undefined;
    switch (Reflect.get(payload, "tag")) {
        case "stale":
            return { tag: "stale" };
        case "missing":
            return { tag: "missing" };
        case "failed": {
            const reason = Reflect.get(payload, "val");
            return typeof reason === "string" ? { tag: "failed", val: reason } : undefined;
        }
        default:
            return undefined;
    }
}
function withDomErrors(operation) {
    try {
        return operation();
    }
    catch (error) {
        const payload = domErrorPayload(error);
        if (payload === undefined)
            throw error;
        throw new DomNodeError(payload);
    }
}
function rawAxTreeOptions(options) {
    if (options === undefined)
        return undefined;
    return {
        ...(options.root === undefined ? {} : { root: options.root }),
        includeIgnored: options.includeIgnored ?? true,
        includeText: options.includeText ?? true,
        maxNodes: options.maxNodes ?? 0,
        includeFrames: options.includeFrames ?? false,
    };
}
function rawScreenshotRequest(request) {
    const format = request.format ?? { tag: "png" };
    let rawFormat;
    if (format.tag === "png") {
        rawFormat = { tag: "png" };
    }
    else {
        const quality = format.quality ?? 90;
        if (!Number.isInteger(quality) || quality < 0 || quality > 100) {
            throw new RangeError("screenshot jpeg quality must be an integer 0-100");
        }
        rawFormat = { tag: "jpeg", val: quality };
    }
    return {
        frame: frameId(request.frame),
        width: dimension(request.width, "screenshot width"),
        height: dimension(request.height, "screenshot height"),
        ...(request.clip === undefined ? {} : { clip: request.clip }),
        format: rawFormat,
        omitBackground: request.omitBackground ?? false,
    };
}
class OwnerWakeups {
    #waiters = new Map();
    wake(owner) {
        const waiters = this.#waiters.get(owner);
        if (waiters === undefined)
            return;
        this.#waiters.delete(owner);
        for (const resolve of waiters)
            resolve();
    }
    wait(owner, milliseconds, signal) {
        if (signal?.aborted === true)
            return Promise.resolve();
        return new Promise((resolve) => {
            let timer;
            let settled = false;
            const finish = () => {
                if (settled)
                    return;
                settled = true;
                if (timer !== undefined)
                    clearTimeout(timer);
                if (signal !== undefined)
                    signal.removeEventListener("abort", finish);
                const waiters = this.#waiters.get(owner);
                if (waiters !== undefined) {
                    waiters.delete(finish);
                    if (waiters.size === 0)
                        this.#waiters.delete(owner);
                }
                resolve();
            };
            timer = setTimeout(finish, milliseconds);
            let waiters = this.#waiters.get(owner);
            if (waiters === undefined) {
                waiters = new Set();
                this.#waiters.set(owner, waiters);
            }
            waiters.add(finish);
            if (signal !== undefined) {
                signal.addEventListener("abort", finish, { once: true });
                if (signal.aborted)
                    finish();
            }
        });
    }
}
class WakeBus {
    #listeners = new Set();
    listen(listener) {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    }
    emit() {
        for (const listener of [...this.#listeners])
            listener();
    }
}
function requireEngineProtocol(raw) {
    const { CdpSession, WebdriverCore, step, cdpVersion, cdpList, cdpProtocol, } = raw;
    if (CdpSession === undefined ||
        WebdriverCore === undefined ||
        step === undefined ||
        cdpVersion === undefined ||
        cdpList === undefined ||
        cdpProtocol === undefined) {
        throw new Error("the WebAssembly engine does not expose the CDP and WebDriver protocol surface");
    }
    return { CdpSession, WebdriverCore, step, cdpVersion, cdpList, cdpProtocol };
}
function nowMs() {
    return typeof performance === "undefined" ? Date.now() : performance.now();
}
function formatError(error) {
    if (error instanceof Error) {
        const payload = Reflect.get(error, "payload");
        return payload === undefined
            ? error.message
            : `${error.message}: ${String(payload)}`;
    }
    return typeof error === "string" ? error : String(error);
}
function safeTabUrl(tab) {
    try {
        return tab.url();
    }
    catch {
        return "";
    }
}
function tabHasContent(tab) {
    try {
        return tab.text().trim().length > 0;
    }
    catch {
        return false;
    }
}
function budgetValue(value, fallback, name) {
    if (value === undefined)
        return fallback;
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new RangeError(`${name} must be a positive safe integer`);
    }
    return value;
}
function dimension(value, name) {
    if (!Number.isSafeInteger(value) || value <= 0 || value > 4_294_967_295) {
        throw new RangeError(`${name} must be a positive 32-bit integer`);
    }
    return value;
}
function deviceScaleFactor(value, name) {
    if (!Number.isFinite(value) || value <= 0) {
        throw new RangeError(`${name} must be a positive finite number`);
    }
    return value;
}
export class TinyBrowser {
    raw;
    bridge;
    #root;
    #wakeups;
    #router;
    #wake;
    #contexts = new Set();
    #adapters = new Set();
    #loadFonts;
    #fontsLoading;
    #fontsLoaded = false;
    #fontFamilyCount = 0;
    #protocol;
    #disposed = false;
    constructor(root, bridge, wakeups, router, wake, options) {
        this.#root = root;
        this.raw = root.engine;
        this.bridge = bridge;
        this.#wakeups = wakeups;
        this.#router = router;
        this.#wake = wake;
        this.#loadFonts = options.loadFonts;
        for (const font of options.fonts ?? []) {
            this.#fontFamilyCount += this.raw.registerFont(font);
        }
    }
    get fontFamilyCount() {
        return this.#fontFamilyCount;
    }
    createContext(options = {}) {
        this.#assertLive();
        const witState = options.storageState === undefined
            ? undefined
            : storageStateToWit(options.storageState);
        const rawContext = new this.raw.Context(options.identity === undefined ? undefined : identityToWit(options.identity), options.timeZone ?? hostTimeZone());
        let context;
        context = new BrowserContext({
            raw: rawContext,
            bridge: this.bridge,
            wakeups: this.#wakeups,
            router: this.#router,
            ensureFonts: () => this.#ensureLazyFonts(),
            onDispose: () => {
                this.#contexts.delete(context);
            },
        });
        if (options.onUserPrompt !== undefined) {
            context.setPromptHandler(options.onUserPrompt);
        }
        if (witState !== undefined)
            rawContext.importStorageState(witState);
        this.#contexts.add(context);
        return context;
    }
    registerFont(data) {
        this.#assertLive();
        const families = this.raw.registerFont(data);
        this.#fontFamilyCount += families;
        return families;
    }
    onWake(listener) {
        this.#assertLive();
        return this.#wake.listen(listener);
    }
    step() {
        this.#assertLive();
        return this.#protocolSurface().step() ?? null;
    }
    cdpVersion(webSocketHost) {
        this.#assertLive();
        return this.#protocolSurface().cdpVersion(webSocketHost);
    }
    cdpList(webSocketHost) {
        this.#assertLive();
        return this.#protocolSurface().cdpList(webSocketHost);
    }
    cdpProtocol() {
        this.#assertLive();
        return this.#protocolSurface().cdpProtocol();
    }
    openCdpSession(targetTab) {
        this.#assertLive();
        const Cdp = this.#protocolSurface().CdpSession;
        return new CdpSession(new Cdp(targetTab));
    }
    openWebDriver(wsBaseUrl) {
        this.#assertLive();
        const WebdriverCore = this.#protocolSurface().WebdriverCore;
        return new WebDriverCore(new WebdriverCore(wsBaseUrl));
    }
    createCdpAdapter() {
        this.#assertLive();
        const adapter = new CdpAdapter({
            engine: this.#protocolSurface(),
            onWake: (listener) => this.onWake(listener),
        });
        this.#adapters.add(adapter);
        return adapter;
    }
    createWebDriverAdapter(wsBaseUrl) {
        this.#assertLive();
        const WebdriverCore = this.#protocolSurface().WebdriverCore;
        const adapter = new WebDriverAdapter(new WebdriverCore(wsBaseUrl), { onWake: (listener) => this.onWake(listener) });
        this.#adapters.add(adapter);
        return adapter;
    }
    isDisposed() {
        return this.#disposed;
    }
    dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        for (const adapter of [...this.#adapters])
            adapter.dispose();
        this.#adapters.clear();
        this.bridge.cancelAll();
        for (const context of [...this.#contexts])
            context.dispose();
        this.#contexts.clear();
        this.#root._util?.stop?.();
    }
    [Symbol.dispose]() {
        this.dispose();
    }
    async #ensureLazyFonts() {
        if (this.#fontsLoaded)
            return;
        if (this.#fontsLoading === undefined) {
            this.#fontsLoading = (async () => {
                if (this.#loadFonts !== undefined) {
                    for (const font of await this.#loadFonts()) {
                        this.registerFont(font);
                    }
                }
                this.#fontsLoaded = true;
            })();
        }
        await this.#fontsLoading;
    }
    #assertLive() {
        if (this.#disposed)
            throw new BrowserDisposedError("TinyBrowser");
    }
    #protocolSurface() {
        this.#protocol ??= requireEngineProtocol(this.raw);
        return this.#protocol;
    }
}
export class BrowserContext {
    raw;
    #bridge;
    #wakeups;
    #router;
    #ensureFonts;
    #onDispose;
    #tabs = new Set();
    #promptHandler;
    #disposed = false;
    constructor(init) {
        this.raw = init.raw;
        this.#bridge = init.bridge;
        this.#wakeups = init.wakeups;
        this.#router = init.router;
        this.#ensureFonts = init.ensureFonts;
        this.#onDispose = init.onDispose;
    }
    get promptHandler() {
        return this.#promptHandler;
    }
    setPromptHandler(handler) {
        this.#assertLive();
        this.#promptHandler = handler ?? undefined;
    }
    userAgent() {
        this.#assertLive();
        return this.raw.userAgent();
    }
    openTab(url = "about:blank", html = "") {
        this.#assertLive();
        const rawTab = this.#router.run({ context: this }, () => this.raw.openTab(url, html));
        return this.#wrapTab(rawTab);
    }
    takeOpenedTabs() {
        this.#assertLive();
        return this.raw.takeOpenedTabs().map((entry) => this.#wrapOpenedTab(entry));
    }
    takeClosedTabs() {
        this.#assertLive();
        return Array.from(this.raw.takeClosedTabs());
    }
    cookies() {
        this.#assertLive();
        return this.raw.cookies().map(cookieFromWit);
    }
    setCookie(url, header) {
        this.#assertLive();
        return this.raw.setCookie(url, header);
    }
    clearCookies() {
        this.#assertLive();
        this.raw.clearCookies();
    }
    localStorage(origin) {
        this.#assertLive();
        return this.raw.localStorage(origin).map(({ key, value }) => ({
            key: decodeDomString(key),
            value: decodeDomString(value),
        }));
    }
    clearLocalStorage(origin) {
        this.#assertLive();
        this.raw.clearLocalStorage(origin);
    }
    exportStorageState() {
        this.#assertLive();
        return storageStateFromWit(this.raw.exportStorageState());
    }
    importStorageState(state) {
        this.#assertLive();
        this.raw.importStorageState(storageStateToWit(state));
    }
    addInitScript(script) {
        this.#assertLive();
        return this.raw.addInitScript(script);
    }
    removeInitScript(id) {
        this.#assertLive();
        this.raw.removeInitScript(id);
    }
    clearCache() {
        this.#assertLive();
        this.raw.clearCache();
    }
    setCacheDisabled(disabled) {
        this.#assertLive();
        this.raw.setCacheDisabled(disabled);
    }
    isDisposed() {
        return this.#disposed;
    }
    dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        for (const tab of [...this.#tabs])
            tab.dispose();
        this.#tabs.clear();
        this.raw[resourceDispose]?.();
        this.#onDispose();
    }
    [Symbol.dispose]() {
        this.dispose();
    }
    #wrapTab(rawTab) {
        let tab;
        tab = new BrowserTab({
            raw: rawTab,
            context: this,
            bridge: this.#bridge,
            wakeups: this.#wakeups,
            router: this.#router,
            ensureFonts: this.#ensureFonts,
            onDispose: () => {
                this.#tabs.delete(tab);
            },
        });
        this.#tabs.add(tab);
        return tab;
    }
    #wrapOpenedTab(entry) {
        return {
            id: entry.id,
            ...(entry.opener === undefined ? {} : { opener: entry.opener }),
            tab: this.#wrapTab(entry.tab),
        };
    }
    #assertLive() {
        if (this.#disposed)
            throw new BrowserDisposedError("BrowserContext");
    }
}
export class BrowserTab {
    raw;
    #context;
    #bridge;
    #wakeups;
    #router;
    #ensureFonts;
    #onDispose;
    #owner;
    #promptHandler;
    #eventListener;
    #disposed = false;
    constructor(init) {
        this.raw = init.raw;
        this.#context = init.context;
        this.#bridge = init.bridge;
        this.#wakeups = init.wakeups;
        this.#router = init.router;
        this.#ensureFonts = init.ensureFonts;
        this.#onDispose = init.onDispose;
        this.#owner = init.raw.owner();
    }
    get promptHandler() {
        return this.#promptHandler;
    }
    setPromptHandler(handler) {
        this.#assertLive();
        this.#promptHandler = handler ?? undefined;
    }
    setEventListener(listener) {
        this.#assertLive();
        this.#eventListener = listener ?? undefined;
    }
    owner() {
        this.#assertLive();
        return this.#owner;
    }
    url() {
        this.#assertLive();
        return this.raw.url();
    }
    title() {
        this.#assertLive();
        return this.raw.title();
    }
    text() {
        this.#assertLive();
        return this.raw.text();
    }
    userAgent() {
        this.#assertLive();
        return this.raw.userAgent();
    }
    setIdentity(value) {
        this.#assertLive();
        this.raw.setIdentity(value === undefined ? undefined : identityToWit(value));
    }
    canGoBack() {
        this.#assertLive();
        return this.raw.canGoBack();
    }
    canGoForward() {
        this.#assertLive();
        return this.raw.canGoForward();
    }
    goto(url, options = {}) {
        this.#assertLive();
        const startedAt = nowMs();
        let outcome;
        try {
            outcome = this.#run(() => {
                this.#deliverEvents(this.raw.events());
                return this.raw.goto(url);
            });
        }
        catch (error) {
            return Promise.resolve(this.#failureResult(startedAt, "navigation-failed", formatError(error)));
        }
        if (outcome === "fragment") {
            return Promise.resolve(this.#settleFragment(options, startedAt));
        }
        return this.#pump(true, options, "load", startedAt);
    }
    mount(url, html, options = {}) {
        this.#assertLive();
        const startedAt = nowMs();
        try {
            this.#run(() => {
                this.#deliverEvents(this.raw.events());
                this.raw.mount(url, html);
            });
        }
        catch (error) {
            return Promise.resolve(this.#failureResult(startedAt, "navigation-failed", formatError(error)));
        }
        return this.#pump(true, options, "load", startedAt);
    }
    back(options = {}) {
        this.#assertLive();
        const startedAt = nowMs();
        let moved;
        try {
            moved = this.#run(() => {
                this.#deliverEvents(this.raw.events());
                return this.raw.back();
            });
        }
        catch (error) {
            return Promise.resolve(this.#failureResult(startedAt, "navigation-failed", formatError(error)));
        }
        if (!moved) {
            return Promise.resolve(this.#failureResult(startedAt, "navigation-failed", "no previous history entry"));
        }
        return this.#pump(true, options, "load", startedAt);
    }
    forward(options = {}) {
        this.#assertLive();
        const startedAt = nowMs();
        let moved;
        try {
            moved = this.#run(() => {
                this.#deliverEvents(this.raw.events());
                return this.raw.forward();
            });
        }
        catch (error) {
            return Promise.resolve(this.#failureResult(startedAt, "navigation-failed", formatError(error)));
        }
        if (!moved) {
            return Promise.resolve(this.#failureResult(startedAt, "navigation-failed", "no next history entry"));
        }
        return this.#pump(true, options, "load", startedAt);
    }
    waitForIdle(options = {}) {
        this.#assertLive();
        const startedAt = nowMs();
        return this.#pump(false, { ...options, waitUntil: options.waitUntil ?? "quiet" }, "quiet", startedAt);
    }
    step() {
        this.#assertLive();
        const delay = this.#run(() => this.raw.step());
        const events = this.raw.events();
        this.#deliverEvents(events);
        const inFlight = this.#bridge.inFlightFor(this.#owner);
        const delayMs = delay === undefined ? null : Number(delay);
        return {
            delayMs,
            events,
            inFlight,
            url: safeTabUrl(this.raw),
            settled: delayMs === null && inFlight === 0,
        };
    }
    eval(source) {
        this.#assertLive();
        return this.#run(() => this.raw.eval(source));
    }
    evalBounded(source, timeoutMs) {
        this.#assertLive();
        const timeout = budgetValue(timeoutMs, 1, "evalBounded timeoutMs");
        return this.#run(() => this.raw.evalBounded(source, BigInt(timeout)));
    }
    evalIn(frame, source) {
        this.#assertLive();
        return this.#run(() => this.raw.evalIn(frameId(frame), source));
    }
    evalBoundedIn(frame, source, timeoutMs) {
        this.#assertLive();
        const timeout = budgetValue(timeoutMs, DEFAULT_NAVIGATION_BUDGET.timeoutMs, "evalBoundedIn timeoutMs");
        return this.#run(() => this.raw.evalBoundedIn(frameId(frame), source, BigInt(timeout)));
    }
    frames() {
        this.#assertLive();
        return this.raw.frames();
    }
    contentSize(frame = 0n) {
        this.#assertLive();
        return this.raw.contentSize(frameId(frame));
    }
    documentGeneration(frame = 0n) {
        this.#assertLive();
        return this.raw.documentGeneration(frameId(frame));
    }
    axTree(options) {
        this.#assertLive();
        return this.raw.axTree(rawAxTreeOptions(options));
    }
    axNode(node) {
        this.#assertLive();
        return withDomErrors(() => this.raw.axNode(node));
    }
    nodeBox(node) {
        this.#assertLive();
        return withDomErrors(() => this.raw.nodeBox(node)) ?? null;
    }
    nodeQuads(node) {
        this.#assertLive();
        return withDomErrors(() => this.raw.nodeQuads(node));
    }
    nodeState(node) {
        this.#assertLive();
        return withDomErrors(() => this.raw.nodeState(node));
    }
    nodeAttributes(node) {
        this.#assertLive();
        return withDomErrors(() => this.raw.nodeAttributes(node));
    }
    scrollIntoView(node) {
        this.#assertLive();
        withDomErrors(() => this.#run(() => this.raw.scrollIntoView(node)));
    }
    focusNode(node) {
        this.#assertLive();
        return withDomErrors(() => this.#run(() => this.raw.focusNode(node))) ?? null;
    }
    hitTest(x, y) {
        this.#assertLive();
        return this.raw.hitTest(x, y) ?? null;
    }
    querySelector(selector, root) {
        this.#assertLive();
        return withDomErrors(() => this.raw.querySelector(root, selector)) ?? null;
    }
    querySelectorAll(selector, root) {
        this.#assertLive();
        return withDomErrors(() => this.raw.querySelectorAll(root, selector));
    }
    setFileInput(selector, files, append = false) {
        this.#assertLive();
        this.#run(() => this.raw.setFileInput(selector, files, append));
    }
    setExtraHeaders(headers) {
        this.#assertLive();
        this.raw.setExtraHeaders(headers);
    }
    setBlockedUrls(patterns) {
        this.#assertLive();
        this.raw.setBlockedUrls(patterns);
    }
    stopLoading() {
        this.#assertLive();
        this.#run(() => this.raw.stopLoading());
    }
    async screenshot(request) {
        this.#assertLive();
        const raw = rawScreenshotRequest(request);
        await this.#ensureFonts();
        this.#assertLive();
        return this.raw.screenshot(raw);
    }
    dispatchInput(event) {
        this.#assertLive();
        this.#run(() => this.raw.dispatchInput(rawInputEvent(event)));
    }
    windowId() {
        this.#assertLive();
        return this.raw.windowId() ?? null;
    }
    windowOpener() {
        this.#assertLive();
        return this.raw.windowOpener() ?? null;
    }
    isClosed() {
        if (this.#disposed)
            return true;
        return this.raw.isClosed();
    }
    setViewport(width, height) {
        this.#assertLive();
        this.raw.setViewport(dimension(width, "setViewport width"), dimension(height, "setViewport height"));
    }
    setDeviceScaleFactor(value) {
        this.#assertLive();
        this.raw.setDeviceScaleFactor(deviceScaleFactor(value, "setDeviceScaleFactor value"));
    }
    deviceScaleFactor() {
        this.#assertLive();
        return this.raw.deviceScaleFactor();
    }
    async render(width, height) {
        this.#assertLive();
        const renderWidth = dimension(width, "render width");
        const renderHeight = dimension(height, "render height");
        await this.#ensureFonts();
        this.#assertLive();
        return this.raw.render(renderWidth, renderHeight);
    }
    sessionStorage(origin) {
        this.#assertLive();
        return this.raw.sessionStorage(origin).map(({ key, value }) => ({
            key: decodeDomString(key),
            value: decodeDomString(value),
        }));
    }
    exportTabState() {
        this.#assertLive();
        return tabStateFromWit(this.raw.exportTabState());
    }
    importTabState(state) {
        this.#assertLive();
        this.raw.importTabState(tabStateToWit(state));
    }
    lastResponse() {
        this.#assertLive();
        const response = this.raw.lastResponse();
        if (response === undefined)
            return null;
        return {
            url: response.url,
            status: response.status,
            headers: response.headers.map((header) => ({ ...header })),
        };
    }
    addInitScript(script) {
        this.#assertLive();
        return this.raw.addInitScript(script);
    }
    removeInitScript(id) {
        this.#assertLive();
        this.raw.removeInitScript(id);
    }
    addBinding(name) {
        this.#assertLive();
        this.raw.addBinding(name);
    }
    waitForWake(delayMs, signal) {
        this.#assertLive();
        return this.#wakeups.wait(this.#owner, delayMs, signal);
    }
    reload(options = {}) {
        this.#assertLive();
        return this.#reload(options, "load");
    }
    restoreTabState(state, options = {}) {
        this.#assertLive();
        this.importTabState(state);
        return this.#reload(options, "quiet");
    }
    #reload(options, defaultWaitUntil) {
        const startedAt = nowMs();
        try {
            this.#run(() => {
                this.#deliverEvents(this.raw.events());
                this.raw.reload();
            });
        }
        catch (error) {
            return Promise.resolve(this.#failureResult(startedAt, "navigation-failed", formatError(error)));
        }
        return this.#pump(true, options, defaultWaitUntil, startedAt);
    }
    dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        this.#bridge.cancelOwner(this.#owner);
        this.raw[resourceDispose]?.();
        this.#onDispose();
    }
    isDisposed() {
        return this.#disposed;
    }
    [Symbol.dispose]() {
        this.dispose();
    }
    #failureResult(startedAt, reason, error) {
        return {
            ok: false,
            reason,
            url: safeTabUrl(this.raw),
            steps: 0,
            idleSteps: 0,
            elapsedMs: Math.round(nowMs() - startedAt),
            error,
        };
    }
    #settleFragment(options, startedAt) {
        const maxSteps = budgetValue(options.maxSteps, DEFAULT_NAVIGATION_BUDGET.maxSteps, "maxSteps");
        let steps = 0;
        for (;;) {
            // https://html.spec.whatwg.org/multipage/browsing-the-web.html#fire-a-hashchange-event
            const { delayMs } = this.step();
            steps += 1;
            if (delayMs !== 0 || steps >= maxSteps)
                break;
        }
        return { ...this.#fragmentResult(startedAt), steps };
    }
    #fragmentResult(startedAt) {
        return {
            ok: true,
            reason: "fragment",
            url: safeTabUrl(this.raw),
            steps: 0,
            idleSteps: 0,
            elapsedMs: Math.round(nowMs() - startedAt),
        };
    }
    async #pump(freshNavigation, options, defaultWaitUntil, startedAt) {
        const timeoutMs = budgetValue(options.timeoutMs, DEFAULT_NAVIGATION_BUDGET.timeoutMs, "timeoutMs");
        const maxSteps = budgetValue(options.maxSteps, DEFAULT_NAVIGATION_BUDGET.maxSteps, "maxSteps");
        const maxIdleSteps = budgetValue(options.maxIdleSteps, DEFAULT_NAVIGATION_BUDGET.maxIdleSteps, "maxIdleSteps");
        const waitUntil = options.waitUntil ?? defaultWaitUntil;
        const signal = options.signal;
        const owner = this.#owner;
        const tab = this.raw;
        let steps = 0;
        let idleSteps = 0;
        let lastInFlight = 0;
        let contentCommitted = !freshNavigation;
        let contentAt = freshNavigation ? null : startedAt;
        let navigatedSeen = false;
        let loadFired = false;
        let domContentLoaded = false;
        let networkIdleSince = null;
        let steppedAt = startedAt;
        const finish = (ok, reason, error) => {
            const response = ok ? tab.lastResponse?.() : undefined;
            return {
                ok,
                reason,
                url: safeTabUrl(tab),
                steps,
                idleSteps,
                elapsedMs: Math.round(nowMs() - startedAt),
                ...(error === undefined ? {} : { error }),
                ...(response === undefined
                    ? {}
                    : {
                        status: response.status,
                        headers: response.headers.map((header) => ({ ...header })),
                    }),
            };
        };
        const remainingBudgetMs = () => Math.max(0, timeoutMs - (nowMs() - startedAt));
        const idleWaitMs = () => {
            const budget = remainingBudgetMs();
            switch (waitUntil) {
                case "networkidle":
                    if (!contentCommitted)
                        return Math.min(budget, 1);
                    return Math.min(budget, PUMP_SLICE_MS, Math.max(0, NETWORK_IDLE_MS - (nowMs() - (networkIdleSince ?? steppedAt))));
                case "quiet":
                    if (!contentCommitted)
                        return Math.min(budget, 1);
                    return Math.min(budget, PUMP_SLICE_MS, Math.max(0, POST_MOUNT_SETTLE_MS - (nowMs() - (contentAt ?? startedAt))));
                case "load":
                case "domcontentloaded":
                    return Math.min(budget, 1);
                default: {
                    const exhaustive = waitUntil;
                    return exhaustive;
                }
            }
        };
        const waitBudgeted = async (waitMs) => {
            const budget = remainingBudgetMs();
            if (budget === 0)
                return;
            await this.#wakeups.wait(owner, Math.max(1, Math.min(waitMs, budget)), signal);
        };
        for (;;) {
            if (signal?.aborted === true) {
                return finish(false, "aborted");
            }
            const loopStartedAt = nowMs();
            if (loopStartedAt - startedAt >= timeoutMs) {
                return finish(false, "timeout");
            }
            if (steps >= maxSteps) {
                return finish(false, "step-cap");
            }
            const delay = this.#run(() => tab.step());
            steps += 1;
            steppedAt = nowMs();
            const events = tab.events();
            this.#deliverEvents(events);
            let navigationFailed;
            let lifecycleEvent = false;
            for (const entry of events) {
                if (entry.frame !== 0n)
                    continue;
                const event = entry.event;
                switch (event.tag) {
                    case "navigation-failed":
                        navigationFailed = event.val;
                        break;
                    case "navigated":
                        if (contentCommitted) {
                            contentCommitted = false;
                            contentAt = null;
                            loadFired = false;
                            domContentLoaded = false;
                        }
                        navigatedSeen = true;
                        break;
                    case "dom-content-loaded":
                        domContentLoaded = true;
                        lifecycleEvent = true;
                        break;
                    case "load":
                        loadFired = true;
                        lifecycleEvent = true;
                        break;
                    case "history-updated":
                    case "history-traversal":
                    case "timer":
                    case "fetch":
                    case "fetch-failed":
                    case "script-failed":
                        break;
                }
            }
            if (navigationFailed !== undefined) {
                return finish(false, "navigation-failed", navigationFailed);
            }
            const inFlight = this.#bridge.inFlightFor(owner);
            if (!contentCommitted &&
                (lifecycleEvent ||
                    (navigatedSeen && inFlight === 0 && tabHasContent(tab)))) {
                contentCommitted = true;
                if (contentAt === null)
                    contentAt = steppedAt;
            }
            if (inFlight > 0) {
                idleSteps = 0;
                networkIdleSince = null;
            }
            else {
                if (inFlight < lastInFlight)
                    idleSteps = 0;
                networkIdleSince ??= steppedAt;
                idleSteps += 1;
            }
            lastInFlight = inFlight;
            const sinceContent = contentAt === null ? steppedAt - startedAt : steppedAt - contentAt;
            if (contentCommitted) {
                switch (waitUntil) {
                    case "domcontentloaded":
                        if (domContentLoaded)
                            return finish(true, "domcontentloaded");
                        break;
                    case "load":
                        if (loadFired)
                            return finish(true, "load");
                        break;
                    case "networkidle":
                        if (inFlight === 0 &&
                            networkIdleSince !== null &&
                            steppedAt - networkIdleSince >= NETWORK_IDLE_MS) {
                            return finish(true, "networkidle");
                        }
                        break;
                    case "quiet":
                        if (inFlight === 0 &&
                            (loadFired || sinceContent >= POST_MOUNT_SETTLE_MS)) {
                            return finish(true, loadFired ? "load" : "quiet");
                        }
                        break;
                    default: {
                        const exhaustive = waitUntil;
                        return exhaustive;
                    }
                }
            }
            if (idleSteps > maxIdleSteps) {
                return finish(false, "step-cap");
            }
            if (delay === undefined) {
                const waitMs = inFlight > 0
                    ? Math.min(PUMP_SLICE_MS, remainingBudgetMs())
                    : idleWaitMs();
                await waitBudgeted(waitMs);
                continue;
            }
            const delayMs = Number(delay);
            if (inFlight > 0) {
                await waitBudgeted(Math.max(MIN_LOAD_TICK_MS, Math.min(delayMs, PUMP_SLICE_MS)));
            }
            else if (delayMs > 0) {
                await waitBudgeted(Math.min(delayMs, PUMP_SLICE_MS));
            }
            else if (contentCommitted &&
                (waitUntil === "networkidle" || waitUntil === "quiet")) {
                await waitBudgeted(Math.max(1, idleWaitMs()));
            }
        }
    }
    #run(operation) {
        return this.#router.run({ tab: this, context: this.#context }, operation);
    }
    #deliverEvents(events) {
        const listener = this.#eventListener;
        if (listener === undefined)
            return;
        for (const event of events)
            listener(event);
    }
    #assertLive() {
        if (this.#disposed)
            throw new BrowserDisposedError("BrowserTab");
    }
}
export async function createTinyBrowser(options) {
    const wakeups = new OwnerWakeups();
    const wake = new WakeBus();
    const bridge = new HostBridge({
        transport: options.transport,
        onWake: (owner) => {
            wakeups.wake(owner);
            wake.emit();
            options.onWake?.(owner);
        },
        ...(options.onError === undefined ? {} : { onError: options.onError }),
    });
    const wasi = options.wasi ?? createMinimalWasi();
    const router = new PromptRouter(options.onUserPrompt);
    const imports = {
        ...wasi,
        [HOST_INTERFACE]: {
            startFetch: bridge.startFetch,
            cancelFetch: bridge.cancelFetch,
            userPrompt: (frame, kind, message, defaultValue) => router.handle(frame, kind, message, defaultValue),
        },
    };
    const root = await options.instantiate(options.module, imports);
    bridge.bind(root.engine);
    return new TinyBrowser(root, bridge, wakeups, router, wake, options);
}
//# sourceMappingURL=driver.js.map