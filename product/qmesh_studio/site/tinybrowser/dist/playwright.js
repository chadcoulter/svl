var _a;
import { ariaSnapshot, axFlag, axIntegerProperty, axNodeText, axTristate, handleKey, matchesTextSpec, normalizeRole, sameHandle, } from "./playwright-ax.js";
import { mapKeyToWebDriver, parseKeyChord } from "./playwright-keys.js";
import { compileLocatorScript, parseSelector, toTextMatchSpec, } from "./playwright-selectors.js";
import { DomNodeError } from "./types.js";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;
const DEFAULT_TEST_ID_ATTRIBUTE = "data-testid";
const DEFAULT_VIEWPORT = { width: 1280, height: 720 };
const DEFAULT_DEVICE_SCALE_FACTOR = 1;
function validateDeviceScaleFactor(value) {
    if (!Number.isFinite(value) || value <= 0) {
        throw new PlaywrightError("deviceScaleFactor must be a positive number");
    }
    return value;
}
const AUTO_WAIT_INTERVAL_MS = 25;
const SETTLE_INTERVAL_MS = 10;
const EVALUATE_POLL_INTERVAL_MS = 10;
const RETRYABLE_LOCATOR_KINDS = new Set([
    "missing",
    "hidden",
    "disabled",
    "zero-box",
]);
let evaluateSequence = 0;
function nextEvaluateId() {
    evaluateSequence += 1;
    return `tb-eval-${evaluateSequence}`;
}
function nowMs() {
    return performance.now();
}
export class PlaywrightError extends Error {
    constructor(message) {
        super(message);
        this.name = "PlaywrightError";
    }
}
export class PlaywrightTimeoutError extends PlaywrightError {
    constructor(message) {
        super(message);
        this.name = "PlaywrightTimeoutError";
    }
}
export class PlaywrightNavigationError extends PlaywrightError {
    result;
    constructor(message, result) {
        super(message);
        this.name = "PlaywrightNavigationError";
        this.result = result;
    }
}
export class PlaywrightStrictModeError extends PlaywrightError {
    count;
    constructor(message, count) {
        super(message);
        this.name = "PlaywrightStrictModeError";
        this.count = count;
    }
}
export class PlaywrightResponse {
    result;
    #response;
    constructor(response, result) {
        this.#response = {
            url: response.url,
            status: response.status,
            headers: response.headers.map((header) => ({
                name: header.name,
                value: header.value,
            })),
        };
        this.result = result;
    }
    url() {
        return this.#response.url;
    }
    status() {
        return this.#response.status;
    }
    ok() {
        return this.#response.status >= 200 && this.#response.status <= 299;
    }
    headers() {
        const grouped = new Map();
        for (const header of this.#response.headers) {
            const name = header.name.toLowerCase();
            const values = grouped.get(name);
            if (values === undefined)
                grouped.set(name, [header.value]);
            else
                values.push(header.value);
        }
        const record = {};
        for (const [name, values] of grouped) {
            record[name] = values.join(name === "set-cookie" ? "\n" : ", ");
        }
        return record;
    }
    allHeaders() {
        return this.#response.headers.map((header) => ({
            name: header.name,
            value: header.value,
        }));
    }
    headerValue(name) {
        return this.headers()[name.toLowerCase()] ?? null;
    }
}
function serializeInitScript(script, arg) {
    if (typeof script === "string")
        return script;
    return `(${script.toString()})(${JSON.stringify(arg)})`;
}
async function initScriptSource(script, arg, readFile) {
    if (typeof script === "string" || typeof script === "function") {
        return serializeInitScript(script, arg);
    }
    if (script.content !== undefined)
        return script.content;
    if (script.path !== undefined) {
        if (readFile === undefined) {
            throw new PlaywrightError("addInitScript({ path }) requires a readFile option");
        }
        return readFile(script.path);
    }
    throw new PlaywrightError("Either path or content property must be present");
}
function bindingKey(name) {
    return `__tb_binding_${name}`;
}
function toFetchHeaders(headers) {
    return Object.entries(headers).map(([name, value]) => ({ name, value }));
}
function toUploadFiles(files) {
    if (!Array.isArray(files)) {
        return [toUploadFile(files)];
    }
    return files.map(toUploadFile);
}
function toUploadFile(file) {
    return {
        name: file.name,
        data: file.buffer,
        mimeType: file.mimeType,
        lastModified: BigInt(file.lastModified ?? Date.now()),
    };
}
function cookieKey(cookie) {
    return `${cookie.domain}\n${cookie.path}\n${cookie.name}`;
}
function defaultCookiePath(pathname) {
    if (pathname === "" || !pathname.startsWith("/"))
        return "/";
    const separator = pathname.lastIndexOf("/");
    return separator <= 0 ? "/" : pathname.slice(0, separator);
}
function pathMatches(requestPath, cookiePath) {
    if (cookiePath === "/")
        return requestPath.startsWith("/");
    if (requestPath === cookiePath)
        return true;
    if (!requestPath.startsWith(cookiePath))
        return false;
    return cookiePath.endsWith("/") || requestPath.charAt(cookiePath.length) === "/";
}
function cookieMatchesUrl(cookie, rawUrl) {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    const domain = cookie.domain.toLowerCase();
    const hostOnly = cookie.hostOnly ?? !domain.startsWith(".");
    const base = domain.startsWith(".") ? domain.slice(1) : domain;
    const domainMatches = hostOnly
        ? host === base
        : host === base || host.endsWith(`.${base}`);
    if (!domainMatches)
        return false;
    if (!pathMatches(url.pathname, cookie.path))
        return false;
    if (cookie.secure && url.protocol !== "https:" && url.protocol !== "wss:") {
        return false;
    }
    return true;
}
function toStorageCookie(input) {
    let domain = input.domain;
    let path = input.path;
    if (input.url !== undefined) {
        const url = new URL(input.url);
        if (domain === undefined)
            domain = url.hostname;
        if (path === undefined)
            path = defaultCookiePath(url.pathname);
    }
    if (domain === undefined || domain.length === 0) {
        throw new PlaywrightError("cookie requires a domain or a url");
    }
    return {
        name: input.name,
        value: input.value,
        domain,
        path: path ?? "/",
        expires: input.expires ?? -1,
        httpOnly: input.httpOnly ?? false,
        secure: input.secure ?? false,
        sameSite: input.sameSite ?? "Lax",
        hostOnly: !domain.startsWith("."),
    };
}
function textSpecLabel(spec) {
    return spec.kind === "string"
        ? spec.value
        : `/${spec.source}/${spec.flags}`;
}
function stepLabel(step) {
    switch (step.kind) {
        case "css":
            return step.selector;
        case "role":
            return `role=${step.role}`;
        case "text":
            return `text=${textSpecLabel(step.text)}`;
        case "label":
            return `label=${textSpecLabel(step.text)}`;
        case "placeholder":
            return `placeholder=${textSpecLabel(step.text)}`;
        case "alt":
            return `alt=${textSpecLabel(step.text)}`;
        case "title":
            return `title=${textSpecLabel(step.text)}`;
        case "testid":
            return `testid=${textSpecLabel(step.testId)}`;
        case "nth":
            return `nth=${step.index}`;
        case "filter":
            return "filter";
        default: {
            const exhaustive = step;
            return exhaustive;
        }
    }
}
function describeSteps(steps) {
    return steps.map(stepLabel).join(" >> ");
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function expectRecord(value, what) {
    if (!isRecord(value)) {
        throw new PlaywrightError(`locator: malformed ${what} result`);
    }
    return value;
}
function expectNumber(record, key) {
    const value = record[key];
    if (typeof value !== "number") {
        throw new PlaywrightError(`locator: malformed ${key}`);
    }
    return value;
}
function expectString(record, key) {
    const value = record[key];
    if (typeof value !== "string") {
        throw new PlaywrightError(`locator: malformed ${key}`);
    }
    return value;
}
function expectBoolean(record, key) {
    const value = record[key];
    if (typeof value !== "boolean") {
        throw new PlaywrightError(`locator: malformed ${key}`);
    }
    return value;
}
function expectBox(value) {
    if (value === null || value === undefined)
        return null;
    const record = expectRecord(value, "box");
    return {
        x: expectNumber(record, "x"),
        y: expectNumber(record, "y"),
        width: expectNumber(record, "width"),
        height: expectNumber(record, "height"),
    };
}
function pointerTarget(value) {
    const record = expectRecord(value, "pointer");
    return {
        x: expectNumber(record, "x"),
        y: expectNumber(record, "y"),
        width: expectNumber(record, "width"),
        height: expectNumber(record, "height"),
        cx: expectNumber(record, "cx"),
        cy: expectNumber(record, "cy"),
        checked: expectBoolean(record, "checked"),
        tag: expectString(record, "tag"),
        type: expectString(record, "type"),
    };
}
function inspectValue(value) {
    const record = expectRecord(value, "inspect");
    const rawValue = record.value;
    return {
        tag: expectString(record, "tag"),
        type: expectString(record, "type"),
        visible: expectBoolean(record, "visible"),
        enabled: expectBoolean(record, "enabled"),
        checked: expectBoolean(record, "checked"),
        value: typeof rawValue === "string" ? rawValue : null,
        textContent: expectString(record, "textContent"),
        innerText: expectString(record, "innerText"),
        innerHTML: expectString(record, "innerHTML"),
        box: expectBox(record.box),
    };
}
function numberValue(value) {
    if (typeof value !== "number") {
        throw new PlaywrightError("locator: malformed count");
    }
    return value;
}
function stringArray(value) {
    if (!Array.isArray(value)) {
        throw new PlaywrightError("locator: malformed string list");
    }
    const result = [];
    for (const item of value) {
        if (typeof item !== "string") {
            throw new PlaywrightError("locator: malformed string list");
        }
        result.push(item);
    }
    return result;
}
function parseLocatorOutcome(value) {
    const record = expectRecord(value, "locator");
    if (record.ok === true)
        return { ok: true, value: record.value };
    const kind = typeof record.kind === "string" ? record.kind : "error";
    const message = typeof record.message === "string" ? record.message : "locator failed";
    const count = typeof record.count === "number" ? record.count : undefined;
    return count === undefined
        ? { ok: false, kind, message }
        : { ok: false, kind, message, count };
}
function locatorError(steps, outcome) {
    const message = `locator ${describeSteps(steps)}: ${outcome.message}`;
    if (outcome.kind === "strict") {
        return new PlaywrightStrictModeError(message, outcome.count ?? 0);
    }
    return new PlaywrightError(message);
}
function parseEvaluateOutcome(raw) {
    const record = expectRecord(JSON.parse(raw), "evaluate");
    if (record.state === "pending")
        return { state: "pending" };
    if (record.state === "error") {
        return {
            state: "error",
            message: typeof record.message === "string"
                ? record.message
                : "evaluate failed in the page",
            name: typeof record.name === "string" ? record.name : "Error",
        };
    }
    if (record.state === "done")
        return { state: "done", value: record.value };
    throw new PlaywrightError("evaluate: malformed page result");
}
function evaluatePageError(outcome) {
    const error = new Error(outcome.message);
    error.name = outcome.name;
    return error;
}
function buildEvaluateScript(call, argLiteral, id) {
    return `(() => {
const slot = (globalThis.__tbPwEval = globalThis.__tbPwEval || Object.create(null));
const id = ${JSON.stringify(id)};
const arg = ${argLiteral};
const settle = function (value) {
  if (value === undefined) return { state: "done" };
  try {
    return { state: "done", value: JSON.parse(JSON.stringify(value)) };
  } catch (error) {
    return {
      state: "error",
      message: "evaluate result is not serializable",
      name: "Error",
    };
  }
};
const fail = function (error) {
  const message =
    error && error.message !== undefined ? String(error.message) : String(error);
  const name = error && error.name !== undefined ? String(error.name) : "Error";
  return { state: "error", message: message, name: name };
};
try {
  const result = ${call};
  if (result && typeof result.then === "function") {
    result.then(
      function (value) { slot[id] = settle(value); },
      function (error) { slot[id] = fail(error); }
    );
    return JSON.stringify({ state: "pending", id: id });
  }
  return JSON.stringify(settle(result));
} catch (error) {
  return JSON.stringify(fail(error));
}
})()`;
}
function buildEvaluatePollScript(id) {
    return `(() => {
const slot = globalThis.__tbPwEval;
if (!slot) return JSON.stringify({ state: "pending" });
const id = ${JSON.stringify(id)};
const entry = slot[id];
if (entry === undefined) return JSON.stringify({ state: "pending" });
delete slot[id];
return JSON.stringify(entry);
})()`;
}
function isSelectOptionDescriptor(value) {
    if (!isRecord(value))
        return false;
    if (value.value !== undefined && typeof value.value !== "string")
        return false;
    if (value.label !== undefined && typeof value.label !== "string")
        return false;
    if (value.index !== undefined && typeof value.index !== "number")
        return false;
    return true;
}
function selectOptionList(values) {
    const candidate = values;
    if (typeof candidate === "string")
        return [candidate];
    if (Array.isArray(candidate)) {
        const list = [];
        for (const item of candidate) {
            if (typeof item === "string") {
                list.push(item);
            }
            else if (isSelectOptionDescriptor(item)) {
                list.push({ ...item });
            }
            else {
                throw new PlaywrightError("selectOption: invalid option descriptor");
            }
        }
        return list;
    }
    if (isSelectOptionDescriptor(candidate))
        return [{ ...candidate }];
    throw new PlaywrightError("selectOption: invalid option descriptor");
}
function normalizeSelectOptions(values) {
    return selectOptionList(values).map((item) => typeof item === "string" ? { value: item } : { ...item });
}
function mouseButtonCode(button) {
    switch (button) {
        case "right":
            return 2;
        case "middle":
            return 1;
        case "left":
        case undefined:
            return 0;
        default: {
            const exhaustive = button;
            return exhaustive;
        }
    }
}
function roleStepOptions(options) {
    const result = {};
    if (options?.name !== undefined) {
        result.name = toTextMatchSpec(options.name, options.exact ?? false);
    }
    if (options?.checked !== undefined)
        result.checked = options.checked;
    if (options?.disabled !== undefined)
        result.disabled = options.disabled;
    if (options?.selected !== undefined)
        result.selected = options.selected;
    if (options?.pressed !== undefined)
        result.pressed = options.pressed;
    if (options?.expanded !== undefined)
        result.expanded = options.expanded;
    if (options?.level !== undefined)
        result.level = options.level;
    if (options?.includeHidden !== undefined) {
        result.includeHidden = options.includeHidden;
    }
    return result;
}
function modifierMask(modifiers) {
    let mask = 0;
    for (const modifier of modifiers ?? []) {
        switch (modifier) {
            case "Alt":
                mask |= 1;
                break;
            case "Control":
            case "ControlOrMeta":
                mask |= 2;
                break;
            case "Meta":
                mask |= 4;
                break;
            case "Shift":
                mask |= 8;
                break;
            default: {
                const exhaustive = modifier;
                return exhaustive;
            }
        }
    }
    return mask;
}
function delay(milliseconds) {
    if (milliseconds <= 0)
        return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
class RetryableLocatorError extends PlaywrightError {
    kind;
    constructor(kind, message) {
        super(message);
        this.name = "RetryableLocatorError";
        this.kind = kind;
    }
}
function isRetryableDomError(error) {
    return (error instanceof DomNodeError &&
        (error.code === "stale" || error.code === "missing"));
}
function dedupeHandles(handles) {
    const seen = new Set();
    const result = [];
    for (const handle of handles) {
        const key = handleKey(handle);
        if (seen.has(key))
            continue;
        seen.add(key);
        result.push(handle);
    }
    return result;
}
function roleNodeMatches(node, role, options) {
    if (normalizeRole(node.role) !== normalizeRole(role))
        return false;
    if (node.ignored && options?.includeHidden !== true)
        return false;
    if (options?.name !== undefined &&
        !matchesTextSpec(options.name, node.name ?? "")) {
        return false;
    }
    if (options?.level !== undefined &&
        axIntegerProperty(node, "level") !== options.level) {
        return false;
    }
    if (options?.checked !== undefined &&
        axTristate(node, "checked") !== (options.checked ? "true" : "false")) {
        return false;
    }
    if (options?.selected !== undefined &&
        axTristate(node, "selected") !== (options.selected ? "true" : "false")) {
        return false;
    }
    if (options?.pressed !== undefined &&
        axTristate(node, "pressed") !== (options.pressed ? "true" : "false")) {
        return false;
    }
    if (options?.expanded !== undefined &&
        axTristate(node, "expanded") !== (options.expanded ? "true" : "false")) {
        return false;
    }
    if (options?.disabled !== undefined &&
        axFlag(node, "disabled") !== options.disabled) {
        return false;
    }
    return true;
}
function roleHandles(tab, scope, step) {
    const tree = tab.axTree({
        ...(scope === undefined ? {} : { root: scope }),
        includeIgnored: step.options?.includeHidden ?? false,
        includeText: false,
        includeFrames: false,
        maxNodes: 0,
    });
    const handles = [];
    for (const node of tree.nodes) {
        if (scope !== undefined && sameHandle(node.handle, scope))
            continue;
        if (roleNodeMatches(node, step.role, step.options)) {
            handles.push(node.handle);
        }
    }
    return handles;
}
function nodeAttribute(tab, handle, name) {
    const lower = name.toLowerCase();
    for (const [key, value] of tab.nodeAttributes(handle)) {
        if (key.toLowerCase() === lower)
            return value;
    }
    return undefined;
}
function attributeHandles(tab, scope, name, spec) {
    const handles = [];
    for (const handle of tab.querySelectorAll("*", scope)) {
        const value = nodeAttribute(tab, handle, name);
        if (value !== undefined && matchesTextSpec(spec, value)) {
            handles.push(handle);
        }
    }
    return handles;
}
function textHandles(tab, scope, spec) {
    const tree = tab.axTree({
        ...(scope === undefined ? {} : { root: scope }),
        includeIgnored: false,
        includeText: true,
        includeFrames: false,
        maxNodes: 0,
    });
    const handles = [];
    for (const node of tree.nodes) {
        if (normalizeRole(node.role) !== "statictext")
            continue;
        if (!matchesTextSpec(spec, node.name ?? ""))
            continue;
        if (node.parent === undefined)
            continue;
        handles.push(node.parent);
    }
    return handles;
}
const LABEL_ROLES = new Set([
    "textbox",
    "searchbox",
    "combobox",
    "listbox",
    "checkbox",
    "radio",
    "spinbutton",
    "slider",
    "meter",
    "progressbar",
    "output",
    "button",
]);
function labelHandles(tab, scope, spec) {
    const tree = tab.axTree({
        ...(scope === undefined ? {} : { root: scope }),
        includeIgnored: false,
        includeText: false,
        includeFrames: false,
        maxNodes: 0,
    });
    const handles = [];
    for (const node of tree.nodes) {
        if (scope !== undefined && sameHandle(node.handle, scope))
            continue;
        const role = normalizeRole(node.role);
        if (!LABEL_ROLES.has(role))
            continue;
        if (role === "button" &&
            nodeAttribute(tab, node.handle, "aria-label") === undefined &&
            nodeAttribute(tab, node.handle, "aria-labelledby") === undefined) {
            continue;
        }
        if (matchesTextSpec(spec, node.name ?? ""))
            handles.push(node.handle);
    }
    return handles;
}
function subtreeText(tab, handle) {
    const tree = tab.axTree({
        root: handle,
        includeIgnored: true,
        includeText: true,
        includeFrames: false,
        maxNodes: 0,
    });
    return axNodeText(tree.nodes.filter((node) => node.role === "StaticText" && !sameHandle(node.handle, handle)));
}
function handleMatchesFilter(tab, handle, options) {
    const text = subtreeText(tab, handle);
    if (options.hasText !== undefined && !matchesTextSpec(options.hasText, text)) {
        return false;
    }
    if (options.hasNotText !== undefined &&
        matchesTextSpec(options.hasNotText, text)) {
        return false;
    }
    if (options.has !== undefined &&
        resolveHandleSteps(tab, options.has, [handle]).length === 0) {
        return false;
    }
    if (options.hasNot !== undefined &&
        resolveHandleSteps(tab, options.hasNot, [handle]).length > 0) {
        return false;
    }
    return true;
}
function resolveHandleSteps(tab, steps, initial) {
    let current = [...initial];
    for (const step of steps) {
        switch (step.kind) {
            case "css":
                current = dedupeHandles(current.flatMap((scope) => tab.querySelectorAll(step.selector, scope)));
                break;
            case "role":
                current = dedupeHandles(current.flatMap((scope) => roleHandles(tab, scope, step)));
                break;
            case "testid":
                current = dedupeHandles(current.flatMap((scope) => attributeHandles(tab, scope, step.attribute, step.testId)));
                break;
            case "placeholder":
                current = dedupeHandles(current.flatMap((scope) => attributeHandles(tab, scope, "placeholder", step.text)));
                break;
            case "alt":
                current = dedupeHandles(current.flatMap((scope) => attributeHandles(tab, scope, "alt", step.text)));
                break;
            case "title":
                current = dedupeHandles(current.flatMap((scope) => attributeHandles(tab, scope, "title", step.text)));
                break;
            case "text":
                current = dedupeHandles(current.flatMap((scope) => textHandles(tab, scope, step.text)));
                break;
            case "label":
                current = dedupeHandles(current.flatMap((scope) => labelHandles(tab, scope, step.text)));
                break;
            case "nth": {
                const index = step.index < 0 ? current.length + step.index : step.index;
                const selected = current[index];
                current = selected === undefined ? [] : [selected];
                break;
            }
            case "filter":
                current = current.filter((handle) => handle !== undefined &&
                    handleMatchesFilter(tab, handle, step.options));
                break;
            default: {
                const exhaustive = step;
                return exhaustive;
            }
        }
        if (current.length === 0)
            return [];
    }
    return dedupeHandles(current.filter((handle) => handle !== undefined));
}
function consoleArgText(argument) {
    switch (argument.type) {
        case "string":
            return typeof argument.value === "string" ? argument.value : "";
        case "number":
        case "boolean":
        case "bigint":
        case "undefined":
        case "null":
            return String(argument.value);
        case "object":
            return argument.className ?? "Object";
        case "function":
            return argument.description ?? "function";
        default:
            if (argument.unserializableValue !== undefined) {
                return argument.unserializableValue;
            }
            return typeof argument.value === "string"
                ? argument.value
                : JSON.stringify(argument.value ?? "");
    }
}
export class ConsoleMessageArg {
    #raw;
    constructor(raw) {
        this.#raw = raw;
    }
    jsonValue() {
        return this.#raw.value;
    }
    toString() {
        return consoleArgText(this.#raw);
    }
}
export class ConsoleMessage {
    #type;
    #text;
    #args;
    #page;
    constructor(type, serialized, page) {
        this.#type = type;
        this.#page = page;
        let parsed;
        try {
            parsed = JSON.parse(serialized);
        }
        catch {
            parsed = undefined;
        }
        if (!Array.isArray(parsed)) {
            this.#args = [];
            this.#text = serialized;
            return;
        }
        this.#args = parsed.map((entry) => new ConsoleMessageArg(typeof entry === "object" && entry !== null
            ? entry
            : { value: entry }));
        this.#text = this.#args.map((argument) => argument.toString()).join(" ");
    }
    type() {
        return this.#type;
    }
    text() {
        return this.#text;
    }
    args() {
        return [...this.#args];
    }
    page() {
        return this.#page;
    }
}
export class PlaywrightDialog {
    #kind;
    #message;
    #defaultValue;
    #outcome;
    constructor(kind, message, defaultValue) {
        this.#kind = kind;
        this.#message = message;
        this.#defaultValue = defaultValue;
    }
    type() {
        return this.#kind;
    }
    message() {
        return this.#message;
    }
    defaultValue() {
        return this.#defaultValue;
    }
    async accept(promptText) {
        const value = this.#kind === "alert"
            ? undefined
            : this.#kind === "confirm"
                ? ""
                : (promptText ?? this.#defaultValue);
        this.#outcome = { tag: "accepted", val: value };
    }
    async dismiss() {
        this.#outcome = { tag: "dismissed" };
    }
    outcome() {
        return this.#outcome;
    }
}
class Emitter {
    #listeners = new Map();
    on(event, listener) {
        let listeners = this.#listeners.get(event);
        if (listeners === undefined) {
            listeners = new Set();
            this.#listeners.set(event, listeners);
        }
        listeners.add(listener);
        return this;
    }
    once(event, listener) {
        const wrapper = (argument) => {
            this.off(event, wrapper);
            listener(argument);
        };
        return this.on(event, wrapper);
    }
    off(event, listener) {
        this.#listeners.get(event)?.delete(listener);
        return this;
    }
    removeAllListeners(event) {
        if (event === undefined)
            this.#listeners.clear();
        else
            this.#listeners.delete(event);
        return this;
    }
    listenerCount(event) {
        return this.#listeners.get(event)?.size ?? 0;
    }
    emit(event, argument) {
        const listeners = this.#listeners.get(event);
        if (listeners === undefined)
            return;
        for (const listener of [...listeners]) {
            listener(argument);
        }
    }
}
function urlMatches(target, current) {
    let parsed;
    try {
        parsed = new URL(current);
    }
    catch {
        parsed = new URL(current, "about:blank");
    }
    if (typeof target === "function")
        return target(parsed);
    if (target instanceof RegExp) {
        target.lastIndex = 0;
        return target.test(parsed.href);
    }
    if (target.includes("*")) {
        const pattern = target
            .split("*")
            .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join(".*");
        return new RegExp(`^${pattern}$`).test(parsed.href);
    }
    try {
        return new URL(target, parsed.href).href === parsed.href;
    }
    catch {
        return target === current;
    }
}
export class PlaywrightBrowser {
    raw;
    #defaultTimeoutMs;
    #defaultNavigationTimeoutMs;
    #testIdAttribute;
    #defaultViewport;
    #readFile;
    #contexts = new Set();
    #closed = false;
    constructor(engine, options = {}) {
        this.raw = engine;
        this.#defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.#defaultNavigationTimeoutMs =
            options.defaultNavigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;
        this.#testIdAttribute =
            options.testIdAttribute ?? DEFAULT_TEST_ID_ATTRIBUTE;
        this.#defaultViewport =
            options.defaultViewport === undefined
                ? { ...DEFAULT_VIEWPORT }
                : options.defaultViewport === null
                    ? null
                    : { ...options.defaultViewport };
        this.#readFile = options.readFile;
    }
    async newContext(options = {}) {
        return this.#createContext(options, false);
    }
    async newPage(options = {}) {
        return this.#createContext(options, true).newPage();
    }
    contexts() {
        return [...this.#contexts].filter((context) => !context.isClosed());
    }
    isClosed() {
        return this.#closed || this.raw.isDisposed();
    }
    async close() {
        if (this.#closed)
            return;
        this.#closed = true;
        for (const context of [...this.#contexts])
            await context.close();
        this.#contexts.clear();
        this.raw.dispose();
    }
    #createContext(options, closeWhenEmpty) {
        if (this.isClosed())
            throw new PlaywrightError("browser is closed");
        const createOptions = {};
        if (options.userAgent !== undefined) {
            createOptions.identity = { userAgent: options.userAgent };
        }
        if (options.timezoneId !== undefined) {
            createOptions.timeZone = options.timezoneId;
        }
        if (options.storageState !== undefined) {
            createOptions.storageState = options.storageState;
        }
        const viewport = options.viewport === undefined
            ? this.#defaultViewport === null
                ? null
                : { ...this.#defaultViewport }
            : options.viewport === null
                ? null
                : { ...options.viewport };
        const deviceScaleFactor = options.deviceScaleFactor === undefined
            ? DEFAULT_DEVICE_SCALE_FACTOR
            : validateDeviceScaleFactor(options.deviceScaleFactor);
        let context;
        context = new PlaywrightContext(this.raw.createContext(createOptions), {
            defaultTimeoutMs: this.#defaultTimeoutMs,
            defaultNavigationTimeoutMs: this.#defaultNavigationTimeoutMs,
            testIdAttribute: this.#testIdAttribute,
            viewport,
            deviceScaleFactor,
            closeWhenEmpty,
            onClose: () => {
                this.#contexts.delete(context);
            },
            ...(this.#readFile === undefined ? {} : { readFile: this.#readFile }),
        });
        this.#contexts.add(context);
        return context;
    }
}
export function createPlaywright(engine, options = {}) {
    return new PlaywrightBrowser(engine, options);
}
export class PlaywrightContext extends Emitter {
    raw;
    #defaultTimeoutMs;
    #defaultNavigationTimeoutMs;
    #testIdAttribute;
    #viewport;
    #deviceScaleFactor;
    #closeWhenEmpty;
    #onClose;
    #readFile;
    #pages = new Set();
    #windows = new Map();
    #extraHeaders = [];
    #closed = false;
    constructor(raw, init) {
        super();
        this.raw = raw;
        this.#defaultTimeoutMs = init.defaultTimeoutMs;
        this.#defaultNavigationTimeoutMs = init.defaultNavigationTimeoutMs;
        this.#testIdAttribute = init.testIdAttribute;
        this.#viewport = init.viewport === null ? null : { ...init.viewport };
        this.#deviceScaleFactor = init.deviceScaleFactor;
        this.#closeWhenEmpty = init.closeWhenEmpty;
        this.#onClose = init.onClose;
        this.#readFile = init.readFile;
    }
    async newPage() {
        this.#assertOpen();
        const rawTab = this.raw.openTab("about:blank", "");
        return this.#createPage(rawTab, null);
    }
    pages() {
        this.materializeOpenedTabs();
        this.drainClosedTabs();
        return [...this.#pages].filter((page) => !page.isClosed());
    }
    async setExtraHTTPHeaders(headers) {
        this.#assertOpen();
        this.#extraHeaders = toFetchHeaders(headers);
        for (const page of this.#pages) {
            page.raw.setExtraHeaders(this.#extraHeaders);
        }
    }
    on(event, listener) {
        return super.on(event, listener);
    }
    once(event, listener) {
        return super.once(event, listener);
    }
    off(event, listener) {
        return super.off(event, listener);
    }
    waitForEvent(event, options = {}) {
        const timeoutMs = options.timeout ?? this.#defaultTimeoutMs;
        return new Promise((resolve, reject) => {
            let settled = false;
            const cleanup = () => {
                this.off(event, listener);
                clearTimeout(timer);
            };
            const listener = (argument) => {
                if (settled)
                    return;
                if (options.predicate !== undefined && !options.predicate(argument))
                    return;
                settled = true;
                cleanup();
                resolve(argument);
            };
            const timer = setTimeout(() => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                reject(new PlaywrightTimeoutError(`context.waitForEvent(${String(event)}) timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            this.on(event, listener);
        });
    }
    async cookies(urls) {
        this.#assertOpen();
        const cookies = this.raw.cookies();
        if (urls === undefined)
            return cookies;
        const targets = typeof urls === "string" ? [urls] : urls;
        if (targets.length === 0)
            return [];
        return cookies.filter((cookie) => targets.some((url) => cookieMatchesUrl(cookie, url)));
    }
    async addCookies(cookies) {
        this.#assertOpen();
        const state = this.raw.exportStorageState();
        const merged = new Map();
        for (const cookie of state.cookies) {
            merged.set(cookieKey(cookie), cookie);
        }
        for (const input of cookies) {
            const cookie = toStorageCookie(input);
            merged.set(cookieKey(cookie), cookie);
        }
        const next = {
            cookies: [...merged.values()],
            origins: state.origins,
        };
        if (state.indexedDB !== undefined)
            next.indexedDB = state.indexedDB;
        this.raw.importStorageState(next);
    }
    async clearCookies() {
        this.#assertOpen();
        this.raw.clearCookies();
    }
    async storageState() {
        this.#assertOpen();
        return this.raw.exportStorageState();
    }
    async addInitScript(script, arg) {
        this.#assertOpen();
        const source = await initScriptSource(script, arg, this.#readFile);
        const id = this.raw.addInitScript(source);
        return {
            dispose: async () => {
                if (!this.isClosed())
                    this.raw.removeInitScript(id);
            },
        };
    }
    isClosed() {
        return this.#closed || this.raw.isDisposed();
    }
    async close() {
        if (this.#closed)
            return;
        this.#closed = true;
        for (const page of [...this.#pages])
            await page.close();
        this.#pages.clear();
        this.#windows.clear();
        this.raw.dispose();
        this.emit("close", this);
        this.#onClose();
    }
    materializeOpenedTabs() {
        if (this.isClosed())
            return;
        let opened;
        try {
            opened = this.raw.takeOpenedTabs();
        }
        catch {
            return;
        }
        for (const entry of opened) {
            const opener = entry.opener === undefined
                ? null
                : (this.#windows.get(entry.opener) ?? null);
            const page = this.#createPage(entry.tab, opener);
            if (opener !== null)
                opener.emitPopup(page);
        }
    }
    drainClosedTabs() {
        if (this.isClosed())
            return;
        let closed;
        try {
            closed = this.raw.takeClosedTabs();
        }
        catch {
            return;
        }
        for (const id of closed) {
            const page = this.#windows.get(id);
            if (page === undefined)
                continue;
            page.markClosed();
        }
    }
    registerPage(page, windowId) {
        this.#pages.add(page);
        if (windowId !== null)
            this.#windows.set(windowId, page);
        this.emit("page", page);
    }
    forgetPage(page) {
        this.#pages.delete(page);
        for (const [windowId, candidate] of this.#windows) {
            if (candidate === page)
                this.#windows.delete(windowId);
        }
        if (this.#closeWhenEmpty && this.#pages.size === 0)
            void this.close();
    }
    #createPage(rawTab, opener) {
        rawTab.setDeviceScaleFactor(this.#deviceScaleFactor);
        if (this.#viewport !== null) {
            rawTab.setViewport(this.#viewport.width, this.#viewport.height);
        }
        if (this.#extraHeaders.length > 0) {
            rawTab.setExtraHeaders(this.#extraHeaders);
        }
        const page = new PlaywrightPage(rawTab, {
            context: this,
            defaultTimeoutMs: this.#defaultTimeoutMs,
            defaultNavigationTimeoutMs: this.#defaultNavigationTimeoutMs,
            testIdAttribute: this.#testIdAttribute,
            viewport: this.#viewport === null ? null : { ...this.#viewport },
            opener,
            ...(this.#readFile === undefined ? {} : { readFile: this.#readFile }),
        });
        let windowId = null;
        try {
            windowId = rawTab.windowId();
        }
        catch {
            windowId = null;
        }
        this.registerPage(page, windowId);
        return page;
    }
    #assertOpen() {
        if (this.isClosed())
            throw new PlaywrightError("context is closed");
    }
}
export class PlaywrightFrame {
    #page;
    #id;
    #parent;
    #url;
    #detached = false;
    constructor(page, id) {
        this.#page = page;
        this.#id = id;
        this.#url = "about:blank";
    }
    update(options) {
        this.#parent = options.parent;
        this.#url = options.url;
    }
    id() {
        return this.#id;
    }
    page() {
        return this.#page;
    }
    url() {
        return this.#url;
    }
    name() {
        return "";
    }
    isDetached() {
        return this.#detached || this.#page.isClosed();
    }
    detach() {
        this.#detached = true;
    }
    parentFrame() {
        if (this.#parent === undefined)
            return null;
        return this.#page.frameById(this.#parent);
    }
    childFrames() {
        return this.#page
            .frames()
            .filter((frame) => frame.#parent === this.#id && frame !== this);
    }
    async evaluate(fn, arg) {
        return this.#page.evaluateInFrame(this.#id, fn, arg, this.#page.defaultTimeoutMs());
    }
    async content() {
        return this.evaluate(() => document.documentElement ? document.documentElement.outerHTML : "");
    }
    async title() {
        return this.evaluate(() => document.title);
    }
    locator(selector) {
        return this.#page.frameLocator(this, selector);
    }
}
export class PlaywrightTouchscreen {
    #raw;
    constructor(raw) {
        this.#raw = raw;
    }
    async tap(x, y) {
        this.#raw.dispatchInput({
            tag: "touch-start",
            val: { x, y, button: 0 },
        });
        this.#raw.dispatchInput({
            tag: "touch-end",
            val: { x, y, button: 0 },
        });
        this.#raw.step();
    }
}
export class PlaywrightPage extends Emitter {
    raw;
    keyboard;
    mouse;
    touchscreen;
    #context;
    #testIdAttribute;
    #readFile;
    #opener;
    #bindings = new Map();
    #registeredBindings = new Set();
    #frames = new Map();
    #defaultTimeoutMs;
    #defaultNavigationTimeoutMs;
    #viewport;
    #closed = false;
    constructor(raw, init) {
        super();
        this.raw = raw;
        this.#context = init.context;
        this.#defaultTimeoutMs = init.defaultTimeoutMs;
        this.#defaultNavigationTimeoutMs = init.defaultNavigationTimeoutMs;
        this.#testIdAttribute = init.testIdAttribute;
        this.#viewport = init.viewport === null ? null : { ...init.viewport };
        this.#readFile = init.readFile;
        this.#opener = init.opener;
        this.keyboard = new PlaywrightKeyboard(raw);
        this.mouse = new PlaywrightMouse(raw);
        this.touchscreen = new PlaywrightTouchscreen(raw);
        raw.setEventListener((event) => this.#handleEvent(event));
        raw.setPromptHandler((request) => this.#handlePrompt(request));
        this.#syncFrames(false);
    }
    context() {
        return this.#context;
    }
    opener() {
        return this.#opener;
    }
    emitPopup(page) {
        this.emit("popup", page);
    }
    setDefaultTimeout(timeoutMs) {
        this.#defaultTimeoutMs = timeoutMs;
    }
    setDefaultNavigationTimeout(timeoutMs) {
        this.#defaultNavigationTimeoutMs = timeoutMs;
    }
    defaultTimeoutMs() {
        return this.#defaultTimeoutMs;
    }
    url() {
        return this.raw.url();
    }
    async title() {
        this.#assertOpen();
        return this.raw.title();
    }
    async content() {
        return this.evaluate(() => document.documentElement ? document.documentElement.outerHTML : "");
    }
    viewportSize() {
        return this.#viewport === null ? null : { ...this.#viewport };
    }
    async setViewportSize(viewport) {
        this.#assertOpen();
        this.#viewport = { width: viewport.width, height: viewport.height };
        this.raw.setViewport(viewport.width, viewport.height);
    }
    async setExtraHTTPHeaders(headers) {
        return this.#context.setExtraHTTPHeaders(headers);
    }
    async addInitScript(script, arg) {
        this.#assertOpen();
        const source = await initScriptSource(script, arg, this.#readFile);
        const id = this.raw.addInitScript(source);
        return {
            dispose: async () => {
                if (!this.isClosed())
                    this.raw.removeInitScript(id);
            },
        };
    }
    async exposeBinding(name, callback, options = {}) {
        this.#assertOpen();
        void options;
        this.#bindings.set(bindingKey(name), (source, args) => callback(source, ...args));
        this.#registerBinding(name);
    }
    async exposeFunction(name, callback) {
        this.#assertOpen();
        this.#bindings.set(bindingKey(name), (_source, args) => callback(...args));
        this.#registerBinding(name);
    }
    async goto(url, options) {
        this.#assertOpen();
        const navigation = this.#navigationOptions(options, this.#defaultNavigationTimeoutMs);
        if (url === "about:blank") {
            const blank = await this.raw.mount("about:blank", "", navigation);
            if (!blank.ok) {
                throw new PlaywrightNavigationError(`goto ${JSON.stringify(url)} failed: ${blank.reason}`, blank);
            }
            return null;
        }
        const result = await this.raw.goto(url, navigation);
        if (!result.ok) {
            throw new PlaywrightNavigationError(`goto ${JSON.stringify(url)} failed: ${result.reason}`, result);
        }
        return this.#lastResponse(result);
    }
    async setContent(html, options) {
        this.#assertOpen();
        const result = await this.raw.mount("about:blank", html, this.#navigationOptions(options, this.#defaultNavigationTimeoutMs));
        if (!result.ok) {
            throw new PlaywrightNavigationError(`setContent failed: ${result.reason}`, result);
        }
    }
    async reload(options) {
        this.#assertOpen();
        const result = await this.raw.reload(this.#navigationOptions(options, this.#defaultNavigationTimeoutMs));
        if (!result.ok) {
            throw new PlaywrightNavigationError(`reload ${JSON.stringify(this.raw.url())} failed: ${result.reason}`, result);
        }
        return this.#lastResponse(result);
    }
    async goBack(options) {
        this.#assertOpen();
        if (!this.raw.canGoBack())
            return null;
        const result = await this.raw.back(this.#navigationOptions(options, this.#defaultNavigationTimeoutMs));
        if (!result.ok) {
            throw new PlaywrightNavigationError(`goBack from ${JSON.stringify(this.raw.url())} failed: ${result.reason}`, result);
        }
        return this.#lastResponse(result);
    }
    async goForward(options) {
        this.#assertOpen();
        if (!this.raw.canGoForward())
            return null;
        const result = await this.raw.forward(this.#navigationOptions(options, this.#defaultNavigationTimeoutMs));
        if (!result.ok) {
            throw new PlaywrightNavigationError(`goForward from ${JSON.stringify(this.raw.url())} failed: ${result.reason}`, result);
        }
        return this.#lastResponse(result);
    }
    async waitForLoadState(state, options) {
        this.#assertOpen();
        const timeoutMs = options?.timeout ?? this.#defaultNavigationTimeoutMs;
        const idleOptions = {
            timeoutMs,
            waitUntil: state ?? "load",
        };
        if (options?.signal !== undefined)
            idleOptions.signal = options.signal;
        const result = await this.raw.waitForIdle(idleOptions);
        if (!result.ok) {
            if (result.reason === "timeout") {
                throw new PlaywrightTimeoutError(`waitForLoadState ${state ?? "load"} timed out after ${timeoutMs}ms`);
            }
            throw new PlaywrightNavigationError(`waitForLoadState ${state ?? "load"} failed: ${result.reason}`, result);
        }
    }
    async waitForURL(url, options) {
        this.#assertOpen();
        const timeoutMs = options?.timeout ?? this.#defaultNavigationTimeoutMs;
        const deadline = nowMs() + timeoutMs;
        for (;;) {
            if (options?.signal?.aborted === true) {
                throw new PlaywrightError("waitForURL: aborted");
            }
            if (urlMatches(url, this.raw.url()))
                return;
            const remaining = deadline - nowMs();
            if (remaining <= 0) {
                throw new PlaywrightTimeoutError(`waitForURL timed out after ${timeoutMs}ms`);
            }
            this.raw.step();
            await this.raw.waitForWake(Math.min(remaining, AUTO_WAIT_INTERVAL_MS), options?.signal);
        }
    }
    async waitForSelector(selector, options) {
        const locator = this.locator(selector);
        await locator.waitFor(options);
        return locator;
    }
    async waitForFunction(fn, arg, options) {
        this.#assertOpen();
        const timeoutMs = options?.timeout ?? this.#defaultTimeoutMs;
        const deadline = nowMs() + timeoutMs;
        for (;;) {
            if (options?.signal?.aborted === true) {
                throw new PlaywrightError("waitForFunction: aborted");
            }
            const remaining = deadline - nowMs();
            if (remaining <= 0) {
                throw new PlaywrightTimeoutError(`waitForFunction timed out after ${timeoutMs}ms`);
            }
            const value = await this.#evaluate(0n, fn, arg, Math.max(1, remaining));
            if (value)
                return value;
            this.raw.step();
            await this.raw.waitForWake(Math.min(Math.max(1, deadline - nowMs()), AUTO_WAIT_INTERVAL_MS), options?.signal);
        }
    }
    async waitForTimeout(timeoutMs) {
        this.#assertOpen();
        const deadline = nowMs() + Math.max(0, timeoutMs);
        for (;;) {
            const remaining = deadline - nowMs();
            if (remaining <= 0)
                return;
            this.raw.step();
            await this.raw.waitForWake(Math.min(Math.max(1, deadline - nowMs()), AUTO_WAIT_INTERVAL_MS));
        }
    }
    async waitForEvent(event, options = {}) {
        this.#assertOpen();
        const timeoutMs = options.timeout ?? this.#defaultTimeoutMs;
        return new Promise((resolve, reject) => {
            let settled = false;
            const deadline = nowMs() + timeoutMs;
            const listener = (argument) => {
                if (settled)
                    return;
                if (options.predicate !== undefined && !options.predicate(argument)) {
                    return;
                }
                settled = true;
                this.off(event, listener);
                resolve(argument);
            };
            this.on(event, listener);
            const tick = async () => {
                while (!settled) {
                    if (this.isClosed()) {
                        settled = true;
                        this.off(event, listener);
                        reject(new PlaywrightError(`page.waitForEvent(${String(event)}): page is closed`));
                        return;
                    }
                    const remaining = deadline - nowMs();
                    if (remaining <= 0) {
                        settled = true;
                        this.off(event, listener);
                        reject(new PlaywrightTimeoutError(`page.waitForEvent(${String(event)}) timed out after ${timeoutMs}ms`));
                        return;
                    }
                    this.raw.step();
                    if (event === "frameattached" || event === "framedetached") {
                        this.#syncFrames(true);
                    }
                    await this.raw.waitForWake(Math.min(remaining, AUTO_WAIT_INTERVAL_MS));
                }
            };
            void tick();
        });
    }
    on(event, listener) {
        return super.on(event, listener);
    }
    once(event, listener) {
        return super.once(event, listener);
    }
    off(event, listener) {
        return super.off(event, listener);
    }
    async evaluate(fn, arg) {
        return this.#evaluate(0n, fn, arg, this.#defaultTimeoutMs);
    }
    evaluateInFrame(frameId, fn, arg, timeoutMs) {
        return this.#evaluate(frameId, fn, arg, timeoutMs);
    }
    async screenshot(options) {
        this.#assertOpen();
        const viewport = this.#viewport ?? DEFAULT_VIEWPORT;
        let width = viewport.width;
        let height = viewport.height;
        if (options?.fullPage === true) {
            const size = this.raw.contentSize(0n);
            width = Math.max(width, Math.ceil(size.width));
            height = Math.max(height, Math.ceil(size.height));
        }
        const format = options?.type === "jpeg"
            ? options.quality === undefined
                ? { tag: "jpeg" }
                : { tag: "jpeg", quality: options.quality }
            : { tag: "png" };
        const request = {
            frame: 0n,
            width,
            height,
            format,
            omitBackground: options?.omitBackground ?? false,
        };
        if (options?.clip !== undefined)
            request.clip = options.clip;
        return await this.raw.screenshot(request);
    }
    async ariaSnapshot() {
        this.#assertOpen();
        const tree = this.raw.axTree({
            includeIgnored: false,
            includeText: true,
            includeFrames: false,
            maxNodes: 0,
        });
        return ariaSnapshot(tree);
    }
    async setInputFiles(selector, files, options = {}) {
        this.#assertOpen();
        void options;
        this.raw.setFileInput(selector, toUploadFiles(files), false);
        this.raw.step();
    }
    frames() {
        if (this.isClosed())
            return [...this.#frames.values()];
        this.#syncFrames(false);
        return [...this.#frames.values()].sort((left, right) => left.id() < right.id() ? -1 : left.id() > right.id() ? 1 : 0);
    }
    mainFrame() {
        this.#syncFrames(false);
        const main = this.#frames.get(0n);
        if (main !== undefined)
            return main;
        const first = this.#frames.values().next().value;
        if (first === undefined) {
            throw new PlaywrightError("page has no frames");
        }
        return first;
    }
    frame(nameOrUrl) {
        this.#syncFrames(false);
        if (typeof nameOrUrl === "object" && !(nameOrUrl instanceof RegExp)) {
            const urlSpec = nameOrUrl.url === undefined ? undefined : toTextMatchSpec(nameOrUrl.url, true);
            const nameSpec = nameOrUrl.name === undefined
                ? undefined
                : toTextMatchSpec(nameOrUrl.name, true);
            for (const frame of this.#frames.values()) {
                if (urlSpec !== undefined && !matchesTextSpec(urlSpec, frame.url())) {
                    continue;
                }
                if (nameSpec !== undefined && !matchesTextSpec(nameSpec, frame.name())) {
                    continue;
                }
                return frame;
            }
            return null;
        }
        const spec = toTextMatchSpec(nameOrUrl, true);
        for (const frame of this.#frames.values()) {
            if (matchesTextSpec(spec, frame.url()))
                return frame;
            if (typeof nameOrUrl === "string" && frame.name() === nameOrUrl) {
                return frame;
            }
        }
        return null;
    }
    frameById(id) {
        this.#syncFrames(false);
        return this.#frames.get(id) ?? null;
    }
    locator(selector, options) {
        const base = new PlaywrightLocator(this, parseSelector(selector), this.#testIdAttribute);
        return options === undefined ? base : base.filter(options);
    }
    frameLocator(frame, selector) {
        return new PlaywrightLocator(this, parseSelector(selector), this.#testIdAttribute, frame.id());
    }
    getByRole(role, options) {
        const stepOptions = roleStepOptions(options);
        const step = Object.keys(stepOptions).length === 0
            ? { kind: "role", role }
            : { kind: "role", role, options: stepOptions };
        return this.#locatorStep(step);
    }
    getByText(text, options) {
        return this.#locatorStep({
            kind: "text",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByLabel(text, options) {
        return this.#locatorStep({
            kind: "label",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByPlaceholder(text, options) {
        return this.#locatorStep({
            kind: "placeholder",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByTestId(testId) {
        return this.#locatorStep({
            kind: "testid",
            testId: toTextMatchSpec(testId),
            attribute: this.#testIdAttribute,
        });
    }
    getByAltText(text, options) {
        return this.#locatorStep({
            kind: "alt",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByTitle(text, options) {
        return this.#locatorStep({
            kind: "title",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    click(selector, options) {
        return this.locator(selector).click(options);
    }
    dblclick(selector, options) {
        return this.locator(selector).dblclick(options);
    }
    hover(selector, options) {
        return this.locator(selector).hover(options);
    }
    fill(selector, value, options) {
        return this.locator(selector).fill(value, options);
    }
    press(selector, key, options) {
        return this.locator(selector).press(key, options);
    }
    check(selector, options) {
        return this.locator(selector).check(options);
    }
    uncheck(selector, options) {
        return this.locator(selector).uncheck(options);
    }
    selectOption(selector, values, options) {
        return this.locator(selector).selectOption(values, options);
    }
    textContent(selector) {
        return this.locator(selector).textContent();
    }
    innerText(selector) {
        return this.locator(selector).innerText();
    }
    getAttribute(selector, name) {
        return this.locator(selector).getAttribute(name);
    }
    isVisible(selector) {
        return this.locator(selector).isVisible();
    }
    isChecked(selector) {
        return this.locator(selector).isChecked();
    }
    isDisabled(selector) {
        return this.locator(selector).isDisabled();
    }
    inputValue(selector) {
        return this.locator(selector).inputValue();
    }
    $eval(selector, fn, arg) {
        return this.locator(selector).first().evaluate(fn, arg);
    }
    $$eval(selector, fn, arg) {
        return this.locator(selector).evaluateAll(fn, arg);
    }
    isClosed() {
        return this.#closed || this.raw.isDisposed();
    }
    async close() {
        this.markClosed();
    }
    markClosed() {
        if (this.#closed)
            return;
        this.#closed = true;
        try {
            this.raw.setEventListener(null);
            this.raw.dispose();
        }
        catch {
        }
        this.emit("close", this);
        this.#context.forgetPage(this);
    }
    #registerBinding(name) {
        if (this.#registeredBindings.has(name))
            return;
        this.#registeredBindings.add(name);
        const internal = bindingKey(name);
        this.raw.addBinding(internal);
        const script = `(function () {
  const name = ${JSON.stringify(name)};
  const internal = ${JSON.stringify(internal)};
  window[name] = function () {
    const args = Array.prototype.slice.call(arguments);
    return new Promise(function (resolve, reject) {
      const slots = globalThis.__tbBindings || (globalThis.__tbBindings = Object.create(null));
      globalThis.__tbBindingSequence = (globalThis.__tbBindingSequence || 0) + 1;
      const id = String(globalThis.__tbBindingSequence);
      slots[id] = { resolve: resolve, reject: reject };
      window[internal](JSON.stringify({ id: id, args: args }));
    });
  };
})();`;
        this.raw.addInitScript(script);
        try {
            this.raw.eval(script);
        }
        catch {
        }
    }
    async #dispatchBinding(name, payload, frame) {
        const binding = this.#bindings.get(name);
        if (binding === undefined)
            return;
        let parsed;
        try {
            parsed = JSON.parse(payload);
        }
        catch {
            return;
        }
        if (!isRecord(parsed))
            return;
        const id = parsed.id;
        const args = Array.isArray(parsed.args) ? parsed.args : [];
        if (typeof id !== "string")
            return;
        const source = {
            context: this.#context,
            page: this,
            frame: this.#frames.get(frame) ?? this.mainFrame(),
        };
        const idLiteral = JSON.stringify(id);
        try {
            const result = await binding(source, args);
            const literal = result === undefined ? "undefined" : (JSON.stringify(result) ?? "undefined");
            this.#evalBinding(frame, `slots[${idLiteral}].resolve(${literal});`);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.#evalBinding(frame, `slots[${idLiteral}].reject(new Error(${JSON.stringify(message)}));`);
        }
    }
    #evalBinding(frame, body) {
        if (this.isClosed())
            return;
        try {
            this.raw.evalIn(frame, `(function () {
  const slots = globalThis.__tbBindings;
  if (!slots) return;
  try { ${body} } catch (error) { void error; }
})();`);
        }
        catch {
        }
    }
    #handlePrompt(request) {
        const dialog = new PlaywrightDialog(request.kind, request.message, request.defaultValue ?? "");
        if (this.listenerCount("dialog") > 0) {
            this.emit("dialog", dialog);
        }
        return dialog.outcome() ?? { tag: "dismissed" };
    }
    #handleEvent(event) {
        const type = event.event;
        switch (type.tag) {
            case "console": {
                const [level, text] = type.val;
                this.emit("console", new ConsoleMessage(level, text, this));
                break;
            }
            case "exception-thrown": {
                const error = new Error(type.val.text);
                error.name = "Error";
                this.emit("pageerror", error);
                break;
            }
            case "binding":
                void this.#dispatchBinding(type.val[0], type.val[1], event.frame);
                break;
            case "dom-content-loaded":
                this.#syncFrames(true);
                this.emit("domcontentloaded", this);
                break;
            case "load":
                this.#syncFrames(true);
                this.emit("load", this);
                break;
            case "navigated":
                this.#syncFrames(true);
                break;
            case "frame-added":
            case "frame-removed":
                this.#syncFrames(true);
                break;
            case "window-opened":
                this.#context.materializeOpenedTabs();
                break;
            default:
                break;
        }
    }
    #syncFrames(emitEvents) {
        if (this.isClosed())
            return;
        let infos;
        try {
            infos = this.raw.frames();
        }
        catch {
            return;
        }
        const seen = new Set();
        for (const info of infos) {
            seen.add(info.id);
            let frame = this.#frames.get(info.id);
            if (frame === undefined) {
                frame = new PlaywrightFrame(this, info.id);
                this.#frames.set(info.id, frame);
                if (emitEvents)
                    this.emit("frameattached", frame);
            }
            frame.update(info.parent === undefined
                ? { url: info.url }
                : { parent: info.parent, url: info.url });
        }
        for (const [id, frame] of [...this.#frames]) {
            if (seen.has(id))
                continue;
            this.#frames.delete(id);
            frame.detach();
            if (emitEvents)
                this.emit("framedetached", frame);
        }
    }
    async #evaluate(frameId, fn, arg, timeoutMs) {
        this.#assertOpen();
        const id = nextEvaluateId();
        const argLiteral = arg === undefined ? "undefined" : (JSON.stringify(arg) ?? "undefined");
        const call = typeof fn === "string"
            ? `eval(${JSON.stringify(fn)})`
            : `(${fn.toString()})(arg)`;
        const script = buildEvaluateScript(call, argLiteral, id);
        const budgetMs = Math.max(1, Math.ceil(timeoutMs));
        const first = parseEvaluateOutcome(this.raw.evalBoundedIn(frameId, script, budgetMs));
        if (first.state === "done")
            return first.value;
        if (first.state === "error")
            throw evaluatePageError(first);
        const pollScript = buildEvaluatePollScript(id);
        const deadline = nowMs() + timeoutMs;
        try {
            for (;;) {
                const check = parseEvaluateOutcome(this.raw.evalBoundedIn(frameId, pollScript, budgetMs));
                if (check.state === "done")
                    return check.value;
                if (check.state === "error")
                    throw evaluatePageError(check);
                const remaining = deadline - nowMs();
                if (remaining <= 0) {
                    throw new PlaywrightTimeoutError(`evaluate timed out after ${timeoutMs}ms`);
                }
                this.raw.step();
                await this.raw.waitForWake(Math.min(remaining, EVALUATE_POLL_INTERVAL_MS));
            }
        }
        finally {
            if (!this.isClosed()) {
                this.raw.evalBoundedIn(frameId, pollScript, 1_000);
            }
        }
    }
    #navigationOptions(options, fallbackTimeoutMs) {
        const navigation = {
            timeoutMs: options?.timeout ?? fallbackTimeoutMs,
        };
        if (options?.waitUntil !== undefined) {
            navigation.waitUntil = options.waitUntil;
        }
        if (options?.signal !== undefined)
            navigation.signal = options.signal;
        return navigation;
    }
    #lastResponse(result) {
        const response = this.raw.lastResponse();
        return response === null ? null : new PlaywrightResponse(response, result);
    }
    #locatorStep(step) {
        return new PlaywrightLocator(this, [step], this.#testIdAttribute);
    }
    #assertOpen() {
        if (this.isClosed())
            throw new PlaywrightError("page is closed");
    }
}
export class PlaywrightLocator {
    #page;
    #steps;
    #testIdAttribute;
    #frameId;
    constructor(page, steps, testIdAttribute, frameId = 0n) {
        this.#page = page;
        this.#steps = steps;
        this.#testIdAttribute = testIdAttribute;
        this.#frameId = frameId;
    }
    locator(selector, options) {
        const base = this.#withSteps(parseSelector(selector));
        return options === undefined ? base : base.filter(options);
    }
    getByRole(role, options) {
        const stepOptions = roleStepOptions(options);
        return this.#withStep(Object.keys(stepOptions).length === 0
            ? { kind: "role", role }
            : { kind: "role", role, options: stepOptions });
    }
    getByText(text, options) {
        return this.#withStep({
            kind: "text",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByLabel(text, options) {
        return this.#withStep({
            kind: "label",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByPlaceholder(text, options) {
        return this.#withStep({
            kind: "placeholder",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByTestId(testId) {
        return this.#withStep({
            kind: "testid",
            testId: toTextMatchSpec(testId),
            attribute: this.#testIdAttribute,
        });
    }
    getByAltText(text, options) {
        return this.#withStep({
            kind: "alt",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    getByTitle(text, options) {
        return this.#withStep({
            kind: "title",
            text: toTextMatchSpec(text, options?.exact ?? false),
        });
    }
    first() {
        return this.nth(0);
    }
    last() {
        return this.nth(-1);
    }
    nth(index) {
        return this.#withStep({ kind: "nth", index });
    }
    filter(options) {
        const stepOptions = {};
        if (options.hasText !== undefined) {
            stepOptions.hasText = toTextMatchSpec(options.hasText);
        }
        if (options.hasNotText !== undefined) {
            stepOptions.hasNotText = toTextMatchSpec(options.hasNotText);
        }
        if (options.has !== undefined)
            stepOptions.has = options.has.#steps;
        if (options.hasNot !== undefined) {
            stepOptions.hasNot = options.hasNot.#steps;
        }
        return this.#withStep({ kind: "filter", options: stepOptions });
    }
    async click(options = {}) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(options.force !== true, true));
            const target = this.#boxOf(handle);
            await this.#pointerClick(target.cx, target.cy, mouseButtonCode(options.button), options.clickCount ?? 1, modifierMask(options.modifiers));
            return;
        }
        const target = await this.#pointer(options.force !== true, options);
        await this.#pointerClick(target.cx, target.cy, mouseButtonCode(options.button), 1, modifierMask(options.modifiers));
    }
    async dblclick(options = {}) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(options.force !== true, true));
            const target = this.#boxOf(handle);
            await this.#pointerClick(target.cx, target.cy, mouseButtonCode(options.button), 2, modifierMask(options.modifiers));
            return;
        }
        const target = await this.#pointer(options.force !== true, options);
        await this.#pointerClick(target.cx, target.cy, mouseButtonCode(options.button), 2, modifierMask(options.modifiers));
    }
    async hover(options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(false, true));
            const target = this.#boxOf(handle);
            this.#page.raw.dispatchInput({
                tag: "pointer-move",
                val: {
                    x: target.cx,
                    y: target.cy,
                    button: 0,
                    modifiers: modifierMask(options?.modifiers),
                },
            });
            await this.#pump();
            return;
        }
        const target = await this.#pointer(false, options);
        this.#page.raw.dispatchInput({
            tag: "pointer-move",
            val: {
                x: target.cx,
                y: target.cy,
                button: 0,
                modifiers: modifierMask(options?.modifiers),
            },
        });
        await this.#pump();
    }
    async fill(value, options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => {
                const resolved = this.#singleHandle(true, true);
                if (!this.#stateOf(resolved).editable) {
                    throw new RetryableLocatorError("not-editable", "element is not editable");
                }
                return resolved;
            });
            this.#page.raw.focusNode(handle);
            const selectAll = `(function () {
  const element = document.activeElement;
  if (!element) return;
  if (typeof element.select === "function") {
    element.select();
  } else if (element.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }
})();`;
            this.#page.raw.evalBoundedIn(handle.frame, selectAll, 1_000);
            if (value === "") {
                this.#page.raw.dispatchInput({ tag: "key-down", val: "\uE003" });
                this.#page.raw.dispatchInput({ tag: "key-up", val: "\uE003" });
            }
            else {
                this.#page.raw.dispatchInput({ tag: "insert-text", val: value });
            }
            this.#dispatchChange(handle.frame);
            await this.#pump();
            return;
        }
        await this.#waitOperation({
            kind: "prepareFill",
            strict: true,
            mode: "select-all",
        }, options);
        if (value === "") {
            this.#page.raw.dispatchInput({ tag: "key-down", val: "\uE003" });
            this.#page.raw.dispatchInput({ tag: "key-up", val: "\uE003" });
        }
        else {
            this.#page.raw.dispatchInput({ tag: "insert-text", val: value });
        }
        await this.#waitOperation({ kind: "dispatchChange", strict: true }, options);
        await this.#pump();
    }
    async clear(options) {
        await this.fill("", options);
    }
    async press(key, options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(true, false));
            this.#page.raw.focusNode(handle);
            await this.#page.keyboard.press(key, {
                ...(options?.modifiers === undefined
                    ? {}
                    : { modifiers: options.modifiers }),
            });
            return;
        }
        await this.#waitOperation({ kind: "focus", strict: true }, options);
        await this.#page.keyboard.press(key, {
            ...(options?.modifiers === undefined
                ? {}
                : { modifiers: options.modifiers }),
        });
    }
    async pressSequentially(text, options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(true, true));
            this.#page.raw.focusNode(handle);
            await this.#page.keyboard.type(text);
            return;
        }
        await this.#waitOperation({ kind: "prepareFill", strict: true, mode: "caret-end" }, options);
        await this.#page.keyboard.type(text);
    }
    async check(options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(true, true));
            if (this.#stateOf(handle).checked === true)
                return;
            const target = this.#boxOf(handle);
            await this.#pointerClick(target.cx, target.cy, 0, 1, modifierMask(options?.modifiers));
            return;
        }
        const target = await this.#pointer(true, options);
        if (target.checked)
            return;
        await this.#pointerClick(target.cx, target.cy, 0, 1, modifierMask(options?.modifiers));
    }
    async uncheck(options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(true, true));
            if (this.#stateOf(handle).checked !== true)
                return;
            const target = this.#boxOf(handle);
            await this.#pointerClick(target.cx, target.cy, 0, 1, modifierMask(options?.modifiers));
            return;
        }
        const target = await this.#pointer(true, options);
        if (!target.checked)
            return;
        await this.#pointerClick(target.cx, target.cy, 0, 1, modifierMask(options?.modifiers));
    }
    async selectOption(values, options) {
        const matchers = normalizeSelectOptions(values);
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(true, true));
            this.#page.raw.focusNode(handle);
            const script = `(function (matchers) {
  const element = document.activeElement;
  if (!element || element.localName !== "select") {
    throw new Error("element is not a select");
  }
  const options = element.options;
  const selected = [];
  const seen = new Set();
  for (let matcherIndex = 0; matcherIndex < matchers.length; matcherIndex += 1) {
    const matcher = matchers[matcherIndex] || {};
    let found = null;
    for (let optionIndex = 0; optionIndex < options.length; optionIndex += 1) {
      const option = options[optionIndex];
      if (matcher.value !== undefined && option.value === matcher.value) {
        found = option;
        break;
      }
      if (matcher.value === undefined && matcher.label !== undefined && option.label === matcher.label) {
        found = option;
        break;
      }
      if (matcher.value === undefined && matcher.label === undefined && matcher.index !== undefined && optionIndex === matcher.index) {
        found = option;
        break;
      }
    }
    if (found && !seen.has(found)) {
      seen.add(found);
      selected.push(found);
    }
  }
  if (selected.length === 0 && matchers.length > 0) {
    throw new Error("no matching option found");
  }
  if (!element.multiple) {
    for (let index = 0; index < options.length; index += 1) {
      options[index].selected = false;
    }
  }
  const result = [];
  for (let index = 0; index < selected.length; index += 1) {
    selected[index].selected = true;
    result.push(selected[index].value);
  }
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return JSON.stringify(result);
})(${JSON.stringify(matchers)})`;
            const result = this.#page.raw.evalBoundedIn(handle.frame, script, 2_000);
            await this.#pump();
            return stringArray(JSON.parse(result));
        }
        const outcome = await this.#waitOperation({
            kind: "selectOption",
            strict: true,
            values: matchers,
        }, options);
        await this.#pump();
        return stringArray(outcome);
    }
    async focus(options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(false, false, false));
            this.#page.raw.focusNode(handle);
            return;
        }
        await this.#waitOperation({ kind: "focus", strict: true }, options);
    }
    async scrollIntoViewIfNeeded(options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(options, () => this.#singleHandle(false, false));
            this.#page.raw.scrollIntoView(handle);
            return;
        }
        await this.#waitOperation({ kind: "scrollIntoView", strict: true }, options);
    }
    async setInputFiles(files, options = {}) {
        const selector = this.#singleCssSelector();
        if (selector === null) {
            throw new PlaywrightError("locator.setInputFiles requires a single CSS selector");
        }
        await this.#page.setInputFiles(selector, files, options);
    }
    async waitFor(options = {}) {
        if (this.#usesHandles()) {
            await this.#waitForHandleState(options);
            return;
        }
        const state = options.state ?? "visible";
        const timeoutMs = options.timeout ?? this.#page.defaultTimeoutMs();
        const deadline = nowMs() + timeoutMs;
        for (;;) {
            if (options.signal?.aborted === true) {
                throw new PlaywrightError(`locator ${describeSteps(this.#steps)}: aborted`);
            }
            const outcome = this.#run({ kind: "inspect", strict: false });
            const present = outcome.ok;
            if (!outcome.ok && outcome.kind !== "missing") {
                throw locatorError(this.#steps, outcome);
            }
            const visible = outcome.ok && inspectValue(outcome.value).visible;
            switch (state) {
                case "attached":
                    if (present)
                        return;
                    break;
                case "detached":
                    if (!present)
                        return;
                    break;
                case "visible":
                    if (visible)
                        return;
                    break;
                case "hidden":
                    if (!visible)
                        return;
                    break;
                default: {
                    const exhaustive = state;
                    return exhaustive;
                }
            }
            const remaining = deadline - nowMs();
            if (remaining <= 0) {
                throw new PlaywrightTimeoutError(`locator ${describeSteps(this.#steps)}: timeout ${timeoutMs}ms exceeded waiting for state ${state}`);
            }
            this.#page.raw.step();
            await this.#page.raw.waitForWake(Math.min(remaining, AUTO_WAIT_INTERVAL_MS), options.signal);
        }
    }
    async textContent() {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(undefined, () => this.#singleHandle(false, false, false));
            return subtreeText(this.#page.raw, handle);
        }
        return (await this.#inspect()).textContent;
    }
    async innerText() {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(undefined, () => this.#singleHandle(false, false, false));
            return subtreeText(this.#page.raw, handle);
        }
        return (await this.#inspect()).innerText;
    }
    async innerHTML() {
        if (this.#usesHandles()) {
            throw new PlaywrightError("locator.innerHTML is not supported for role locators");
        }
        return (await this.#inspect()).innerHTML;
    }
    async inputValue() {
        if (this.#usesHandles()) {
            const state = this.#stateOf(await this.#withAutoWait(undefined, () => this.#singleHandle(false, false, false)));
            return state.value ?? "";
        }
        return (await this.#inspect()).value ?? "";
    }
    async getAttribute(name) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(undefined, () => this.#singleHandle(false, false, false));
            return nodeAttribute(this.#page.raw, handle, name) ?? null;
        }
        const outcome = await this.#waitOperation({ kind: "getAttribute", name, strict: true }, undefined);
        return typeof outcome === "string" ? outcome : null;
    }
    async boundingBox() {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(undefined, () => this.#singleHandle(false, false, false));
            return this.#page.raw.nodeBox(handle);
        }
        return (await this.#inspect()).box;
    }
    async evaluate(fn, arg) {
        if (this.#usesHandles()) {
            throw new PlaywrightError("locator.evaluate is not supported for role locators");
        }
        const outcome = await this.#waitOperation({
            kind: "evaluate",
            strict: true,
            fnSource: fn.toString(),
            argJson: JSON.stringify(arg ?? null) ?? "null",
        }, undefined);
        return outcome;
    }
    async evaluateAll(fn, arg) {
        if (this.#usesHandles()) {
            throw new PlaywrightError("locator.evaluateAll is not supported for role locators");
        }
        const outcome = await this.#waitOperation({
            kind: "evaluateAll",
            fnSource: fn.toString(),
            argJson: JSON.stringify(arg ?? null) ?? "null",
        }, undefined);
        return outcome;
    }
    async isVisible() {
        if (this.#usesHandles()) {
            const handles = this.#resolveHandles();
            if (handles.length === 0)
                return false;
            const handle = this.#strictHandle(handles);
            const state = this.#stateOf(handle);
            const box = this.#page.raw.nodeBox(handle);
            return (state.visible &&
                box !== null &&
                box.width > 0 &&
                box.height > 0);
        }
        const outcome = this.#run({ kind: "inspect", strict: false });
        if (!outcome.ok) {
            if (outcome.kind === "missing")
                return false;
            throw locatorError(this.#steps, outcome);
        }
        return inspectValue(outcome.value).visible;
    }
    async isHidden() {
        return !(await this.isVisible());
    }
    async isEnabled() {
        if (this.#usesHandles()) {
            const handles = this.#resolveHandles();
            if (handles.length === 0)
                return false;
            return this.#stateOf(this.#strictHandle(handles)).enabled;
        }
        const outcome = this.#run({ kind: "inspect", strict: false });
        if (!outcome.ok) {
            if (outcome.kind === "missing")
                return false;
            throw locatorError(this.#steps, outcome);
        }
        return inspectValue(outcome.value).enabled;
    }
    async isDisabled() {
        if (this.#usesHandles()) {
            const handles = this.#resolveHandles();
            if (handles.length === 0)
                return false;
            return !this.#stateOf(this.#strictHandle(handles)).enabled;
        }
        const outcome = this.#run({ kind: "inspect", strict: false });
        if (!outcome.ok) {
            if (outcome.kind === "missing")
                return false;
            throw locatorError(this.#steps, outcome);
        }
        return !inspectValue(outcome.value).enabled;
    }
    async isChecked() {
        if (this.#usesHandles()) {
            const handles = this.#resolveHandles();
            if (handles.length === 0)
                return false;
            return this.#stateOf(this.#strictHandle(handles)).checked === true;
        }
        const outcome = this.#run({ kind: "inspect", strict: false });
        if (!outcome.ok) {
            if (outcome.kind === "missing")
                return false;
            throw locatorError(this.#steps, outcome);
        }
        return inspectValue(outcome.value).checked;
    }
    async count() {
        if (this.#usesHandles()) {
            return this.#resolveHandles().length;
        }
        return numberValue(await this.#waitOperation({ kind: "count" }, undefined));
    }
    async all() {
        const total = await this.count();
        return Array.from({ length: total }, (_, index) => this.nth(index));
    }
    async allTextContents() {
        if (this.#usesHandles()) {
            return this.#resolveHandles().map((handle) => subtreeText(this.#page.raw, handle));
        }
        return stringArray(await this.#waitOperation({ kind: "allTextContents" }, undefined));
    }
    async allInnerTexts() {
        if (this.#usesHandles()) {
            return this.#resolveHandles().map((handle) => subtreeText(this.#page.raw, handle));
        }
        return stringArray(await this.#waitOperation({ kind: "allInnerTexts" }, undefined));
    }
    async screenshot(options) {
        if (this.#usesHandles()) {
            const handle = await this.#withAutoWait(undefined, () => this.#singleHandle(false, true));
            const box = this.#boxOf(handle);
            return this.#page.screenshot({
                ...(options ?? {}),
                clip: {
                    x: box.x,
                    y: box.y,
                    width: box.width,
                    height: box.height,
                },
            });
        }
        const target = await this.#pointer(false, undefined);
        return this.#page.screenshot({
            ...(options ?? {}),
            clip: {
                x: target.x,
                y: target.y,
                width: target.width,
                height: target.height,
            },
        });
    }
    async ariaSnapshot() {
        const handle = this.#usesHandles()
            ? await this.#withAutoWait(undefined, () => this.#singleHandle(false, false, false))
            : this.#singleCssHandle();
        const tree = this.#page.raw.axTree({
            root: handle,
            includeIgnored: false,
            includeText: true,
            includeFrames: false,
            maxNodes: 0,
        });
        return ariaSnapshot(tree);
    }
    #usesHandles() {
        return this.#steps.some((step) => step.kind === "role" || step.kind === "label");
    }
    #singleCssSelector() {
        const first = this.#steps[0];
        if (this.#steps.length !== 1 || first === undefined)
            return null;
        return first.kind === "css" ? first.selector : null;
    }
    #singleCssHandle() {
        const handles = resolveHandleSteps(this.#page.raw, this.#steps, [undefined]);
        const handle = handles[0];
        if (handle === undefined) {
            throw new PlaywrightError(`locator ${describeSteps(this.#steps)}: no matching element`);
        }
        return handle;
    }
    #resolveHandles() {
        try {
            return resolveHandleSteps(this.#page.raw, this.#steps, [undefined]);
        }
        catch (error) {
            if (isRetryableDomError(error)) {
                throw new RetryableLocatorError("stale", "document changed");
            }
            throw error;
        }
    }
    #strictHandle(handles) {
        const handle = handles[0];
        if (handle === undefined) {
            throw new PlaywrightError(`locator ${describeSteps(this.#steps)}: no matching element`);
        }
        if (handles.length > 1) {
            throw new PlaywrightStrictModeError(`locator ${describeSteps(this.#steps)}: strict mode violation: ${handles.length} elements match`, handles.length);
        }
        return handle;
    }
    #stateOf(handle) {
        try {
            return this.#page.raw.nodeState(handle);
        }
        catch (error) {
            if (isRetryableDomError(error)) {
                throw new RetryableLocatorError("stale", "element handle is stale");
            }
            throw error;
        }
    }
    #boxOf(handle) {
        let box;
        try {
            box = this.#page.raw.nodeBox(handle);
        }
        catch (error) {
            if (isRetryableDomError(error)) {
                throw new RetryableLocatorError("stale", "element handle is stale");
            }
            throw error;
        }
        if (box === null || box.width <= 0 || box.height <= 0) {
            throw new RetryableLocatorError("zero-box", "element has no box");
        }
        return {
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            cx: box.x + box.width / 2,
            cy: box.y + box.height / 2,
        };
    }
    #singleHandle(requireEnabled, scroll, requireVisible = true) {
        const handles = this.#resolveHandles();
        if (handles.length === 0) {
            throw new RetryableLocatorError("missing", "no matching element");
        }
        const handle = this.#strictHandle(handles);
        const state = this.#stateOf(handle);
        if (requireEnabled && !state.enabled) {
            throw new RetryableLocatorError("disabled", "element is disabled");
        }
        if (requireVisible) {
            if (!state.visible) {
                throw new RetryableLocatorError("hidden", "element is not visible");
            }
            this.#boxOf(handle);
        }
        if (scroll)
            this.#page.raw.scrollIntoView(handle);
        return handle;
    }
    async #withAutoWait(options, run) {
        const timeoutMs = options?.timeout ?? this.#page.defaultTimeoutMs();
        const deadline = nowMs() + timeoutMs;
        for (;;) {
            if (options?.signal?.aborted === true) {
                throw new PlaywrightError(`locator ${describeSteps(this.#steps)}: aborted`);
            }
            try {
                return run();
            }
            catch (error) {
                if (!(error instanceof RetryableLocatorError))
                    throw error;
                const remaining = deadline - nowMs();
                if (remaining <= 0) {
                    throw new PlaywrightTimeoutError(`locator ${describeSteps(this.#steps)}: timeout ${timeoutMs}ms exceeded`);
                }
                this.#page.raw.step();
                await this.#page.raw.waitForWake(Math.min(remaining, AUTO_WAIT_INTERVAL_MS), options?.signal);
            }
        }
    }
    async #waitForHandleState(options) {
        const state = options.state ?? "visible";
        const timeoutMs = options.timeout ?? this.#page.defaultTimeoutMs();
        const deadline = nowMs() + timeoutMs;
        for (;;) {
            if (options.signal?.aborted === true) {
                throw new PlaywrightError(`locator ${describeSteps(this.#steps)}: aborted`);
            }
            const handles = this.#resolveHandles();
            const present = handles.length > 0;
            const visible = present &&
                handles.some((handle) => {
                    try {
                        const value = this.#stateOf(handle);
                        const box = this.#page.raw.nodeBox(handle);
                        return (value.visible &&
                            box !== null &&
                            box.width > 0 &&
                            box.height > 0);
                    }
                    catch (error) {
                        if (isRetryableDomError(error))
                            return false;
                        throw error;
                    }
                });
            switch (state) {
                case "attached":
                    if (present)
                        return;
                    break;
                case "detached":
                    if (!present)
                        return;
                    break;
                case "visible":
                    if (visible)
                        return;
                    break;
                case "hidden":
                    if (!visible)
                        return;
                    break;
                default: {
                    const exhaustive = state;
                    return exhaustive;
                }
            }
            const remaining = deadline - nowMs();
            if (remaining <= 0) {
                throw new PlaywrightTimeoutError(`locator ${describeSteps(this.#steps)}: timeout ${timeoutMs}ms exceeded waiting for state ${state}`);
            }
            this.#page.raw.step();
            await this.#page.raw.waitForWake(Math.min(remaining, AUTO_WAIT_INTERVAL_MS), options.signal);
        }
    }
    #dispatchChange(frame) {
        try {
            this.#page.raw.evalBoundedIn(frame, `(function () {
  const element = document.activeElement;
  if (element) element.dispatchEvent(new Event("change", { bubbles: true }));
})();`, 1_000);
        }
        catch {
        }
    }
    #withStep(step) {
        return new _a(this.#page, [...this.#steps, step], this.#testIdAttribute, this.#frameId);
    }
    #withSteps(steps) {
        return new _a(this.#page, [...this.#steps, ...steps], this.#testIdAttribute, this.#frameId);
    }
    async #pointer(requireEnabled, options) {
        const outcome = await this.#waitOperation({
            kind: "preparePointer",
            strict: true,
            requireEnabled,
            scroll: true,
        }, options);
        return pointerTarget(outcome);
    }
    async #pointerClick(x, y, button, clickCount, modifiers) {
        this.#page.raw.dispatchInput({
            tag: "pointer-move",
            val: { x, y, button, modifiers },
        });
        if (clickCount === 2) {
            this.#page.raw.dispatchInput({
                tag: "double-click",
                val: { x, y, button, modifiers },
            });
        }
        else {
            this.#page.raw.dispatchInput({
                tag: "pointer-down",
                val: { x, y, button, modifiers },
            });
            this.#page.raw.dispatchInput({
                tag: "pointer-up",
                val: { x, y, button, modifiers },
            });
        }
        await this.#pump();
    }
    async #pump() {
        const result = this.#page.raw.step();
        if (result.inFlight > 0) {
            await this.#page.raw.waitForWake(SETTLE_INTERVAL_MS);
            this.#page.raw.step();
        }
    }
    async #inspect() {
        return inspectValue(await this.#waitOperation({ kind: "inspect", strict: true }, undefined));
    }
    #run(operation) {
        const source = compileLocatorScript(this.#steps, operation);
        const raw = this.#page.raw.evalBoundedIn(this.#frameId, source, Math.max(1, Math.ceil(this.#page.defaultTimeoutMs())));
        let parsed;
        try {
            parsed = JSON.parse(raw);
        }
        catch {
            throw new PlaywrightError(`locator ${describeSteps(this.#steps)}: invalid evaluation result`);
        }
        return parseLocatorOutcome(parsed);
    }
    async #waitOperation(operation, options) {
        const timeoutMs = options?.timeout ?? this.#page.defaultTimeoutMs();
        const deadline = nowMs() + timeoutMs;
        for (;;) {
            if (options?.signal?.aborted === true) {
                throw new PlaywrightError(`locator ${describeSteps(this.#steps)}: aborted`);
            }
            const outcome = this.#run(operation);
            if (outcome.ok)
                return outcome.value;
            if (!RETRYABLE_LOCATOR_KINDS.has(outcome.kind)) {
                throw locatorError(this.#steps, outcome);
            }
            const remaining = deadline - nowMs();
            if (remaining <= 0) {
                throw new PlaywrightTimeoutError(`locator ${describeSteps(this.#steps)}: timeout ${timeoutMs}ms exceeded during ${operation.kind}`);
            }
            this.#page.raw.step();
            await this.#page.raw.waitForWake(Math.min(remaining, AUTO_WAIT_INTERVAL_MS), options?.signal);
        }
    }
}
_a = PlaywrightLocator;
export class PlaywrightKeyboard {
    #raw;
    constructor(raw) {
        this.#raw = raw;
    }
    async down(key) {
        this.#raw.dispatchInput({
            tag: "key-down",
            val: mapKeyToWebDriver(key),
        });
    }
    async up(key) {
        this.#raw.dispatchInput({
            tag: "key-up",
            val: mapKeyToWebDriver(key),
        });
    }
    async press(chord, options = {}) {
        const parsed = parseKeyChord(chord);
        const modifiers = new Set(parsed.modifiers);
        for (const modifier of options.modifiers ?? []) {
            modifiers.add(mapKeyToWebDriver(modifier));
        }
        for (const modifier of modifiers) {
            this.#raw.dispatchInput({ tag: "key-down", val: modifier });
        }
        this.#raw.dispatchInput({ tag: "key-down", val: parsed.key });
        this.#raw.dispatchInput({ tag: "key-up", val: parsed.key });
        for (const modifier of [...modifiers].reverse()) {
            this.#raw.dispatchInput({ tag: "key-up", val: modifier });
        }
        this.#raw.step();
    }
    async type(text, options = {}) {
        for (const character of Array.from(text)) {
            this.#raw.dispatchInput({ tag: "key-down", val: character });
            this.#raw.dispatchInput({ tag: "key-up", val: character });
            if (options.delay !== undefined && options.delay > 0) {
                await delay(options.delay);
            }
        }
    }
    async insertText(text) {
        this.#raw.dispatchInput({ tag: "insert-text", val: text });
    }
}
export class PlaywrightMouse {
    #raw;
    #x = 0;
    #y = 0;
    constructor(raw) {
        this.#raw = raw;
    }
    async move(x, y) {
        this.#x = x;
        this.#y = y;
        this.#raw.dispatchInput({
            tag: "pointer-move",
            val: { x, y, button: 0 },
        });
    }
    async down(options = {}) {
        this.#raw.dispatchInput({
            tag: "pointer-down",
            val: {
                x: this.#x,
                y: this.#y,
                button: mouseButtonCode(options.button),
                modifiers: modifierMask(options.modifiers),
            },
        });
    }
    async up(options = {}) {
        this.#raw.dispatchInput({
            tag: "pointer-up",
            val: {
                x: this.#x,
                y: this.#y,
                button: mouseButtonCode(options.button),
                modifiers: modifierMask(options.modifiers),
            },
        });
    }
    async click(x, y, options = {}) {
        this.#x = x;
        this.#y = y;
        const button = mouseButtonCode(options.button);
        const modifiers = modifierMask(options.modifiers);
        this.#raw.dispatchInput({
            tag: "pointer-move",
            val: { x, y, button, modifiers },
        });
        if ((options.clickCount ?? 1) === 2) {
            this.#raw.dispatchInput({
                tag: "double-click",
                val: { x, y, button, modifiers },
            });
        }
        else {
            this.#raw.dispatchInput({
                tag: "pointer-down",
                val: { x, y, button, modifiers },
            });
            this.#raw.dispatchInput({
                tag: "pointer-up",
                val: { x, y, button, modifiers },
            });
        }
        this.#raw.step();
    }
    async dblclick(x, y, options = {}) {
        this.#x = x;
        this.#y = y;
        const button = mouseButtonCode(options.button);
        const modifiers = modifierMask(options.modifiers);
        this.#raw.dispatchInput({
            tag: "pointer-move",
            val: { x, y, button, modifiers },
        });
        this.#raw.dispatchInput({
            tag: "double-click",
            val: { x, y, button, modifiers },
        });
        this.#raw.step();
    }
    async wheel(deltaX, deltaY) {
        this.#raw.dispatchInput({
            tag: "wheel",
            val: { x: this.#x, y: this.#y, deltaX, deltaY },
        });
    }
}
//# sourceMappingURL=playwright.js.map