import type { ServeProtocolOptions } from "./node-protocol.ts";
import type { WebDriverCoreAdapter } from "./protocol.ts";
import type { TinyBrowser } from "./driver.ts";
export type { ServeProtocolOptions, WebSocketPeerOptions, } from "./node-protocol.ts";
export type { WebDriverBidiClose, WebDriverBidiOutbound, WebDriverCoreAdapter, WebDriverHttpOutbound, WebDriverHttpPending, WebDriverHttpReply, WebDriverHttpResult, WebDriverOutbound, } from "./protocol.ts";
export type WebDriverServeTarget = WebDriverCoreAdapter | TinyBrowser;
export interface WebDriverServerHandle {
    readonly url: string;
    readonly port: number;
    close(): Promise<void>;
}
export declare function serveWebDriver(target: WebDriverServeTarget, options?: ServeProtocolOptions): Promise<WebDriverServerHandle>;
//# sourceMappingURL=serve-webdriver.d.ts.map