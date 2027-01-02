import type { WebDriverCoreAdapter, WebDriverHttpResult, WebDriverOutbound } from "./protocol.js";
import type { RawWebDriverCore, WebDriverClassicResult, WebDriverCoreOutbound } from "./types.js";
export interface WebDriverAdapterHost {
    onWake(listener: () => void): () => void;
}
export declare class WebDriverCore {
    #private;
    readonly raw: RawWebDriverCore;
    constructor(raw: RawWebDriverCore);
    handleClassic(method: string, path: string, body: string): WebDriverClassicResult;
    hasSession(sessionId: string): boolean;
    openBidi(sessionId?: string): bigint;
    closeBidi(connectionId: bigint): void;
    handleBidi(connectionId: bigint, text: string): void;
    takeOutbound(): WebDriverCoreOutbound[];
    shutdownRequested(): boolean;
    nextDeadline(): bigint | null;
    step(): bigint | null;
    dispose(): void;
    isDisposed(): boolean;
    [Symbol.dispose](): void;
}
export declare class WebDriverAdapter implements WebDriverCoreAdapter {
    #private;
    constructor(raw: RawWebDriverCore, host: WebDriverAdapterHost);
    handleHttp(method: string, path: string, body: string): WebDriverHttpResult;
    handleBidi(connectionId: string, text: string): void;
    openBidi(initialSession?: string): string;
    closeBidi(connectionId: string): void;
    hasSession(sessionId: string): boolean;
    shutdownRequested(): boolean;
    takeOutbound(): readonly WebDriverOutbound[];
    nextDeadline(): number | null;
    step(): void;
    onWake(listener: () => void): () => void;
    dispose(): void;
}
//# sourceMappingURL=webdriver.d.ts.map