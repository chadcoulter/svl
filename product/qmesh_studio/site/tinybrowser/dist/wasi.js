export class WasiExitError extends Error {
    code;
    constructor(code) {
        super(`WASI process exited with code ${code}`);
        this.name = "WasiExitError";
        this.code = code;
    }
}
class WasiPollable {
    block() { }
    ready() {
        return true;
    }
    [Symbol.dispose]() { }
}
class WasiInputStream {
    read(_len) {
        throw { tag: "closed" };
    }
    blockingRead(_len) {
        throw { tag: "closed" };
    }
    skip(_len) {
        throw { tag: "closed" };
    }
    blockingSkip(_len) {
        throw { tag: "closed" };
    }
    subscribe() {
        return new WasiPollable();
    }
    [Symbol.dispose]() { }
}
class WasiOutputStream {
    #writeText;
    #decoder = new TextDecoder();
    #permit = 0n;
    constructor(writeText) {
        this.#writeText = writeText;
    }
    checkWrite() {
        this.#permit = 1000000n;
        return this.#permit;
    }
    write(contents) {
        const length = BigInt(contents.byteLength);
        if (length > this.#permit) {
            throw new RangeError("stream write exceeds the permit from checkWrite");
        }
        this.#permit -= length;
        const text = this.#decoder.decode(contents, { stream: true });
        if (text.length > 0)
            this.#writeText(text);
    }
    blockingWriteAndFlush(contents) {
        this.write(contents);
        this.blockingFlush();
    }
    flush() {
        this.#permit = 0n;
        const text = this.#decoder.decode();
        if (text.length > 0)
            this.#writeText(text);
    }
    blockingFlush() {
        this.flush();
    }
    subscribe() {
        return new WasiPollable();
    }
    [Symbol.dispose]() {
        this.flush();
    }
}
class WasiError extends Error {
    constructor(message) {
        super(message);
        this.name = "WasiError";
    }
    toDebugString() {
        return this.message;
    }
}
class WasiDescriptor {
    [Symbol.dispose]() { }
}
class WasiTerminalInput {
    [Symbol.dispose]() { }
}
class WasiTerminalOutput {
    [Symbol.dispose]() { }
}
function requireNowMs(read) {
    const ms = read();
    if (!Number.isFinite(ms) || ms < 0) {
        throw new RangeError("nowMs must return non-negative finite Unix milliseconds");
    }
    return ms;
}
function requireMonotonicNs(read) {
    const ns = read();
    if (ns < 0n) {
        throw new RangeError("monotonicNs must return non-negative nanoseconds");
    }
    return ns;
}
function lengthToNumber(length) {
    if (length < 0n || length > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new RangeError("WASI length does not fit a JavaScript allocation");
    }
    return Number(length);
}
function defaultMonotonicNs() {
    const ms = typeof performance === "undefined" ? Date.now() : performance.now();
    return BigInt(Math.floor(ms * 1e6));
}
function defaultGetRandomValues(bytes) {
    crypto.getRandomValues(bytes);
}
export function createMinimalWasi(options = {}) {
    const readNowMs = options.nowMs ?? Date.now;
    const readMonotonicNs = options.monotonicNs ?? defaultMonotonicNs;
    const getRandomValues = options.getRandomValues ?? defaultGetRandomValues;
    const onStdout = options.onStdout ?? (() => { });
    const onStderr = options.onStderr ?? (() => { });
    const onExit = options.onExit;
    const environment = { ...(options.environment ?? {}) };
    const argumentsList = [...(options.arguments ?? [])];
    const initialCwd = options.initialCwd ?? "/";
    const stdout = new WasiOutputStream(onStdout);
    const stderr = new WasiOutputStream(onStderr);
    const stdin = new WasiInputStream();
    const exit = (status) => {
        const code = status.tag === "ok" ? 0 : 1;
        if (onExit !== undefined)
            onExit(code);
        throw new WasiExitError(code);
    };
    const exitWithCode = (statusCode) => {
        if (onExit !== undefined)
            onExit(statusCode);
        throw new WasiExitError(statusCode);
    };
    const getRandomU64 = () => {
        const bytes = new Uint8Array(8);
        getRandomValues(bytes);
        return new DataView(bytes.buffer).getBigUint64(0, true);
    };
    return {
        "wasi:cli/environment": {
            getEnvironment: () => Object.entries(environment),
            getArguments: () => [...argumentsList],
            initialCwd: () => initialCwd,
        },
        "wasi:cli/exit": { exit, exitWithCode },
        "wasi:cli/stderr": { getStderr: () => stderr },
        "wasi:cli/stdin": { getStdin: () => stdin },
        "wasi:cli/stdout": { getStdout: () => stdout },
        "wasi:cli/terminal-input": { TerminalInput: WasiTerminalInput },
        "wasi:cli/terminal-output": { TerminalOutput: WasiTerminalOutput },
        "wasi:cli/terminal-stderr": { getTerminalStderr: () => undefined },
        "wasi:cli/terminal-stdin": { getTerminalStdin: () => undefined },
        "wasi:cli/terminal-stdout": { getTerminalStdout: () => undefined },
        "wasi:clocks/monotonic-clock": {
            now: () => requireMonotonicNs(readMonotonicNs),
            resolution: () => 1000000n,
            subscribeInstant: () => new WasiPollable(),
            subscribeDuration: () => new WasiPollable(),
        },
        "wasi:clocks/wall-clock": {
            now: () => {
                const ms = requireNowMs(readNowMs);
                return {
                    seconds: BigInt(Math.floor(ms / 1_000)),
                    nanoseconds: Math.floor(ms % 1_000) * 1_000_000,
                };
            },
            resolution: () => ({ seconds: 0n, nanoseconds: 1_000_000 }),
        },
        "wasi:filesystem/preopens": {
            getDirectories: () => [],
        },
        "wasi:filesystem/types": { Descriptor: WasiDescriptor },
        "wasi:io/error": { Error: WasiError },
        "wasi:io/poll": {
            Pollable: WasiPollable,
            poll: (pollables) => Uint32Array.from(pollables, (_pollable, index) => index),
        },
        "wasi:io/streams": {
            InputStream: WasiInputStream,
            OutputStream: WasiOutputStream,
        },
        "wasi:random/insecure-seed": {
            insecureSeed: () => {
                const bytes = new Uint8Array(16);
                getRandomValues(bytes);
                const view = new DataView(bytes.buffer);
                return [view.getBigUint64(0, true), view.getBigUint64(8, true)];
            },
        },
        "wasi:random/random": {
            getRandomBytes: (length) => {
                const bytes = new Uint8Array(lengthToNumber(length));
                getRandomValues(bytes);
                return bytes;
            },
            getRandomU64,
        },
    };
}
export const WASI_IMPORT_NAMES = [
    "wasi:cli/environment",
    "wasi:cli/exit",
    "wasi:cli/stderr",
    "wasi:cli/stdin",
    "wasi:cli/stdout",
    "wasi:cli/terminal-input",
    "wasi:cli/terminal-output",
    "wasi:cli/terminal-stderr",
    "wasi:cli/terminal-stdin",
    "wasi:cli/terminal-stdout",
    "wasi:clocks/monotonic-clock",
    "wasi:clocks/wall-clock",
    "wasi:filesystem/preopens",
    "wasi:filesystem/types",
    "wasi:io/error",
    "wasi:io/poll",
    "wasi:io/streams",
    "wasi:random/insecure-seed",
    "wasi:random/random",
];
//# sourceMappingURL=wasi.js.map