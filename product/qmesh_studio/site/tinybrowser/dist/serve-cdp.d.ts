import type { ServeProtocolOptions } from "./node-protocol.ts";
import type { CdpCoreAdapter } from "./protocol.ts";
import type { TinyBrowser } from "./driver.ts";
export type { ServeProtocolOptions, WebSocketPeerOptions, } from "./node-protocol.ts";
export type { CdpCoreAdapter, CdpOutboundMessage } from "./protocol.ts";
export type CdpServeTarget = CdpCoreAdapter | TinyBrowser;
export interface CdpServerHandle {
    readonly url: string;
    readonly wsEndpoint: string;
    readonly port: number;
    close(): Promise<void>;
}
export declare function serveCdp(target: CdpServeTarget, options?: ServeProtocolOptions): Promise<CdpServerHandle>;
//# sourceMappingURL=serve-cdp.d.ts.map