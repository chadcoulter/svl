import { BrowserDisposedError, resourceDispose } from "./types.js";
const MAX_TAB_ID = 0xffffffffffffffffn;
const TAB_TARGET = /^\+?[0-9]+$/;
// https://chromedevtools.github.io/devtools-protocol/#how-do-i-access-the-browser-target
function tabId(target) {
    if (!TAB_TARGET.test(target))
        return undefined;
    const digits = target.startsWith("+") ? target.slice(1) : target;
    if (digits.length > 20)
        return undefined;
    const id = BigInt(target);
    return id <= MAX_TAB_ID ? id : undefined;
}
export class CdpSession {
    raw;
    #disposed = false;
    constructor(raw) {
        this.raw = raw;
    }
    handleMessage(text) {
        this.#assertLive();
        this.raw.handleMessage(text);
    }
    takeOutbound() {
        this.#assertLive();
        return this.raw.takeOutbound();
    }
    nextDeadline() {
        this.#assertLive();
        return this.raw.nextDeadline() ?? null;
    }
    step() {
        this.#assertLive();
        return this.raw.step() ?? null;
    }
    dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        this.raw[resourceDispose]?.();
    }
    isDisposed() {
        return this.#disposed;
    }
    [Symbol.dispose]() {
        this.dispose();
    }
    #assertLive() {
        if (this.#disposed)
            throw new BrowserDisposedError("CdpSession");
    }
}
export class CdpAdapter {
    #engine;
    #host;
    #sessions = new Map();
    #nextSession = 1;
    #disposed = false;
    constructor(host) {
        this.#engine = host.engine;
        this.#host = host;
    }
    openSession(target) {
        this.#assertLive();
        let targetTab;
        if (target !== undefined) {
            targetTab = tabId(target);
            if (targetTab === undefined)
                return null;
        }
        let raw;
        try {
            raw = new this.#engine.CdpSession(targetTab);
        }
        catch {
            return null;
        }
        const sessionId = `cdp-${this.#nextSession}`;
        this.#nextSession += 1;
        this.#sessions.set(sessionId, new CdpSession(raw));
        return sessionId;
    }
    closeSession(sessionId) {
        const session = this.#sessions.get(sessionId);
        if (session === undefined)
            return;
        this.#sessions.delete(sessionId);
        session.dispose();
    }
    handleMessage(sessionId, text) {
        const session = this.#sessions.get(sessionId);
        if (session === undefined)
            return;
        try {
            session.handleMessage(text);
        }
        catch {
            this.closeSession(sessionId);
        }
    }
    takeOutbound() {
        const messages = [];
        for (const [sessionId, session] of this.#sessions) {
            for (const text of session.takeOutbound()) {
                messages.push({ sessionId, text });
            }
        }
        return messages;
    }
    nextDeadline() {
        let deadline = null;
        for (const session of this.#sessions.values()) {
            const value = session.nextDeadline();
            if (value === null)
                continue;
            const milliseconds = Number(value);
            if (!Number.isFinite(milliseconds))
                continue;
            deadline =
                deadline === null ? milliseconds : Math.min(deadline, milliseconds);
        }
        return deadline;
    }
    step() {
        if (this.#disposed)
            return;
        this.#engine.step();
    }
    httpVersion(webSocketHost) {
        this.#assertLive();
        return JSON.parse(this.#engine.cdpVersion(webSocketHost));
    }
    httpList(webSocketHost) {
        this.#assertLive();
        return JSON.parse(this.#engine.cdpList(webSocketHost));
    }
    httpProtocol() {
        this.#assertLive();
        return JSON.parse(this.#engine.cdpProtocol());
    }
    onWake(listener) {
        return this.#host.onWake(listener);
    }
    dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        for (const sessionId of [...this.#sessions.keys()]) {
            this.closeSession(sessionId);
        }
    }
    #assertLive() {
        if (this.#disposed)
            throw new BrowserDisposedError("CdpAdapter");
    }
}
//# sourceMappingURL=cdp.js.map