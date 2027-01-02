import type { CdpCoreAdapter, CdpOutboundMessage } from "./protocol.js";
import type { EngineProtocol, RawCdpSession } from "./types.js";
export interface CdpAdapterHost {
    readonly engine: EngineProtocol;
    onWake(listener: () => void): () => void;
}
export declare class CdpSession {
    #private;
    readonly raw: RawCdpSession;
    constructor(raw: RawCdpSession);
    handleMessage(text: string): void;
    takeOutbound(): string[];
    nextDeadline(): bigint | null;
    step(): bigint | null;
    dispose(): void;
    isDisposed(): boolean;
    [Symbol.dispose](): void;
}
export declare class CdpAdapter implements CdpCoreAdapter {
    #private;
    constructor(host: CdpAdapterHost);
    openSession(target?: string): string | null;
    closeSession(sessionId: string): void;
    handleMessage(sessionId: string, text: string): void;
    takeOutbound(): readonly CdpOutboundMessage[];
    nextDeadline(): number | null;
    step(): void;
    httpVersion(webSocketHost: string): unknown;
    httpList(webSocketHost: string): readonly unknown[];
    httpProtocol(): unknown;
    onWake(listener: () => void): () => void;
    dispose(): void;
}
//# sourceMappingURL=cdp.d.ts.map