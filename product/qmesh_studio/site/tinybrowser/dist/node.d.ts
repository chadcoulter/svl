import type { FetchLike, FetchTransportOptions, Transport } from "./transport.js";
import type { CoreModuleLoader } from "./types.js";
import type { MinimalWasiOptions, WasiImports } from "./wasi.js";
export declare function loadNodeWasmModule(source: string | URL): Promise<WebAssembly.Module>;
export declare function createNodeModuleLoader(coreWasmPath: string | URL): CoreModuleLoader;
export declare function createNodeWasi(options?: MinimalWasiOptions): WasiImports;
export interface NodeTransportOptions extends Omit<FetchTransportOptions, "fetch"> {
    fetch?: FetchLike;
}
export declare function createNodeTransport(options?: NodeTransportOptions): Transport;
export { serveCdp } from "./serve-cdp.ts";
export type { CdpCoreAdapter, CdpOutboundMessage, CdpServeTarget, CdpServerHandle, } from "./serve-cdp.ts";
export { serveWebDriver } from "./serve-webdriver.ts";
export type { WebDriverBidiClose, WebDriverBidiOutbound, WebDriverCoreAdapter, WebDriverHttpOutbound, WebDriverHttpPending, WebDriverHttpReply, WebDriverHttpResult, WebDriverOutbound, WebDriverServeTarget, WebDriverServerHandle, } from "./serve-webdriver.ts";
export type { BodyRead, ProtocolRejection, ResolvedServeOptions, ServeProtocolOptions, UpgradeRejection, UpgradeValidation, WebSocketPeerHandlers, WebSocketPeerOptions, } from "./node-protocol.ts";
//# sourceMappingURL=node.d.ts.map