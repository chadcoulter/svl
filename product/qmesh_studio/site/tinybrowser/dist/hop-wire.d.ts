export interface HopResponseMetadata {
    status: number;
    http2: boolean;
    headers: Array<[string, string]>;
}
export interface HopErrorMetadata {
    error: string;
}
export type HopFrameMetadata = HopResponseMetadata | HopErrorMetadata;
export interface HopFrame {
    metadata: HopFrameMetadata;
    body: Uint8Array;
}
export declare function encodeHopFrame(metadata: HopFrameMetadata, body: Uint8Array): Uint8Array<ArrayBuffer>;
export declare function decodeHopFrame(bytes: Uint8Array): HopFrame | null;
export declare function encodeBase64(bytes: Uint8Array): string;
//# sourceMappingURL=hop-wire.d.ts.map