// https://w3c.github.io/webdriver/#protocol
// https://w3c.github.io/webdriver-bidi/#transport
import { createServer } from "node:http";
import { WebSocketPeer, checkProtocolRequest, formatAuthority, isJsonContentType, readRequestBody, refuseJsonSocket, refuseTextSocket, refuseUpgrade, requestPath, resolveServeOptions, sendJson, sendText, switchingProtocols, validateUpgrade, webSocketAccept, } from "./node-protocol.js";
function matchBidiRoute(path) {
    const segments = path.split("/").filter((segment) => segment.length > 0);
    if (segments.length === 1 && segments[0] === "session") {
        return { tag: "bidi", sessionId: undefined };
    }
    if (segments.length === 2 &&
        segments[0] === "session" &&
        segments[1] !== undefined) {
        return { tag: "bidi", sessionId: segments[1] };
    }
    return { tag: "missing" };
}
function isBodyMethod(method) {
    return method === "POST" || method === "PUT" || method === "PATCH";
}
const NO_CACHE = {
    "Cache-Control": "no-cache",
};
export async function serveWebDriver(target, options = {}) {
    const resolved = resolveServeOptions(options);
    const peerOptions = {
        maxFrameBytes: resolved.maxFrameBytes,
        maxMessageBytes: resolved.maxMessageBytes,
    };
    const peers = new Map();
    const sockets = new Set();
    const pending = new Map();
    let timer = null;
    let closing = false;
    let closePromise = null;
    let unsubscribe;
    const server = createServer();
    await new Promise((resolve, reject) => {
        const onError = (error) => {
            server.close();
            reject(error);
        };
        server.once("error", onError);
        server.listen(resolved.port, resolved.hostname, () => {
            server.off("error", onError);
            resolve();
        });
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
        await new Promise((resolve) => {
            server.close(() => resolve());
        });
        throw new Error("serveWebDriver failed to read the bound address");
    }
    const bound = address;
    const authority = formatAuthority(bound.address, bound.port);
    let core;
    try {
        core =
            "handleHttp" in target
                ? target
                : target.createWebDriverAdapter(`ws://${authority}`);
    }
    catch (error) {
        await new Promise((resolve) => {
            server.close(() => resolve());
        });
        throw error;
    }
    const flush = () => {
        for (const message of core.takeOutbound()) {
            if (message.tag === "http") {
                const response = pending.get(message.requestId);
                if (response !== undefined) {
                    pending.delete(message.requestId);
                    if (!response.writableEnded && !response.destroyed) {
                        sendJson(response, message.status, message.body, NO_CACHE);
                    }
                }
                continue;
            }
            if (message.tag === "bidi-close") {
                const peer = peers.get(message.connectionId);
                if (peer !== undefined) {
                    peers.delete(message.connectionId);
                    peer.sendClose(1000);
                }
                continue;
            }
            peers.get(message.connectionId)?.sendText(message.text);
        }
    };
    const close = () => {
        if (closePromise !== null)
            return closePromise;
        closing = true;
        void unsubscribe?.();
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        for (const peer of peers.values())
            peer.terminate();
        peers.clear();
        for (const socket of sockets)
            socket.destroy();
        sockets.clear();
        for (const response of pending.values())
            response.destroy();
        pending.clear();
        core.dispose?.();
        closePromise = new Promise((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
        });
        return closePromise;
    };
    const schedule = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        if (closing)
            return;
        const deadline = core.nextDeadline();
        if (deadline === null || !Number.isFinite(deadline))
            return;
        const delay = Math.max(0, Math.min(Math.trunc(deadline), 2_147_483_647));
        timer = setTimeout(() => {
            timer = null;
            pump();
        }, delay);
        timer.unref();
    };
    const pump = () => {
        if (closing)
            return;
        core.step();
        flush();
        schedule();
        if (core.shutdownRequested())
            void close();
    };
    unsubscribe = core.onWake?.(pump);
    const openPeer = (socket, head, connectionId) => {
        const peer = new WebSocketPeer(socket, peerOptions, {
            onText: (text) => {
                if (closing)
                    return;
                core.handleBidi(connectionId, text);
                pump();
            },
            onClose: () => {
                peers.delete(connectionId);
                if (!closing)
                    core.closeBidi(connectionId);
                schedule();
            },
        });
        peers.set(connectionId, peer);
        pump();
        peer.feed(head);
    };
    const upgradeBidi = (request, socket, head, route) => {
        if (route.sessionId !== undefined &&
            !core.hasSession(route.sessionId)) {
            refuseJsonSocket(socket, 404, {
                value: {
                    error: "invalid session id",
                    message: route.sessionId,
                    stacktrace: "",
                },
            }, NO_CACHE);
            return;
        }
        const validation = validateUpgrade(request);
        if (validation.tag === "rejected") {
            refuseUpgrade(socket, validation.rejection);
            return;
        }
        const connectionId = core.openBidi(route.sessionId);
        socket.setNoDelay(true);
        socket.write(switchingProtocols(webSocketAccept(validation.key)), "utf8");
        openPeer(socket, head, connectionId);
    };
    const handleRequest = async (request, response) => {
        if (closing) {
            sendText(response, 503, "server closing", NO_CACHE);
            return;
        }
        const rejection = checkProtocolRequest(request);
        if (rejection !== null) {
            sendText(response, rejection.status, rejection.message, NO_CACHE);
            return;
        }
        const method = request.method ?? "GET";
        if (isBodyMethod(method) &&
            request.headers["content-type"] !== undefined &&
            !isJsonContentType(request)) {
            sendText(response, 415, "Content-Type must be application/json", NO_CACHE);
            return;
        }
        const path = requestPath(request);
        const read = await readRequestBody(request, resolved.maxBodyBytes);
        if (read.tag === "too-large") {
            sendText(response, 413, "request body too large", NO_CACHE);
            return;
        }
        if (read.tag === "error") {
            sendText(response, 400, "invalid request body", NO_CACHE);
            return;
        }
        const body = read.body;
        try {
            const result = core.handleHttp(method, path, body);
            if (result.tag === "reply") {
                sendJson(response, result.status, result.body, NO_CACHE);
            }
            else {
                const requestId = result.requestId;
                pending.set(requestId, response);
                response.once("close", () => {
                    if (pending.get(requestId) === response) {
                        pending.delete(requestId);
                    }
                });
            }
            pump();
        }
        catch {
            if (!response.headersSent) {
                sendJson(response, 500, {
                    value: {
                        error: "unknown error",
                        message: "internal server error",
                        stacktrace: "",
                    },
                }, NO_CACHE);
            }
            else {
                response.destroy();
            }
        }
    };
    server.on("request", (request, response) => {
        handleRequest(request, response).catch(() => {
            if (!response.headersSent) {
                sendJson(response, 500, {
                    value: {
                        error: "unknown error",
                        message: "internal server error",
                        stacktrace: "",
                    },
                }, NO_CACHE);
            }
            else {
                response.destroy();
            }
        });
    });
    server.on("upgrade", (request, rawSocket, head) => {
        const socket = rawSocket;
        sockets.add(socket);
        socket.once("close", () => {
            sockets.delete(socket);
        });
        if (closing) {
            refuseTextSocket(socket, 503, "server closing", NO_CACHE);
            return;
        }
        const rejection = checkProtocolRequest(request);
        if (rejection !== null) {
            refuseTextSocket(socket, rejection.status, rejection.message, NO_CACHE);
            return;
        }
        const route = matchBidiRoute(requestPath(request));
        if (route.tag === "missing") {
            refuseTextSocket(socket, 404, "unknown WebDriver BiDi endpoint", NO_CACHE);
            return;
        }
        try {
            upgradeBidi(request, socket, head, route);
        }
        catch {
            refuseTextSocket(socket, 500, "internal server error", NO_CACHE);
        }
    });
    return {
        url: `http://${authority}`,
        port: bound.port,
        close,
    };
}
//# sourceMappingURL=serve-webdriver.js.map