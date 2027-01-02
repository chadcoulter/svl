/** @module Interface tinybrowser:browser/engine@0.9.0 **/
export function registerFont(data: Uint8Array): number;
export function step(): bigint | undefined;
export function cdpVersion(wsHost: string): string;
export function cdpList(wsHost: string): string;
export function cdpProtocol(): string;
export function completeFetch(id: bigint, outcome: Result<FetchResponse, FetchError>): boolean;
export type FetchError = import('./tinybrowser-browser-types.js').FetchError;
export type FetchResponse = import('./tinybrowser-browser-types.js').FetchResponse;
export type Header = import('./tinybrowser-browser-types.js').Header;
export type IdentitySpec = import('./tinybrowser-browser-types.js').IdentitySpec;
/**
 * # Variants
 * 
 * ## `"log"`
 * 
 * ## `"debug"`
 * 
 * ## `"info"`
 * 
 * ## `"warning"`
 * 
 * ## `"error"`
 * 
 * ## `"assert"`
 * 
 * ## `"trace"`
 * 
 * ## `"dir"`
 * 
 * ## `"dir-xml"`
 * 
 * ## `"table"`
 * 
 * ## `"start-group"`
 * 
 * ## `"start-group-collapsed"`
 * 
 * ## `"end-group"`
 * 
 * ## `"clear"`
 * 
 * ## `"count"`
 * 
 * ## `"time-log"`
 * 
 * ## `"time-end"`
 */
export type ConsoleLevel = "log" | "debug" | "info" | "warning" | "error" | "assert" | "trace" | "dir" | "dir-xml" | "table" | "start-group" | "start-group-collapsed" | "end-group" | "clear" | "count" | "time-log" | "time-end";
export interface Exception {
  text: string,
  filename: string,
  line: number,
  column: number,
}
export interface NavigationStart {
  url: string,
  replace: boolean,
  pending: boolean,
}
export interface Frame {
  id: bigint,
  parent?: bigint,
  url: string,
}
export interface ContentSize {
  width: number,
  height: number,
}
export interface Rect {
  x: number,
  y: number,
  width: number,
  height: number,
}
export interface ScreenshotClip {
  x: number,
  y: number,
  width: number,
  height: number,
}
export type ScreenshotFormat = ScreenshotFormatPng | ScreenshotFormatJpeg;
export interface ScreenshotFormatPng {
  tag: 'png',
}
export interface ScreenshotFormatJpeg {
  tag: 'jpeg',
  val: number,
}
export interface ScreenshotRequest {
  frame: bigint,
  width: number,
  height: number,
  clip?: ScreenshotClip,
  format: ScreenshotFormat,
  omitBackground: boolean,
}
export interface NodeHandle {
  frame: bigint,
  node: bigint,
  documentGeneration: bigint,
}
export type DomError = DomErrorStale | DomErrorMissing | DomErrorFailed;
export interface DomErrorStale {
  tag: 'stale',
}
export interface DomErrorMissing {
  tag: 'missing',
}
export interface DomErrorFailed {
  tag: 'failed',
  val: string,
}
export type AxPropertyValue = AxPropertyValueFlag | AxPropertyValueInteger | AxPropertyValueNumber | AxPropertyValueText | AxPropertyValueNodes;
export interface AxPropertyValueFlag {
  tag: 'flag',
  val: boolean,
}
export interface AxPropertyValueInteger {
  tag: 'integer',
  val: bigint,
}
export interface AxPropertyValueNumber {
  tag: 'number',
  val: number,
}
export interface AxPropertyValueText {
  tag: 'text',
  val: string,
}
export interface AxPropertyValueNodes {
  tag: 'nodes',
  val: BigUint64Array,
}
export interface AxProperty {
  name: string,
  value: AxPropertyValue,
}
export interface AxNode {
  handle: NodeHandle,
  ignored: boolean,
  role: string,
  name?: string,
  description?: string,
  value?: string,
  properties: Array<AxProperty>,
  parent?: NodeHandle,
  children: Array<NodeHandle>,
}
export interface AxTree {
  root?: NodeHandle,
  nodes: Array<AxNode>,
  truncated: boolean,
  mutationEpoch: bigint,
}
export interface AxTreeOptions {
  root?: NodeHandle,
  includeIgnored: boolean,
  includeText: boolean,
  maxNodes: number,
  includeFrames: boolean,
}
export interface NodeState {
  nodeType: number,
  tagName: string,
  namespace: string,
  connected: boolean,
  inShadowTree: boolean,
  hasShadowRoot: boolean,
  visible: boolean,
  enabled: boolean,
  editable: boolean,
  focusable: boolean,
  focused: boolean,
  value?: string,
  checked?: boolean,
  indeterminate?: boolean,
  selected?: boolean,
  invalid: boolean,
}
export interface PointerEvent {
  x: number,
  y: number,
  button: number,
  modifiers: number,
}
export interface WheelEvent {
  x: number,
  y: number,
  deltaX: number,
  deltaY: number,
  modifiers: number,
}
export interface KeyEvent {
  key: string,
  modifiers: number,
}
export type InputEvent = InputEventPointerMove | InputEventPointerDown | InputEventPointerUp | InputEventDoubleClick | InputEventTouchStart | InputEventTouchMove | InputEventTouchEnd | InputEventTouchCancel | InputEventWheel | InputEventKeyDown | InputEventKeyUp | InputEventInsertText;
export interface InputEventPointerMove {
  tag: 'pointer-move',
  val: PointerEvent,
}
export interface InputEventPointerDown {
  tag: 'pointer-down',
  val: PointerEvent,
}
export interface InputEventPointerUp {
  tag: 'pointer-up',
  val: PointerEvent,
}
export interface InputEventDoubleClick {
  tag: 'double-click',
  val: PointerEvent,
}
export interface InputEventTouchStart {
  tag: 'touch-start',
  val: PointerEvent,
}
export interface InputEventTouchMove {
  tag: 'touch-move',
  val: PointerEvent,
}
export interface InputEventTouchEnd {
  tag: 'touch-end',
  val: PointerEvent,
}
export interface InputEventTouchCancel {
  tag: 'touch-cancel',
  val: PointerEvent,
}
export interface InputEventWheel {
  tag: 'wheel',
  val: WheelEvent,
}
export interface InputEventKeyDown {
  tag: 'key-down',
  val: KeyEvent,
}
export interface InputEventKeyUp {
  tag: 'key-up',
  val: KeyEvent,
}
export interface InputEventInsertText {
  tag: 'insert-text',
  val: string,
}
export interface UploadFile {
  name: string,
  data: Uint8Array,
  mimeType: string,
  lastModified: bigint,
}
export type HistoryEntry = HistoryEntryRemote | HistoryEntryLocal;
export interface HistoryEntryRemote {
  tag: 'remote',
  val: string,
}
export interface HistoryEntryLocal {
  tag: 'local',
  val: [string, string],
}
export interface RenderedFrame {
  width: number,
  height: number,
  rgba: Uint8Array,
}
/**
 * # Variants
 * 
 * ## `"push"`
 * 
 * ## `"replace"`
 */
export type HistoryHandling = "push" | "replace";
export type Event = EventNavigated | EventNavigationStarted | EventHistoryUpdated | EventHistoryTraversal | EventFrameAdded | EventFrameRemoved | EventLoad | EventDocumentOpened | EventTimer | EventFetch | EventFetchFailed | EventScriptFailed | EventDomContentLoaded | EventLoadStopped | EventConsole | EventExceptionThrown | EventBinding | EventWindowOpened | EventNavigationFailed;
export interface EventNavigated {
  tag: 'navigated',
  val: string,
}
export interface EventNavigationStarted {
  tag: 'navigation-started',
  val: NavigationStart,
}
export interface EventHistoryUpdated {
  tag: 'history-updated',
  val: [string, string | undefined, HistoryHandling],
}
export interface EventHistoryTraversal {
  tag: 'history-traversal',
  val: number,
}
export interface EventFrameAdded {
  tag: 'frame-added',
  val: string,
}
export interface EventFrameRemoved {
  tag: 'frame-removed',
}
export interface EventLoad {
  tag: 'load',
}
export interface EventDocumentOpened {
  tag: 'document-opened',
}
export interface EventTimer {
  tag: 'timer',
  val: bigint,
}
export interface EventFetch {
  tag: 'fetch',
  val: number,
}
export interface EventFetchFailed {
  tag: 'fetch-failed',
}
export interface EventScriptFailed {
  tag: 'script-failed',
}
export interface EventDomContentLoaded {
  tag: 'dom-content-loaded',
}
export interface EventLoadStopped {
  tag: 'load-stopped',
}
export interface EventConsole {
  tag: 'console',
  val: [ConsoleLevel, string],
}
export interface EventExceptionThrown {
  tag: 'exception-thrown',
  val: Exception,
}
export interface EventBinding {
  tag: 'binding',
  val: [string, string],
}
export interface EventWindowOpened {
  tag: 'window-opened',
  val: bigint,
}
export interface EventNavigationFailed {
  tag: 'navigation-failed',
  val: string,
}
/**
 * # Variants
 * 
 * ## `"cross-document"`
 * 
 * ## `"fragment"`
 */
export type GotoOutcome = "cross-document" | "fragment";
export interface FrameEvent {
  frame: bigint,
  event: Event,
}
export interface NavigationResponse {
  url: string,
  status: number,
  headers: Array<Header>,
}
export interface Cookie {
  name: string,
  value: string,
  domain: string,
  path: string,
  hostOnly: boolean,
  secure: boolean,
  httpOnly: boolean,
  sameSite: string,
  expires?: bigint,
  partitionKey?: string,
}
export interface StorageEntry {
  key: string,
  value: string,
}
export interface OriginStorage {
  origin: string,
  entries: Array<StorageEntry>,
}
export interface StorageState {
  cookies: Array<Cookie>,
  localStorage: Array<OriginStorage>,
  indexedDb: Array<OriginStorage>,
}
export interface TabState {
  url: string,
  history: Array<HistoryEntry>,
  historyIndex: number,
  sessionStorage: Array<OriginStorage>,
}
export interface OpenedTab {
  id: bigint,
  opener?: bigint,
  tab: Tab,
}
export interface WebdriverHttpReply {
  status: number,
  body: string,
}
export type WebdriverClassicResult = WebdriverClassicResultImmediate | WebdriverClassicResultPending;
export interface WebdriverClassicResultImmediate {
  tag: 'immediate',
  val: WebdriverHttpReply,
}
export interface WebdriverClassicResultPending {
  tag: 'pending',
  val: bigint,
}
export type WebdriverOutbound = WebdriverOutboundHttp | WebdriverOutboundBidi | WebdriverOutboundBidiClose;
export interface WebdriverOutboundHttp {
  tag: 'http',
  val: [bigint, number, string],
}
export interface WebdriverOutboundBidi {
  tag: 'bidi',
  val: [bigint, string],
}
export interface WebdriverOutboundBidiClose {
  tag: 'bidi-close',
  val: bigint,
}
export type Result<T, E> = { tag: 'ok', val: T } | { tag: 'err', val: E };

export class CdpSession implements Disposable {
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  constructor(targetTab: bigint | undefined)
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  handleMessage(text: string): void;
  takeOutbound(): Array<string>;
  nextDeadline(): bigint | undefined;
  step(): bigint | undefined;
  [Symbol.dispose](): void;
}

export class Context implements Disposable {
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  constructor(identity: IdentitySpec | undefined, timeZone: string | undefined)
  userAgent(): string;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  openTab(url: string, html: string): Tab;
  cookies(): Array<Cookie>;
  exportStorageState(): StorageState;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  importStorageState(state: StorageState): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  setCookie(url: string, header: string): boolean;
  clearCookies(): void;
  localStorage(origin: string): Array<StorageEntry>;
  clearLocalStorage(origin: string): void;
  addInitScript(script: string): bigint;
  removeInitScript(id: bigint): void;
  clearCache(): void;
  setCacheDisabled(disabled: boolean): void;
  takeOpenedTabs(): Array<OpenedTab>;
  takeClosedTabs(): BigUint64Array;
  [Symbol.dispose](): void;
}

export class Tab implements Disposable {
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  constructor(url: string, html: string)
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  mount(url: string, html: string): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  goto(url: string): GotoOutcome;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  back(): boolean;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  forward(): boolean;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  reload(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  owner(): bigint;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  url(): string;
  lastResponse(): NavigationResponse | undefined;
  addInitScript(script: string): bigint;
  removeInitScript(id: bigint): void;
  addBinding(name: string): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  "eval"(source: string): string;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  evalBounded(source: string, timeoutMs: bigint): string;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  evalIn(frame: bigint, source: string): string;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  evalBoundedIn(frame: bigint, source: string, timeoutMs: bigint): string;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  frames(): Array<Frame>;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  contentSize(frame: bigint): ContentSize;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  documentGeneration(frame: bigint): bigint;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  axTree(options: AxTreeOptions | undefined): AxTree;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  axNode(node: NodeHandle): AxNode;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  nodeBox(node: NodeHandle): Rect | undefined;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  nodeQuads(node: NodeHandle): Array<Rect>;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  nodeState(node: NodeHandle): NodeState;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  nodeAttributes(node: NodeHandle): Array<[string, string]>;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  scrollIntoView(node: NodeHandle): void;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  focusNode(node: NodeHandle): NodeHandle | undefined;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  hitTest(x: number, y: number): NodeHandle | undefined;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  querySelector(root: NodeHandle | undefined, selector: string): NodeHandle | undefined;
  /**
  * @throws {Error & { payload: DomError }} The error of the result, as the `payload` of the thrown error.
  */
  querySelectorAll(root: NodeHandle | undefined, selector: string): Array<NodeHandle>;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  setFileInput(selector: string, files: Array<UploadFile>, append: boolean): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  setExtraHeaders(headers: Array<Header>): void;
  setBlockedUrls(patterns: Array<string>): void;
  stopLoading(): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  screenshot(request: ScreenshotRequest): Uint8Array;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  dispatchInput(event: InputEvent): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  setIdentity(value: IdentitySpec | undefined): void;
  userAgent(): string;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  setViewport(width: number, height: number): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  setDeviceScaleFactor(value: number): void;
  deviceScaleFactor(): number;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  render(width: number, height: number): RenderedFrame;
  step(): bigint | undefined;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  events(): Array<FrameEvent>;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  title(): string;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  text(): string;
  sessionStorage(origin: string): Array<StorageEntry>;
  clearSessionStorage(origin: string): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  exportTabState(): TabState;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  importTabState(state: TabState): void;
  windowId(): bigint | undefined;
  windowOpener(): bigint | undefined;
  isClosed(): boolean;
  [Symbol.dispose](): void;
}

export class WebdriverCore implements Disposable {
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  constructor(wsBaseUrl: string | undefined)
  handleClassic(method: string, path: string, body: string): WebdriverClassicResult;
  hasSession(sessionId: string): boolean;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  openBidi(sessionId: string | undefined): bigint;
  closeBidi(connId: bigint): void;
  /**
  * @throws {Error & { payload: string }} The error of the result, as the `payload` of the thrown error.
  */
  handleBidi(connId: bigint, text: string): void;
  takeOutbound(): Array<WebdriverOutbound>;
  shutdownRequested(): boolean;
  nextDeadline(): bigint | undefined;
  step(): bigint | undefined;
  [Symbol.dispose](): void;
}
