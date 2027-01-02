import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createFetchTransport } from "./transport.js";
import { createMinimalWasi } from "./wasi.js";
export async function loadNodeWasmModule(source) {
    const path = toFilePath(source);
    return WebAssembly.compile(await readFile(path));
}
export function createNodeModuleLoader(coreWasmPath) {
    const directory = dirname(toFilePath(coreWasmPath));
    return (name) => loadNodeWasmModule(join(directory, name));
}
function toFilePath(source) {
    if (source instanceof URL)
        return fileURLToPath(source);
    if (source.startsWith("file:"))
        return fileURLToPath(source);
    return source;
}
export function createNodeWasi(options = {}) {
    return createMinimalWasi({
        onStdout: (text) => {
            process.stdout.write(text);
        },
        onStderr: (text) => {
            process.stderr.write(text);
        },
        ...options,
    });
}
export function createNodeTransport(options = {}) {
    const { fetch: fetchImpl, ...rest } = options;
    const selected = fetchImpl ?? globalThis.fetch;
    if (typeof selected !== "function") {
        throw new TypeError("createNodeTransport requires options.fetch or a global fetch");
    }
    return createFetchTransport({ ...rest, fetch: selected });
}
export { serveCdp } from "./serve-cdp.js";
export { serveWebDriver } from "./serve-webdriver.js";
//# sourceMappingURL=node.js.map