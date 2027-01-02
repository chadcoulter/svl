import type { FetchOutcome, FetchRequest, RawEngine } from "./types.js";
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export interface Transport {
    exchange(request: FetchRequest, signal: AbortSignal): Promise<FetchOutcome>;
}
export interface HopInfo {
    request: FetchRequest;
    startedAtMs: number;
}
export interface HopSettledInfo {
    request: FetchRequest;
    outcome: FetchOutcome;
    durationMs: number;
}
export interface FetchTransportOptions {
    fetch: FetchLike;
    maxBodyBytes?: number;
    stripCloudflareHeaders?: boolean;
    extraRequestHeadersToStrip?: readonly string[];
    onHopStart?: (info: HopInfo) => void;
    onHopSettled?: (info: HopSettledInfo) => void;
    validateUrl?: (url: URL) => boolean | void;
}
export interface ProxyTransportOptions {
    endpoint: string | URL;
    fetch: FetchLike;
    headers?: Record<string, string>;
    maxBodyBytes?: number;
    onHopStart?: (info: HopInfo) => void;
    onHopSettled?: (info: HopSettledInfo) => void;
    validateUrl?: (url: URL) => boolean | void;
}
export interface HostBridgeOptions {
    transport: Transport;
    onWake?: (owner: bigint) => void;
    onError?: (error: unknown) => void;
}
export declare function createFetchTransport(options: FetchTransportOptions): Transport;
export declare function createProxyTransport(options: ProxyTransportOptions): Transport;
export declare class HostBridge {
    #private;
    constructor(options: HostBridgeOptions);
    bind(engine: RawEngine): void;
    readonly startFetch: (request: FetchRequest) => boolean;
    readonly cancelFetch: (id: bigint) => void;
    readonly cancelOwner: (owner: bigint) => void;
    readonly cancelAll: () => void;
    inFlightFor(owner: bigint): number;
    get inFlightCount(): number;
}
//# sourceMappingURL=transport.d.ts.map