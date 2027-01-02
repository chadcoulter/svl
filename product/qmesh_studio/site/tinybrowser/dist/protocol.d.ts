export interface CdpOutboundMessage {
    readonly sessionId: string;
    readonly text: string;
}
export interface CdpCoreAdapter {
    openSession(target?: string): string | null;
    closeSession(sessionId: string): void;
    handleMessage(sessionId: string, text: string): void;
    takeOutbound(): readonly CdpOutboundMessage[];
    nextDeadline(): number | null;
    step(): void;
    httpVersion(webSocketHost: string): unknown;
    httpList(webSocketHost: string): readonly unknown[];
    httpProtocol(): unknown;
    onWake?(listener: () => void): () => void;
    dispose?(): void;
}
export interface WebDriverHttpReply {
    readonly tag: "reply";
    readonly status: number;
    readonly body: unknown;
}
export interface WebDriverHttpPending {
    readonly tag: "pending";
    readonly requestId: string;
}
export type WebDriverHttpResult = WebDriverHttpReply | WebDriverHttpPending;
export interface WebDriverHttpOutbound {
    readonly tag: "http";
    readonly requestId: string;
    readonly status: number;
    readonly body: unknown;
}
export interface WebDriverBidiOutbound {
    readonly tag: "bidi";
    readonly connectionId: string;
    readonly text: string;
}
export interface WebDriverBidiClose {
    readonly tag: "bidi-close";
    readonly connectionId: string;
}
export type WebDriverOutbound = WebDriverHttpOutbound | WebDriverBidiOutbound | WebDriverBidiClose;
export interface WebDriverCoreAdapter {
    handleHttp(method: string, path: string, body: string): WebDriverHttpResult;
    handleBidi(connectionId: string, text: string): void;
    openBidi(initialSession?: string): string;
    closeBidi(connectionId: string): void;
    hasSession(sessionId: string): boolean;
    shutdownRequested(): boolean;
    takeOutbound(): readonly WebDriverOutbound[];
    nextDeadline(): number | null;
    step(): void;
    onWake?(listener: () => void): () => void;
    dispose?(): void;
}
export interface WakeSource {
    onWake(listener: () => void): () => void;
}
//# sourceMappingURL=protocol.d.ts.map