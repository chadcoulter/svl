import { BrowserDisposedError, resourceDispose } from "./types.js";
export class WebDriverCore {
    raw;
    #disposed = false;
    constructor(raw) {
        this.raw = raw;
    }
    handleClassic(method, path, body) {
        this.#assertLive();
        const result = this.raw.handleClassic(method, path, body);
        if (result.tag === "immediate") {
            return {
                tag: "immediate",
                status: result.val.status,
                body: result.val.body,
            };
        }
        return { tag: "pending", id: result.val };
    }
    hasSession(sessionId) {
        this.#assertLive();
        return this.raw.hasSession(sessionId);
    }
    openBidi(sessionId) {
        this.#assertLive();
        return this.raw.openBidi(sessionId);
    }
    closeBidi(connectionId) {
        this.#assertLive();
        this.raw.closeBidi(connectionId);
    }
    handleBidi(connectionId, text) {
        this.#assertLive();
        this.raw.handleBidi(connectionId, text);
    }
    takeOutbound() {
        this.#assertLive();
        const messages = [];
        for (const message of this.raw.takeOutbound()) {
            switch (message.tag) {
                case "http": {
                    const [requestId, status, body] = message.val;
                    messages.push({ tag: "http", requestId, status, body });
                    break;
                }
                case "bidi": {
                    const [connectionId, text] = message.val;
                    messages.push({ tag: "bidi", connectionId, text });
                    break;
                }
                case "bidi-close":
                    messages.push({ tag: "bidi-close", connectionId: message.val });
                    break;
            }
        }
        return messages;
    }
    shutdownRequested() {
        this.#assertLive();
        return this.raw.shutdownRequested();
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
            throw new BrowserDisposedError("WebDriverCore");
    }
}
export class WebDriverAdapter {
    #core;
    #host;
    #disposed = false;
    constructor(raw, host) {
        this.#core = new WebDriverCore(raw);
        this.#host = host;
    }
    handleHttp(method, path, body) {
        const result = this.#core.handleClassic(method, path, body);
        if (result.tag === "immediate") {
            return {
                tag: "reply",
                status: result.status,
                body: JSON.parse(result.body),
            };
        }
        return { tag: "pending", requestId: String(result.id) };
    }
    handleBidi(connectionId, text) {
        this.#core.handleBidi(BigInt(connectionId), text);
    }
    openBidi(initialSession) {
        return String(this.#core.openBidi(initialSession));
    }
    closeBidi(connectionId) {
        this.#core.closeBidi(BigInt(connectionId));
    }
    hasSession(sessionId) {
        return this.#core.hasSession(sessionId);
    }
    shutdownRequested() {
        return this.#core.shutdownRequested();
    }
    takeOutbound() {
        const messages = [];
        for (const message of this.#core.takeOutbound()) {
            switch (message.tag) {
                case "http":
                    messages.push({
                        tag: "http",
                        requestId: String(message.requestId),
                        status: message.status,
                        body: JSON.parse(message.body),
                    });
                    break;
                case "bidi":
                    messages.push({
                        tag: "bidi",
                        connectionId: String(message.connectionId),
                        text: message.text,
                    });
                    break;
                case "bidi-close":
                    messages.push({
                        tag: "bidi-close",
                        connectionId: String(message.connectionId),
                    });
                    break;
            }
        }
        return messages;
    }
    nextDeadline() {
        const value = this.#core.nextDeadline();
        if (value === null)
            return null;
        const milliseconds = Number(value);
        return Number.isFinite(milliseconds) ? milliseconds : null;
    }
    step() {
        this.#core.step();
    }
    onWake(listener) {
        return this.#host.onWake(listener);
    }
    dispose() {
        if (this.#disposed)
            return;
        this.#disposed = true;
        this.#core.dispose();
    }
}
//# sourceMappingURL=webdriver.js.map