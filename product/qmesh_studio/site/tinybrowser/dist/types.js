export class DomNodeError extends Error {
    code;
    reason;
    constructor(payload) {
        const reason = payload.tag === "failed" ? payload.val : undefined;
        super(payload.tag === "stale"
            ? "node handle is stale"
            : payload.tag === "missing"
                ? "node is missing"
                : `node lookup failed: ${payload.val}`);
        this.name = "DomNodeError";
        this.code = payload.tag;
        this.reason = reason;
    }
}
export class StateConversionError extends TypeError {
    path;
    constructor(path, message) {
        super(`${path}: ${message}`);
        this.name = "StateConversionError";
        this.path = path;
    }
}
export class BrowserDisposedError extends Error {
    constructor(what) {
        super(`${what} is disposed`);
        this.name = "BrowserDisposedError";
    }
}
const nativeDispose = Symbol.dispose;
export const resourceDispose = (nativeDispose ??
    Symbol.for("dispose"));
//# sourceMappingURL=types.js.map