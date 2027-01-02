/** @module Interface tinybrowser:browser/types@0.9.0 **/
export interface Header {
  name: string,
  value: string,
}
export interface FetchRequest {
  id: bigint,
  owner: bigint,
  method: string,
  url: string,
  headers: Array<Header>,
  body?: Uint8Array,
  timeoutMs?: bigint,
  maxBodyBytes: bigint,
}
/**
 * # Variants
 * 
 * ## `"alert"`
 * 
 * ## `"confirm"`
 * 
 * ## `"prompt"`
 */
export type PromptKind = "alert" | "confirm" | "prompt";
export type PromptOutcome = PromptOutcomeAccepted | PromptOutcomeDismissed;
export interface PromptOutcomeAccepted {
  tag: 'accepted',
  val: string | undefined,
}
export interface PromptOutcomeDismissed {
  tag: 'dismissed',
}
/**
 * # Variants
 * 
 * ## `"dns"`
 * 
 * ## `"connect"`
 * 
 * ## `"tls"`
 * 
 * ## `"timeout"`
 * 
 * ## `"limit"`
 * 
 * ## `"queue-full"`
 * 
 * ## `"cancelled"`
 */
export type FetchError = "dns" | "connect" | "tls" | "timeout" | "limit" | "queue-full" | "cancelled";
export interface FetchResponse {
  status: number,
  http2: boolean,
  headers: Array<Header>,
  body: Uint8Array,
}
export type IdentitySpec = IdentitySpecTinybrowser | IdentitySpecChrome | IdentitySpecCustom;
export interface IdentitySpecTinybrowser {
  tag: 'tinybrowser',
}
export interface IdentitySpecChrome {
  tag: 'chrome',
}
export interface IdentitySpecCustom {
  tag: 'custom',
  val: string,
}
