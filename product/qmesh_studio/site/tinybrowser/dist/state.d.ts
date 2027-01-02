import type { StorageCookie, StorageState, TabState, WitCookie, WitStorageState, WitTabState } from "./types.js";
export declare function encodeDomString(value: string): string;
export declare function decodeDomString(raw: string): string;
export declare function parseStorageState(value: unknown): StorageState;
export declare function parseTabState(value: unknown): TabState;
export declare function cookieToWit(cookie: StorageCookie): WitCookie;
export declare function cookieFromWit(cookie: WitCookie): StorageCookie;
export declare function storageStateToWit(state: StorageState): WitStorageState;
export declare function storageStateFromWit(state: WitStorageState): StorageState;
export declare function tabStateFromWit(state: WitTabState): TabState;
export declare function tabStateToWit(state: TabState): WitTabState;
//# sourceMappingURL=state.d.ts.map