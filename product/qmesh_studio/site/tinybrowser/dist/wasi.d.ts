export type WasiImports = Record<string, Record<string, unknown>>;
export interface MinimalWasiOptions {
    nowMs?: () => number;
    monotonicNs?: () => bigint;
    getRandomValues?: (bytes: Uint8Array) => void;
    onStdout?: (text: string) => void;
    onStderr?: (text: string) => void;
    onExit?: (code: number) => void;
    environment?: Record<string, string>;
    arguments?: string[];
    initialCwd?: string;
}
export declare class WasiExitError extends Error {
    readonly code: number;
    constructor(code: number);
}
export declare function createMinimalWasi(options?: MinimalWasiOptions): WasiImports;
export declare const WASI_IMPORT_NAMES: readonly ["wasi:cli/environment", "wasi:cli/exit", "wasi:cli/stderr", "wasi:cli/stdin", "wasi:cli/stdout", "wasi:cli/terminal-input", "wasi:cli/terminal-output", "wasi:cli/terminal-stderr", "wasi:cli/terminal-stdin", "wasi:cli/terminal-stdout", "wasi:clocks/monotonic-clock", "wasi:clocks/wall-clock", "wasi:filesystem/preopens", "wasi:filesystem/types", "wasi:io/error", "wasi:io/poll", "wasi:io/streams", "wasi:random/insecure-seed", "wasi:random/random"];
//# sourceMappingURL=wasi.d.ts.map