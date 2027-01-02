import { CdpAdapter, CdpSession } from "./cdp.js";
import type { AxNode, AxTree, AxTreeOptions, BudgetOptions, ContentSize, CoreModuleLoader, DomRect, EngineExports, FetchHeader, FrameEvent, FrameInfo, Identity, InputEvent, Instantiate, NavigationResponse, NavigationResult, NodeHandle, NodeState, PromptHandler, PromptKind, PromptOutcome, RawContext, RawEngine, RawTab, RenderedFrame, ScreenshotRequest, StepResult, StorageCookie, StorageEntry, StorageState, TabState, UploadFile, WaitUntil } from "./types.js";
import { WebDriverAdapter, WebDriverCore } from "./webdriver.js";
import { HostBridge } from "./transport.js";
import type { Transport } from "./transport.js";
import type { WasiImports } from "./wasi.js";
export declare const HOST_INTERFACE = "tinybrowser:browser/host";
export declare const DEFAULT_NAVIGATION_BUDGET: {
    readonly timeoutMs: 25000;
    readonly maxSteps: 10000;
    readonly maxIdleSteps: 400;
};
export interface TinyBrowserOptions {
    instantiate: Instantiate;
    module: CoreModuleLoader;
    transport: Transport;
    wasi?: WasiImports;
    fonts?: readonly Uint8Array[];
    loadFonts?: () => Promise<readonly Uint8Array[]>;
    onWake?: (owner: bigint) => void;
    onError?: (error: unknown) => void;
    onUserPrompt?: PromptHandler;
}
export interface CreateContextOptions {
    identity?: Identity;
    timeZone?: string;
    storageState?: StorageState;
    onUserPrompt?: PromptHandler;
}
export interface NavigationOptions extends BudgetOptions {
    waitUntil?: WaitUntil;
}
export interface IdleOptions extends BudgetOptions {
    waitUntil?: "networkidle" | "quiet";
}
export interface OpenedTab {
    id: bigint;
    opener?: bigint;
    tab: BrowserTab;
}
interface BrowserContextInit {
    raw: RawContext;
    bridge: HostBridge;
    wakeups: OwnerWakeups;
    router: PromptRouter;
    ensureFonts: () => Promise<void>;
    onDispose: () => void;
}
interface BrowserTabInit {
    raw: RawTab;
    context: BrowserContext;
    bridge: HostBridge;
    wakeups: OwnerWakeups;
    router: PromptRouter;
    ensureFonts: () => Promise<void>;
    onDispose: () => void;
}
interface PromptScope {
    tab?: BrowserTab;
    context?: BrowserContext;
}
declare class PromptRouter {
    #private;
    constructor(handler: PromptHandler | undefined);
    run<T>(scope: PromptScope, operation: () => T): T;
    handle(frame: bigint, kind: PromptKind, message: string, defaultValue: string | undefined): PromptOutcome;
}
declare class OwnerWakeups {
    #private;
    wake(owner: bigint): void;
    wait(owner: bigint, milliseconds: number, signal?: AbortSignal): Promise<void>;
}
declare class WakeBus {
    #private;
    listen(listener: () => void): () => void;
    emit(): void;
}
export declare class TinyBrowser {
    #private;
    readonly raw: RawEngine;
    readonly bridge: HostBridge;
    constructor(root: EngineExports, bridge: HostBridge, wakeups: OwnerWakeups, router: PromptRouter, wake: WakeBus, options: TinyBrowserOptions);
    get fontFamilyCount(): number;
    createContext(options?: CreateContextOptions): BrowserContext;
    registerFont(data: Uint8Array): number;
    onWake(listener: () => void): () => void;
    step(): bigint | null;
    cdpVersion(webSocketHost: string): string;
    cdpList(webSocketHost: string): string;
    cdpProtocol(): string;
    openCdpSession(targetTab?: bigint): CdpSession;
    openWebDriver(wsBaseUrl?: string): WebDriverCore;
    createCdpAdapter(): CdpAdapter;
    createWebDriverAdapter(wsBaseUrl?: string): WebDriverAdapter;
    isDisposed(): boolean;
    dispose(): void;
    [Symbol.dispose](): void;
}
export declare class BrowserContext {
    #private;
    readonly raw: RawContext;
    constructor(init: BrowserContextInit);
    get promptHandler(): PromptHandler | undefined;
    setPromptHandler(handler: PromptHandler | null): void;
    userAgent(): string;
    openTab(url?: string, html?: string): BrowserTab;
    takeOpenedTabs(): OpenedTab[];
    takeClosedTabs(): bigint[];
    cookies(): StorageCookie[];
    setCookie(url: string, header: string): boolean;
    clearCookies(): void;
    localStorage(origin: string): StorageEntry[];
    clearLocalStorage(origin: string): void;
    exportStorageState(): StorageState;
    importStorageState(state: StorageState): void;
    addInitScript(script: string): bigint;
    removeInitScript(id: bigint): void;
    clearCache(): void;
    setCacheDisabled(disabled: boolean): void;
    isDisposed(): boolean;
    dispose(): void;
    [Symbol.dispose](): void;
}
export declare class BrowserTab {
    #private;
    readonly raw: RawTab;
    constructor(init: BrowserTabInit);
    get promptHandler(): PromptHandler | undefined;
    setPromptHandler(handler: PromptHandler | null): void;
    setEventListener(listener: ((event: FrameEvent) => void) | null): void;
    owner(): bigint;
    url(): string;
    title(): string;
    text(): string;
    userAgent(): string;
    setIdentity(value?: Identity): void;
    canGoBack(): boolean;
    canGoForward(): boolean;
    goto(url: string, options?: NavigationOptions): Promise<NavigationResult>;
    mount(url: string, html: string, options?: NavigationOptions): Promise<NavigationResult>;
    back(options?: NavigationOptions): Promise<NavigationResult>;
    forward(options?: NavigationOptions): Promise<NavigationResult>;
    waitForIdle(options?: IdleOptions): Promise<NavigationResult>;
    step(): StepResult;
    eval(source: string): string;
    evalBounded(source: string, timeoutMs: number): string;
    evalIn(frame: bigint | number, source: string): string;
    evalBoundedIn(frame: bigint | number, source: string, timeoutMs?: number): string;
    frames(): FrameInfo[];
    contentSize(frame?: bigint | number): ContentSize;
    documentGeneration(frame?: bigint | number): bigint;
    axTree(options?: Partial<AxTreeOptions>): AxTree;
    axNode(node: NodeHandle): AxNode;
    nodeBox(node: NodeHandle): DomRect | null;
    nodeQuads(node: NodeHandle): DomRect[];
    nodeState(node: NodeHandle): NodeState;
    nodeAttributes(node: NodeHandle): Array<[string, string]>;
    scrollIntoView(node: NodeHandle): void;
    focusNode(node: NodeHandle): NodeHandle | null;
    hitTest(x: number, y: number): NodeHandle | null;
    querySelector(selector: string, root?: NodeHandle): NodeHandle | null;
    querySelectorAll(selector: string, root?: NodeHandle): NodeHandle[];
    setFileInput(selector: string, files: UploadFile[], append?: boolean): void;
    setExtraHeaders(headers: FetchHeader[]): void;
    setBlockedUrls(patterns: string[]): void;
    stopLoading(): void;
    screenshot(request: ScreenshotRequest): Promise<Uint8Array>;
    dispatchInput(event: InputEvent): void;
    windowId(): bigint | null;
    windowOpener(): bigint | null;
    isClosed(): boolean;
    setViewport(width: number, height: number): void;
    setDeviceScaleFactor(value: number): void;
    deviceScaleFactor(): number;
    render(width: number, height: number): Promise<RenderedFrame>;
    sessionStorage(origin: string): StorageEntry[];
    exportTabState(): TabState;
    importTabState(state: TabState): void;
    lastResponse(): NavigationResponse | null;
    addInitScript(script: string): bigint;
    removeInitScript(id: bigint): void;
    addBinding(name: string): void;
    waitForWake(delayMs: number, signal?: AbortSignal): Promise<void>;
    reload(options?: NavigationOptions): Promise<NavigationResult>;
    restoreTabState(state: TabState, options?: NavigationOptions): Promise<NavigationResult>;
    dispose(): void;
    isDisposed(): boolean;
    [Symbol.dispose](): void;
}
export declare function createTinyBrowser(options: TinyBrowserOptions): Promise<TinyBrowser>;
export {};
//# sourceMappingURL=driver.d.ts.map