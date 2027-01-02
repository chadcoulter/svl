import type { BrowserContext, BrowserTab, TinyBrowser } from "./driver.js";
import type { LocatorStep } from "./playwright-selectors.js";
import type { FetchHeader, NavigationResponse, NavigationResult, PromptOutcome, SameSitePolicy, ScreenshotClip, StorageCookie, StorageState, WaitUntil } from "./types.js";
export declare class PlaywrightError extends Error {
    constructor(message: string);
}
export declare class PlaywrightTimeoutError extends PlaywrightError {
    constructor(message: string);
}
export declare class PlaywrightNavigationError extends PlaywrightError {
    readonly result: NavigationResult;
    constructor(message: string, result: NavigationResult);
}
export declare class PlaywrightStrictModeError extends PlaywrightError {
    readonly count: number;
    constructor(message: string, count: number);
}
export interface ViewportSize {
    width: number;
    height: number;
}
export interface CreatePlaywrightOptions {
    defaultTimeoutMs?: number;
    defaultNavigationTimeoutMs?: number;
    testIdAttribute?: string;
    defaultViewport?: ViewportSize | null;
    readFile?: (path: string) => Promise<string>;
}
export interface PlaywrightContextOptions {
    userAgent?: string;
    timezoneId?: string;
    storageState?: StorageState;
    viewport?: ViewportSize | null;
    deviceScaleFactor?: number;
}
export interface PlaywrightGotoOptions {
    waitUntil?: WaitUntil;
    timeout?: number;
    signal?: AbortSignal;
}
export type PlaywrightModifier = "Alt" | "Control" | "ControlOrMeta" | "Meta" | "Shift";
export interface PlaywrightActionOptions {
    timeout?: number;
    force?: boolean;
    signal?: AbortSignal;
    modifiers?: readonly PlaywrightModifier[];
}
export interface PlaywrightClickOptions extends PlaywrightActionOptions {
    button?: "left" | "middle" | "right";
    clickCount?: number;
}
export interface PlaywrightWaitForOptions {
    state?: "attached" | "detached" | "visible" | "hidden";
    timeout?: number;
    signal?: AbortSignal;
}
export interface PlaywrightScreenshotOptions {
    type?: "png" | "jpeg";
    quality?: number;
    clip?: ScreenshotClip;
    fullPage?: boolean;
    omitBackground?: boolean;
    timeout?: number;
}
export interface PlaywrightRoleOptions {
    name?: string | RegExp;
    exact?: boolean;
    checked?: boolean;
    disabled?: boolean;
    selected?: boolean;
    pressed?: boolean;
    expanded?: boolean;
    level?: number;
    includeHidden?: boolean;
}
export interface FilePayload {
    name: string;
    mimeType: string;
    buffer: Uint8Array;
    lastModified?: number;
}
export type FilePayloads = FilePayload | readonly FilePayload[] | readonly [];
export interface PlaywrightKeyboardOptions {
    modifiers?: readonly PlaywrightModifier[];
    delay?: number;
}
export interface PlaywrightMouseOptions {
    button?: "left" | "middle" | "right";
    modifiers?: readonly PlaywrightModifier[];
}
export interface PlaywrightInitScript {
    path?: string;
    content?: string;
}
export interface PlaywrightDisposable {
    dispose(): Promise<void>;
}
export interface PlaywrightTextOptions {
    exact?: boolean;
}
export interface PlaywrightFilterOptions {
    hasText?: string | RegExp;
    hasNotText?: string | RegExp;
    has?: PlaywrightLocator;
    hasNot?: PlaywrightLocator;
}
export type SelectOptionInput = string | {
    value?: string;
    label?: string;
    index?: number;
} | readonly (string | {
    value?: string;
    label?: string;
    index?: number;
})[];
export interface BoundingBox {
    x: number;
    y: number;
    width: number;
    height: number;
}
export interface AddCookieInput {
    name: string;
    value: string;
    url?: string;
    domain?: string;
    path?: string;
    expires?: number;
    httpOnly?: boolean;
    secure?: boolean;
    sameSite?: SameSitePolicy;
}
export declare class PlaywrightResponse {
    #private;
    readonly result: NavigationResult;
    constructor(response: NavigationResponse, result: NavigationResult);
    url(): string;
    status(): number;
    ok(): boolean;
    headers(): Record<string, string>;
    allHeaders(): FetchHeader[];
    headerValue(name: string): string | null;
}
interface RemoteConsoleArg {
    type?: string;
    value?: unknown;
    className?: string;
    description?: string;
    unserializableValue?: string;
}
export declare class ConsoleMessageArg {
    #private;
    constructor(raw: RemoteConsoleArg);
    jsonValue(): unknown;
    toString(): string;
}
export declare class ConsoleMessage {
    #private;
    constructor(type: string, serialized: string, page: PlaywrightPage);
    type(): string;
    text(): string;
    args(): ConsoleMessageArg[];
    page(): PlaywrightPage;
}
export declare class PlaywrightDialog {
    #private;
    constructor(kind: "alert" | "confirm" | "prompt", message: string, defaultValue: string);
    type(): "alert" | "confirm" | "prompt";
    message(): string;
    defaultValue(): string;
    accept(promptText?: string): Promise<void>;
    dismiss(): Promise<void>;
    outcome(): PromptOutcome | undefined;
}
type Listener<Argument> = (argument: Argument) => void;
declare class Emitter<Events extends object> {
    #private;
    on<Name extends keyof Events>(event: Name, listener: Listener<Events[Name]>): this;
    once<Name extends keyof Events>(event: Name, listener: Listener<Events[Name]>): this;
    off<Name extends keyof Events>(event: Name, listener: Listener<Events[Name]>): this;
    removeAllListeners(event?: keyof Events): this;
    listenerCount(event: keyof Events): number;
    protected emit<Name extends keyof Events>(event: Name, argument: Events[Name]): void;
}
export declare class PlaywrightBrowser {
    #private;
    readonly raw: TinyBrowser;
    constructor(engine: TinyBrowser, options?: CreatePlaywrightOptions);
    newContext(options?: PlaywrightContextOptions): Promise<PlaywrightContext>;
    newPage(options?: PlaywrightContextOptions): Promise<PlaywrightPage>;
    contexts(): PlaywrightContext[];
    isClosed(): boolean;
    close(): Promise<void>;
}
export declare function createPlaywright(engine: TinyBrowser, options?: CreatePlaywrightOptions): PlaywrightBrowser;
export interface ContextEventMap {
    page: PlaywrightPage;
    close: PlaywrightContext;
}
export declare class PlaywrightContext extends Emitter<ContextEventMap> {
    #private;
    readonly raw: BrowserContext;
    constructor(raw: BrowserContext, init: {
        defaultTimeoutMs: number;
        defaultNavigationTimeoutMs: number;
        testIdAttribute: string;
        viewport: ViewportSize | null;
        deviceScaleFactor: number;
        closeWhenEmpty: boolean;
        onClose: () => void;
        readFile?: (path: string) => Promise<string>;
    });
    newPage(): Promise<PlaywrightPage>;
    pages(): PlaywrightPage[];
    setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
    on<Name extends keyof ContextEventMap>(event: Name, listener: Listener<ContextEventMap[Name]>): this;
    once<Name extends keyof ContextEventMap>(event: Name, listener: Listener<ContextEventMap[Name]>): this;
    off<Name extends keyof ContextEventMap>(event: Name, listener: Listener<ContextEventMap[Name]>): this;
    waitForEvent<Name extends keyof ContextEventMap>(event: Name, options?: {
        timeout?: number;
        predicate?: (argument: ContextEventMap[Name]) => boolean;
    }): Promise<ContextEventMap[Name]>;
    cookies(urls?: string | readonly string[]): Promise<StorageCookie[]>;
    addCookies(cookies: readonly AddCookieInput[]): Promise<void>;
    clearCookies(): Promise<void>;
    storageState(): Promise<StorageState>;
    addInitScript(script: string | ((arg?: unknown) => unknown) | PlaywrightInitScript, arg?: unknown): Promise<PlaywrightDisposable>;
    isClosed(): boolean;
    close(): Promise<void>;
    materializeOpenedTabs(): void;
    drainClosedTabs(): void;
    registerPage(page: PlaywrightPage, windowId: bigint | null): void;
    forgetPage(page: PlaywrightPage): void;
}
export interface BindingSource {
    context: PlaywrightContext;
    page: PlaywrightPage;
    frame: PlaywrightFrame;
}
export interface PageEventMap {
    close: PlaywrightPage;
    console: ConsoleMessage;
    dialog: PlaywrightDialog;
    domcontentloaded: PlaywrightPage;
    frameattached: PlaywrightFrame;
    framedetached: PlaywrightFrame;
    load: PlaywrightPage;
    pageerror: Error;
    popup: PlaywrightPage;
}
export interface PlaywrightFrameOptions {
    parent?: bigint;
    url: string;
}
export declare class PlaywrightFrame {
    #private;
    constructor(page: PlaywrightPage, id: bigint);
    update(options: PlaywrightFrameOptions): void;
    id(): bigint;
    page(): PlaywrightPage;
    url(): string;
    name(): string;
    isDetached(): boolean;
    detach(): void;
    parentFrame(): PlaywrightFrame | null;
    childFrames(): PlaywrightFrame[];
    evaluate<R, Arg = undefined>(fn: string | ((arg: Arg) => R | Promise<R>), arg?: Arg): Promise<R>;
    content(): Promise<string>;
    title(): Promise<string>;
    locator(selector: string): PlaywrightLocator;
}
export declare class PlaywrightTouchscreen {
    #private;
    constructor(raw: BrowserTab);
    tap(x: number, y: number): Promise<void>;
}
export declare class PlaywrightPage extends Emitter<PageEventMap> {
    #private;
    readonly raw: BrowserTab;
    readonly keyboard: PlaywrightKeyboard;
    readonly mouse: PlaywrightMouse;
    readonly touchscreen: PlaywrightTouchscreen;
    constructor(raw: BrowserTab, init: {
        context: PlaywrightContext;
        defaultTimeoutMs: number;
        defaultNavigationTimeoutMs: number;
        testIdAttribute: string;
        viewport: ViewportSize | null;
        opener: PlaywrightPage | null;
        readFile?: (path: string) => Promise<string>;
    });
    context(): PlaywrightContext;
    opener(): PlaywrightPage | null;
    emitPopup(page: PlaywrightPage): void;
    setDefaultTimeout(timeoutMs: number): void;
    setDefaultNavigationTimeout(timeoutMs: number): void;
    defaultTimeoutMs(): number;
    url(): string;
    title(): Promise<string>;
    content(): Promise<string>;
    viewportSize(): ViewportSize | null;
    setViewportSize(viewport: ViewportSize): Promise<void>;
    setExtraHTTPHeaders(headers: Record<string, string>): Promise<void>;
    addInitScript(script: string | ((arg?: unknown) => unknown) | PlaywrightInitScript, arg?: unknown): Promise<PlaywrightDisposable>;
    exposeBinding(name: string, callback: (source: BindingSource, ...args: unknown[]) => unknown, options?: {
        handle?: boolean;
    }): Promise<void>;
    exposeFunction(name: string, callback: (...args: unknown[]) => unknown): Promise<void>;
    goto(url: string, options?: PlaywrightGotoOptions): Promise<PlaywrightResponse | null>;
    setContent(html: string, options?: PlaywrightGotoOptions): Promise<void>;
    reload(options?: PlaywrightGotoOptions): Promise<PlaywrightResponse | null>;
    goBack(options?: PlaywrightGotoOptions): Promise<PlaywrightResponse | null>;
    goForward(options?: PlaywrightGotoOptions): Promise<PlaywrightResponse | null>;
    waitForLoadState(state?: WaitUntil, options?: {
        timeout?: number;
        signal?: AbortSignal;
    }): Promise<void>;
    waitForURL(url: string | RegExp | ((url: URL) => boolean), options?: {
        timeout?: number;
        signal?: AbortSignal;
    }): Promise<void>;
    waitForSelector(selector: string, options?: PlaywrightWaitForOptions): Promise<PlaywrightLocator>;
    waitForFunction<R, Arg = undefined>(fn: string | ((arg: Arg) => R | Promise<R>), arg?: Arg, options?: {
        timeout?: number;
        signal?: AbortSignal;
    }): Promise<R>;
    waitForTimeout(timeoutMs: number): Promise<void>;
    waitForEvent<Name extends keyof PageEventMap>(event: Name, options?: {
        timeout?: number;
        predicate?: (argument: PageEventMap[Name]) => boolean;
    }): Promise<PageEventMap[Name]>;
    on<Name extends keyof PageEventMap>(event: Name, listener: Listener<PageEventMap[Name]>): this;
    once<Name extends keyof PageEventMap>(event: Name, listener: Listener<PageEventMap[Name]>): this;
    off<Name extends keyof PageEventMap>(event: Name, listener: Listener<PageEventMap[Name]>): this;
    evaluate<R, Arg = undefined>(fn: string | ((arg: Arg) => R | Promise<R>), arg?: Arg): Promise<R>;
    evaluateInFrame<R, Arg = undefined>(frameId: bigint, fn: string | ((arg: Arg) => R | Promise<R>), arg: Arg | undefined, timeoutMs: number): Promise<R>;
    screenshot(options?: PlaywrightScreenshotOptions): Promise<Uint8Array>;
    ariaSnapshot(): Promise<string>;
    setInputFiles(selector: string, files: FilePayloads, options?: {
        timeout?: number;
        noWaitAfter?: boolean;
        signal?: AbortSignal;
    }): Promise<void>;
    frames(): PlaywrightFrame[];
    mainFrame(): PlaywrightFrame;
    frame(nameOrUrl: string | RegExp | {
        name?: string | RegExp;
        url?: string | RegExp;
    }): PlaywrightFrame | null;
    frameById(id: bigint): PlaywrightFrame | null;
    locator(selector: string, options?: PlaywrightFilterOptions): PlaywrightLocator;
    frameLocator(frame: PlaywrightFrame, selector: string): PlaywrightLocator;
    getByRole(role: string, options?: PlaywrightRoleOptions): PlaywrightLocator;
    getByText(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByLabel(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByPlaceholder(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByTestId(testId: string | RegExp): PlaywrightLocator;
    getByAltText(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByTitle(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    click(selector: string, options?: PlaywrightClickOptions): Promise<void>;
    dblclick(selector: string, options?: PlaywrightClickOptions): Promise<void>;
    hover(selector: string, options?: PlaywrightActionOptions): Promise<void>;
    fill(selector: string, value: string, options?: PlaywrightActionOptions): Promise<void>;
    press(selector: string, key: string, options?: PlaywrightActionOptions): Promise<void>;
    check(selector: string, options?: PlaywrightActionOptions): Promise<void>;
    uncheck(selector: string, options?: PlaywrightActionOptions): Promise<void>;
    selectOption(selector: string, values: SelectOptionInput, options?: PlaywrightActionOptions): Promise<string[]>;
    textContent(selector: string): Promise<string | null>;
    innerText(selector: string): Promise<string>;
    getAttribute(selector: string, name: string): Promise<string | null>;
    isVisible(selector: string): Promise<boolean>;
    isChecked(selector: string): Promise<boolean>;
    isDisabled(selector: string): Promise<boolean>;
    inputValue(selector: string): Promise<string>;
    $eval<R, Arg = undefined>(selector: string, fn: (element: unknown, arg: Arg) => R, arg?: Arg): Promise<R>;
    $$eval<R, Arg = undefined>(selector: string, fn: (elements: unknown[], arg: Arg) => R, arg?: Arg): Promise<R>;
    isClosed(): boolean;
    close(): Promise<void>;
    markClosed(): void;
}
export declare class PlaywrightLocator {
    #private;
    constructor(page: PlaywrightPage, steps: readonly LocatorStep[], testIdAttribute: string, frameId?: bigint);
    locator(selector: string, options?: PlaywrightFilterOptions): PlaywrightLocator;
    getByRole(role: string, options?: PlaywrightRoleOptions): PlaywrightLocator;
    getByText(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByLabel(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByPlaceholder(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByTestId(testId: string | RegExp): PlaywrightLocator;
    getByAltText(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    getByTitle(text: string | RegExp, options?: PlaywrightTextOptions): PlaywrightLocator;
    first(): PlaywrightLocator;
    last(): PlaywrightLocator;
    nth(index: number): PlaywrightLocator;
    filter(options: PlaywrightFilterOptions): PlaywrightLocator;
    click(options?: PlaywrightClickOptions): Promise<void>;
    dblclick(options?: PlaywrightClickOptions): Promise<void>;
    hover(options?: PlaywrightActionOptions): Promise<void>;
    fill(value: string, options?: PlaywrightActionOptions): Promise<void>;
    clear(options?: PlaywrightActionOptions): Promise<void>;
    press(key: string, options?: PlaywrightActionOptions): Promise<void>;
    pressSequentially(text: string, options?: PlaywrightActionOptions): Promise<void>;
    check(options?: PlaywrightActionOptions): Promise<void>;
    uncheck(options?: PlaywrightActionOptions): Promise<void>;
    selectOption(values: SelectOptionInput, options?: PlaywrightActionOptions): Promise<string[]>;
    focus(options?: PlaywrightActionOptions): Promise<void>;
    scrollIntoViewIfNeeded(options?: PlaywrightActionOptions): Promise<void>;
    setInputFiles(files: FilePayloads, options?: {
        timeout?: number;
        noWaitAfter?: boolean;
    }): Promise<void>;
    waitFor(options?: PlaywrightWaitForOptions): Promise<void>;
    textContent(): Promise<string | null>;
    innerText(): Promise<string>;
    innerHTML(): Promise<string>;
    inputValue(): Promise<string>;
    getAttribute(name: string): Promise<string | null>;
    boundingBox(): Promise<BoundingBox | null>;
    evaluate<R, Arg = undefined>(fn: (element: unknown, arg: Arg) => R, arg?: Arg): Promise<R>;
    evaluateAll<R, Arg = undefined>(fn: (elements: unknown[], arg: Arg) => R, arg?: Arg): Promise<R>;
    isVisible(): Promise<boolean>;
    isHidden(): Promise<boolean>;
    isEnabled(): Promise<boolean>;
    isDisabled(): Promise<boolean>;
    isChecked(): Promise<boolean>;
    count(): Promise<number>;
    all(): Promise<PlaywrightLocator[]>;
    allTextContents(): Promise<string[]>;
    allInnerTexts(): Promise<string[]>;
    screenshot(options?: PlaywrightScreenshotOptions): Promise<Uint8Array>;
    ariaSnapshot(): Promise<string>;
}
export declare class PlaywrightKeyboard {
    #private;
    constructor(raw: BrowserTab);
    down(key: string): Promise<void>;
    up(key: string): Promise<void>;
    press(chord: string, options?: PlaywrightKeyboardOptions): Promise<void>;
    type(text: string, options?: PlaywrightKeyboardOptions): Promise<void>;
    insertText(text: string): Promise<void>;
}
export declare class PlaywrightMouse {
    #private;
    constructor(raw: BrowserTab);
    move(x: number, y: number): Promise<void>;
    down(options?: PlaywrightMouseOptions): Promise<void>;
    up(options?: PlaywrightMouseOptions): Promise<void>;
    click(x: number, y: number, options?: PlaywrightClickOptions): Promise<void>;
    dblclick(x: number, y: number, options?: PlaywrightMouseOptions): Promise<void>;
    wheel(deltaX: number, deltaY: number): Promise<void>;
}
export {};
//# sourceMappingURL=playwright.d.ts.map