import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
export declare const DEFAULT_HOSTNAME = "127.0.0.1";
export declare const DEFAULT_MAX_BODY_BYTES: number;
export declare const DEFAULT_MAX_FRAME_BYTES: number;
export declare const DEFAULT_MAX_MESSAGE_BYTES: number;
export interface ServeProtocolOptions {
    readonly hostname?: string;
    readonly port?: number;
    readonly maxBodyBytes?: number;
    readonly maxFrameBytes?: number;
    readonly maxMessageBytes?: number;
}
export interface ResolvedServeOptions {
    readonly hostname: string;
    readonly port: number;
    readonly maxBodyBytes: number;
    readonly maxFrameBytes: number;
    readonly maxMessageBytes: number;
}
export declare function resolveServeOptions(options?: ServeProtocolOptions): ResolvedServeOptions;
export declare function formatAuthority(host: string, port: number): string;
export declare function requestPath(request: IncomingMessage): string;
export declare function normalizeRoutePath(path: string): string;
export declare function requestAuthority(request: IncomingMessage): string | undefined;
export declare function isLoopbackAuthority(authority: string): boolean;
export interface ProtocolRejection {
    readonly status: 403;
    readonly message: string;
}
export declare function checkProtocolRequest(request: IncomingMessage): ProtocolRejection | null;
export declare function isJsonContentType(request: IncomingMessage): boolean;
export declare function sendText(response: ServerResponse, status: number, message: string, headers?: Readonly<Record<string, string>>): void;
export declare function sendJson(response: ServerResponse, status: number, value: unknown, headers?: Readonly<Record<string, string>>): void;
export declare function sendMethodNotAllowed(response: ServerResponse, allow: string): void;
export type BodyRead = {
    readonly tag: "ok";
    readonly body: string;
} | {
    readonly tag: "too-large";
} | {
    readonly tag: "error";
};
export declare function readRequestBody(request: IncomingMessage, limit: number): Promise<BodyRead>;
export declare function webSocketAccept(key: string): string;
export interface UpgradeRejection {
    readonly status: 400 | 405 | 426;
    readonly message: string;
    readonly headers: Readonly<Record<string, string>>;
}
export type UpgradeValidation = {
    readonly tag: "ok";
    readonly key: string;
} | {
    readonly tag: "rejected";
    readonly rejection: UpgradeRejection;
};
export declare function validateUpgrade(request: IncomingMessage): UpgradeValidation;
export declare function switchingProtocols(accept: string): string;
export declare function refuseSocket(socket: Socket, status: number, contentType: string, body: string, headers?: Readonly<Record<string, string>>): void;
export declare function refuseTextSocket(socket: Socket, status: number, message: string, headers?: Readonly<Record<string, string>>): void;
export declare function refuseJsonSocket(socket: Socket, status: number, value: unknown, headers?: Readonly<Record<string, string>>): void;
export declare function refuseUpgrade(socket: Socket, rejection: UpgradeRejection): void;
export interface WebSocketPeerOptions {
    readonly maxFrameBytes: number;
    readonly maxMessageBytes: number;
}
export interface WebSocketPeerHandlers {
    readonly onText: (text: string) => void;
    readonly onClose: () => void;
}
export declare class WebSocketPeer {
    #private;
    constructor(socket: Socket, options: WebSocketPeerOptions, handlers: WebSocketPeerHandlers);
    feed(chunk: Buffer): void;
    sendText(text: string): void;
    sendClose(code?: number, reason?: string): void;
    terminate(): void;
}
//# sourceMappingURL=node-protocol.d.ts.map