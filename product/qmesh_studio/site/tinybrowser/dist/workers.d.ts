import { TinyBrowser } from "./driver.js";
import type { TinyBrowserOptions } from "./driver.js";
import type { FetchLike, FetchTransportOptions, Transport } from "./transport.js";
import type { CoreModuleLoader } from "./types.js";
import type { MinimalWasiOptions, WasiImports } from "./wasi.js";
export declare const CORE_MODULE_NAMES: {
    readonly core: "tinybrowser.core.wasm";
    readonly core2: "tinybrowser.core2.wasm";
    readonly core3: "tinybrowser.core3.wasm";
};
export declare const CORE_MODULE_NAME: "tinybrowser.core.wasm";
export interface WorkersModules {
    core: WebAssembly.Module;
    core2: WebAssembly.Module;
    core3: WebAssembly.Module;
}
export declare function createWorkersModules(modules: WorkersModules): Record<string, WebAssembly.Module>;
export declare function createWorkersWasi(options?: MinimalWasiOptions): WasiImports;
export interface WorkersTransportOptions extends Omit<FetchTransportOptions, "fetch"> {
    fetch: FetchLike;
}
export declare function createWorkersTransport(options: WorkersTransportOptions): Transport;
export declare function createWorkersModuleLoader(coreModule: WebAssembly.Module, auxModules?: Readonly<Record<string, WebAssembly.Module>>): CoreModuleLoader;
export type WorkersModuleSource = {
    coreModule: WebAssembly.Module;
    auxModules?: Readonly<Record<string, WebAssembly.Module>>;
} | {
    modules: Readonly<Record<string, WebAssembly.Module>>;
} | {
    module: CoreModuleLoader;
};
export type WorkersBrowserOptions = WorkersModuleSource & Omit<TinyBrowserOptions, "module">;
export declare function instantiateWorkers(options: WorkersBrowserOptions): Promise<TinyBrowser>;
//# sourceMappingURL=workers.d.ts.map