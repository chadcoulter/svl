import { createProxyTransport } from "./transport.js";
import { createMinimalWasi } from "./wasi.js";
export { createProxyTransport };
export async function loadBrowserWasmModule(options) {
    const url = options.url instanceof URL ? options.url.href : options.url;
    const response = await options.fetch(url);
    if (!response.ok) {
        throw new Error(`failed to load Wasm module from ${url}: HTTP ${response.status}`);
    }
    return WebAssembly.compile(await response.arrayBuffer());
}
export function createBrowserModuleLoader(options) {
    const base = options.baseUrl instanceof URL
        ? options.baseUrl
        : new URL(options.baseUrl);
    return (name) => loadBrowserWasmModule({
        url: new URL(name, base),
        fetch: options.fetch,
    });
}
export function createBrowserWasi(options = {}) {
    return createMinimalWasi({
        monotonicNs: () => BigInt(Math.floor(performance.now() * 1e6)),
        ...options,
    });
}
//# sourceMappingURL=browser.js.map