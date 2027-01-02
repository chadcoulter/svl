/** @module Interface tinybrowser:browser/host@0.9.0 **/
export function startFetch(request: FetchRequest): boolean;
export function cancelFetch(id: bigint): void;
export function userPrompt(frame: bigint, kind: PromptKind, message: string, defaultValue: string | undefined): PromptOutcome;
export type FetchRequest = import('./tinybrowser-browser-types.js').FetchRequest;
export type PromptKind = import('./tinybrowser-browser-types.js').PromptKind;
export type PromptOutcome = import('./tinybrowser-browser-types.js').PromptOutcome;
