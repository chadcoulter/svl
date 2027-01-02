export { createMinimalWasi, WASI_IMPORT_NAMES, WasiExitError, } from "./wasi.js";
export const coreWasmUrl = new URL("./wasm/tinybrowser.core.wasm", import.meta.url);
export const componentWasmUrl = new URL("./wasm/tinybrowser.component.wasm", import.meta.url);
//# sourceMappingURL=wasi-entry.js.map