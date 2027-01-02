import { createProxyTransport } from "./transport.js";
import type { FetchLike, ProxyTransportOptions } from "./transport.js";
import type { CoreModuleLoader } from "./types.js";
import type { MinimalWasiOptions, WasiImports } from "./wasi.js";
export { createProxyTransport };
export type { ProxyTransportOptions };
export interface BrowserModuleOptions {
    url: string | URL;
    fetch: FetchLike;
}
export interface BrowserModuleLoaderOptions {
    baseUrl: string | URL;
    fetch: FetchLike;
}
export declare function loadBrowserWasmModule(options: BrowserModuleOptions): Promise<WebAssembly.Module>;
export declare function createBrowserModuleLoader(options: BrowserModuleLoaderOptions): CoreModuleLoader;
export declare function createBrowserWasi(options?: MinimalWasiOptions): WasiImports;
//# sourceMappingURL=browser.d.ts.map