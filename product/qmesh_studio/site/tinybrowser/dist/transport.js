import { decodeHopFrame, encodeBase64 } from "./hop-wire.js";
const STRIPPED_REQUEST_HEADERS = new Set([
    "host",
    "connection",
    "content-length",
    "transfer-encoding",
    "keep-alive",
    "upgrade",
]);
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const FETCH_ERRORS = new Set([
    "dns",
    "connect",
    "tls",
    "timeout",
    "limit",
    "queue-full",
    "cancelled",
]);
function nowMs() {
    return typeof performance === "undefined" ? Date.now() : performance.now();
}
function startDeadline(timeoutMs, parent) {
    const controller = new AbortController();
    let timedOut = false;
    let timer;
    if (timeoutMs !== undefined) {
        const milliseconds = Number(timeoutMs);
        if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
            timedOut = true;
            controller.abort();
        }
        else if (milliseconds <= MAX_TIMER_DELAY_MS) {
            timer = setTimeout(() => {
                timedOut = true;
                controller.abort();
            }, milliseconds);
        }
    }
    const onAbort = () => {
        controller.abort();
    };
    if (parent.aborted) {
        controller.abort();
    }
    else {
        parent.addEventListener("abort", onAbort, { once: true });
    }
    return {
        signal: controller.signal,
        timedOut: () => timedOut,
        dispose: () => {
            if (timer !== undefined)
                clearTimeout(timer);
            parent.removeEventListener("abort", onAbort);
        },
    };
}
function bodyLimit(requestLimit, optionLimit) {
    const requestValue = requestLimit > BigInt(Number.MAX_SAFE_INTEGER)
        ? Number.POSITIVE_INFINITY
        : Number(requestLimit);
    return optionLimit === undefined
        ? requestValue
        : Math.min(requestValue, optionLimit);
}
function shouldStripHeader(name, extraHeaders, stripCloudflareHeaders) {
    const lower = name.toLowerCase();
    if (STRIPPED_REQUEST_HEADERS.has(lower))
        return true;
    if (stripCloudflareHeaders && lower.startsWith("cf-"))
        return true;
    return extraHeaders.has(lower);
}
function responseIsHttp2(response) {
    const version = Reflect.get(response, "httpVersion");
    return typeof version === "string" && version.startsWith("2");
}
async function readBoundedBody(response, limit) {
    if (response.body === null)
        return new Uint8Array(0);
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            if (value === undefined)
                continue;
            total += value.byteLength;
            if (total > limit) {
                await reader.cancel().catch(() => undefined);
                return null;
            }
            chunks.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return body;
}
function errorText(error) {
    if (error instanceof Error) {
        const code = Reflect.get(error, "code");
        const cause = error.cause === undefined ? "" : errorText(error.cause);
        return `${error.name} ${error.message} ${String(code ?? "")} ${cause}`;
    }
    return String(error);
}
function classifyError(error) {
    const text = errorText(error).toLowerCase();
    if (text.includes("abort") &&
        !text.includes("timeout")) {
        return "cancelled";
    }
    if (text.includes("timeout") || text.includes("timed out"))
        return "timeout";
    if (text.includes("dns") ||
        text.includes("enotfound") ||
        text.includes("eai_again") ||
        text.includes("getaddrinfo") ||
        text.includes("name resolution") ||
        text.includes("resolve")) {
        return "dns";
    }
    if (text.includes("tls") ||
        text.includes("ssl") ||
        text.includes("certificate") ||
        text.includes("cert_") ||
        text.includes("handshake") ||
        text.includes("self signed") ||
        text.includes("unable to verify")) {
        return "tls";
    }
    return "connect";
}
function classifyFetchFailure(error, timedOut, cancelled) {
    if (timedOut)
        return "timeout";
    if (cancelled)
        return "cancelled";
    return classifyError(error);
}
function isReplayableRequest(request) {
    if (request.body !== undefined)
        return false;
    const method = request.method.toUpperCase();
    return (method === "GET" ||
        method === "HEAD" ||
        method === "OPTIONS" ||
        method === "TRACE");
}
function isStaleConnectionError(error) {
    const text = errorText(error).toLowerCase();
    return text.includes("und_err_socket") || text.includes("other side closed");
}
async function fetchWithStaleConnectionRetry(fetchImpl, url, init, request) {
    try {
        return await fetchImpl(url, init);
    }
    catch (error) {
        if (!isReplayableRequest(request) || !isStaleConnectionError(error)) {
            throw error;
        }
        return await fetchImpl(url, init);
    }
}
function failure(error) {
    return { tag: "err", val: error };
}
function parseHttpUrl(value) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        return null;
    }
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
}
function responseHeaders(response) {
    const headers = [];
    const canReadSetCookie = typeof response.headers.getSetCookie === "function";
    for (const [name, value] of response.headers) {
        const lower = name.toLowerCase();
        if (lower === "content-encoding" || lower === "content-length")
            continue;
        if (lower === "set-cookie" && canReadSetCookie)
            continue;
        headers.push({ name, value });
    }
    if (canReadSetCookie) {
        for (const value of response.headers.getSetCookie()) {
            headers.push({ name: "set-cookie", value });
        }
    }
    return headers;
}
function isFetchError(value) {
    return FETCH_ERRORS.has(value);
}
function normalizeMaxBodyBytes(value, factory) {
    if (value === undefined)
        return undefined;
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new RangeError(`${factory} maxBodyBytes must be a safe integer >= 0`);
    }
    return value;
}
async function observeExchange(request, hooks, run) {
    const startedAtMs = nowMs();
    if (hooks.onHopStart !== undefined) {
        hooks.onHopStart({ request, startedAtMs });
    }
    const outcome = await run();
    if (hooks.onHopSettled !== undefined) {
        hooks.onHopSettled({
            request,
            outcome,
            durationMs: nowMs() - startedAtMs,
        });
    }
    return outcome;
}
export function createFetchTransport(options) {
    if (typeof options.fetch !== "function") {
        throw new TypeError("createFetchTransport requires options.fetch");
    }
    const maxBodyBytes = normalizeMaxBodyBytes(options.maxBodyBytes, "createFetchTransport");
    const extraHeaders = new Set((options.extraRequestHeadersToStrip ?? []).map((header) => header.toLowerCase()));
    const stripCloudflareHeaders = options.stripCloudflareHeaders === true;
    return {
        exchange: (request, signal) => observeExchange(request, options, async () => {
            const url = parseHttpUrl(request.url);
            if (url === null)
                return failure("connect");
            if (options.validateUrl !== undefined) {
                try {
                    if (options.validateUrl(url) === false)
                        return failure("connect");
                }
                catch {
                    return failure("connect");
                }
            }
            const deadline = startDeadline(request.timeoutMs, signal);
            try {
                const headers = new Headers();
                for (const header of request.headers) {
                    if (shouldStripHeader(header.name, extraHeaders, stripCloudflareHeaders)) {
                        continue;
                    }
                    try {
                        headers.append(header.name, header.value);
                    }
                    catch {
                        return failure("connect");
                    }
                }
                const init = {
                    method: request.method,
                    headers,
                    redirect: "manual",
                    cache: "no-store",
                    signal: deadline.signal,
                };
                if (request.body !== undefined) {
                    init.body = request.body.slice();
                }
                const response = await fetchWithStaleConnectionRetry(options.fetch, url.href, init, request);
                const body = await readBoundedBody(response, bodyLimit(request.maxBodyBytes, maxBodyBytes));
                if (body === null)
                    return failure("limit");
                return {
                    tag: "ok",
                    val: {
                        status: response.status,
                        http2: responseIsHttp2(response),
                        headers: responseHeaders(response),
                        body,
                    },
                };
            }
            catch (error) {
                return failure(classifyFetchFailure(error, deadline.timedOut(), signal.aborted));
            }
            finally {
                deadline.dispose();
            }
        }),
    };
}
export function createProxyTransport(options) {
    if (typeof options.fetch !== "function") {
        throw new TypeError("createProxyTransport requires options.fetch");
    }
    const endpoint = options.endpoint instanceof URL
        ? options.endpoint.href
        : options.endpoint;
    if (endpoint.length === 0) {
        throw new TypeError("createProxyTransport requires a non-empty endpoint");
    }
    const maxBodyBytes = normalizeMaxBodyBytes(options.maxBodyBytes, "createProxyTransport");
    return {
        exchange: (request, signal) => observeExchange(request, options, async () => {
            const url = parseHttpUrl(request.url);
            if (url === null)
                return failure("connect");
            if (options.validateUrl !== undefined) {
                try {
                    if (options.validateUrl(url) === false)
                        return failure("connect");
                }
                catch {
                    return failure("connect");
                }
            }
            const deadline = startDeadline(request.timeoutMs, signal);
            try {
                const headers = new Headers({ "content-type": "application/json" });
                if (options.headers !== undefined) {
                    for (const [name, value] of Object.entries(options.headers)) {
                        headers.set(name, value);
                    }
                }
                const response = await options.fetch(endpoint, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({
                        method: request.method,
                        url: request.url,
                        headers: request.headers.map(({ name, value }) => [name, value]),
                        body: request.body === undefined
                            ? null
                            : encodeBase64(request.body),
                        timeoutMs: request.timeoutMs === undefined
                            ? null
                            : Number(request.timeoutMs),
                        maxBodyBytes: Number(request.maxBodyBytes),
                    }),
                    redirect: "manual",
                    cache: "no-store",
                    signal: deadline.signal,
                });
                if (!response.ok)
                    return failure("connect");
                const contentType = response.headers.get("content-type") ?? "";
                if (!contentType.toLowerCase().startsWith("application/octet-stream")) {
                    return failure("connect");
                }
                const frame = decodeHopFrame(new Uint8Array(await response.arrayBuffer()));
                if (frame === null)
                    return failure("connect");
                if ("error" in frame.metadata) {
                    return failure(isFetchError(frame.metadata.error)
                        ? frame.metadata.error
                        : "connect");
                }
                if (frame.body.byteLength >
                    bodyLimit(request.maxBodyBytes, maxBodyBytes)) {
                    return failure("limit");
                }
                return {
                    tag: "ok",
                    val: {
                        status: frame.metadata.status,
                        http2: frame.metadata.http2,
                        headers: frame.metadata.headers.map(([name, value]) => ({
                            name,
                            value,
                        })),
                        body: frame.body,
                    },
                };
            }
            catch {
                if (deadline.timedOut())
                    return failure("timeout");
                if (signal.aborted)
                    return failure("cancelled");
                return failure("connect");
            }
            finally {
                deadline.dispose();
            }
        }),
    };
}
export class HostBridge {
    #transport;
    #onWake;
    #onError;
    #exchanges = new Map();
    #inFlight = new Map();
    #engine;
    constructor(options) {
        this.#transport = options.transport;
        this.#onWake = options.onWake;
        this.#onError =
            options.onError ??
                ((error) => {
                    console.error(error);
                });
    }
    bind(engine) {
        if (this.#engine !== undefined) {
            throw new Error("HostBridge is already bound to an engine");
        }
        this.#engine = engine;
    }
    startFetch = (request) => {
        if (this.#engine === undefined)
            return false;
        if (this.#exchanges.has(request.id))
            return false;
        const controller = new AbortController();
        this.#exchanges.set(request.id, {
            owner: request.owner,
            controller,
        });
        this.#inFlight.set(request.owner, this.inFlightFor(request.owner) + 1);
        void this.#run(request, controller);
        return true;
    };
    cancelFetch = (id) => {
        const exchange = this.#exchanges.get(id);
        if (exchange === undefined)
            return;
        this.#exchanges.delete(id);
        this.#decrement(exchange.owner);
        exchange.controller.abort();
    };
    cancelOwner = (owner) => {
        for (const [id, exchange] of [...this.#exchanges]) {
            if (exchange.owner === owner)
                this.cancelFetch(id);
        }
    };
    cancelAll = () => {
        for (const id of [...this.#exchanges.keys()]) {
            this.cancelFetch(id);
        }
    };
    inFlightFor(owner) {
        return this.#inFlight.get(owner) ?? 0;
    }
    get inFlightCount() {
        return this.#exchanges.size;
    }
    async #run(request, controller) {
        let outcome;
        try {
            outcome = await this.#transport.exchange(request, controller.signal);
        }
        catch (error) {
            if (controller.signal.aborted) {
                outcome = failure("cancelled");
            }
            else {
                this.#onError(error);
                outcome = failure("connect");
            }
        }
        this.#settle(request, outcome);
    }
    #settle(request, outcome) {
        const exchange = this.#exchanges.get(request.id);
        if (exchange === undefined)
            return;
        this.#exchanges.delete(request.id);
        this.#decrement(exchange.owner);
        const engine = this.#engine;
        if (engine === undefined) {
            this.#onError(new Error("fetch settled before HostBridge.bind"));
            return;
        }
        let accepted;
        try {
            accepted = engine.completeFetch(request.id, outcome);
        }
        catch (error) {
            this.#onError(error);
            return;
        }
        if (accepted && this.#onWake !== undefined) {
            this.#onWake(exchange.owner);
        }
    }
    #decrement(owner) {
        const remaining = this.inFlightFor(owner) - 1;
        if (remaining > 0) {
            this.#inFlight.set(owner, remaining);
        }
        else {
            this.#inFlight.delete(owner);
        }
    }
}
//# sourceMappingURL=transport.js.map