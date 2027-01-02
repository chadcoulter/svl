import type { TextMatchSpec } from "./playwright-selectors.js";
import type { AxNode, AxProperty, AxPropertyValue, AxTree, NodeHandle } from "./types.js";
export declare function normalizeWhitespace(text: string): string;
export declare function matchesTextSpec(spec: TextMatchSpec | undefined, text: string): boolean;
export declare function handleKey(handle: NodeHandle): string;
export declare function sameHandle(left: NodeHandle, right: NodeHandle): boolean;
export declare function axProperty(node: AxNode, name: string): AxPropertyValue | undefined;
export declare function axFlag(node: AxNode, name: string): boolean;
export declare function axTextProperty(node: AxNode, name: string): string | undefined;
export declare function axIntegerProperty(node: AxNode, name: string): number | undefined;
export declare function axTristate(node: AxNode, name: string): "true" | "false" | "mixed" | undefined;
export declare function normalizeRole(role: string): string;
export declare function axNodeText(nodes: readonly AxNode[]): string;
export declare function axSubtreeText(tree: AxTree, root: NodeHandle | undefined): string;
export interface AriaSnapshotOptions {
    root?: NodeHandle;
}
export declare function ariaSnapshot(tree: AxTree, options?: AriaSnapshotOptions): string;
export declare function axPropertyDebug(property: AxProperty): unknown;
//# sourceMappingURL=playwright-ax.d.ts.map