export type TextMatchSpec = {
    kind: "string";
    value: string;
    exact: boolean;
} | {
    kind: "regex";
    source: string;
    flags: string;
};
export declare function toTextMatchSpec(input: string | RegExp, exact?: boolean): TextMatchSpec;
export interface RoleStepOptions {
    name?: TextMatchSpec;
    checked?: boolean;
    disabled?: boolean;
    selected?: boolean;
    pressed?: boolean;
    expanded?: boolean;
    level?: number;
    includeHidden?: boolean;
}
export interface FilterStepOptions {
    hasText?: TextMatchSpec;
    hasNotText?: TextMatchSpec;
    has?: readonly LocatorStep[];
    hasNot?: readonly LocatorStep[];
}
export type LocatorStep = {
    kind: "css";
    selector: string;
} | {
    kind: "role";
    role: string;
    options?: RoleStepOptions;
} | {
    kind: "text";
    text: TextMatchSpec;
} | {
    kind: "label";
    text: TextMatchSpec;
} | {
    kind: "placeholder";
    text: TextMatchSpec;
} | {
    kind: "alt";
    text: TextMatchSpec;
} | {
    kind: "title";
    text: TextMatchSpec;
} | {
    kind: "testid";
    testId: TextMatchSpec;
    attribute: string;
} | {
    kind: "nth";
    index: number;
} | {
    kind: "filter";
    options: FilterStepOptions;
};
export type LocatorOperation = {
    kind: "count";
} | {
    kind: "allTextContents";
} | {
    kind: "allInnerTexts";
} | {
    kind: "inspect";
    strict: boolean;
} | {
    kind: "getAttribute";
    name: string;
    strict: boolean;
} | {
    kind: "preparePointer";
    strict: boolean;
    requireEnabled: boolean;
    scroll: boolean;
} | {
    kind: "prepareFill";
    strict: boolean;
    mode: "select-all" | "caret-end";
} | {
    kind: "dispatchChange";
    strict: boolean;
} | {
    kind: "selectOption";
    strict: boolean;
    values: readonly {
        value?: string;
        label?: string;
        index?: number;
    }[];
} | {
    kind: "focus";
    strict: boolean;
} | {
    kind: "scrollIntoView";
    strict: boolean;
} | {
    kind: "evaluate";
    strict: boolean;
    fnSource: string;
    argJson: string;
} | {
    kind: "evaluateAll";
    fnSource: string;
    argJson: string;
};
export declare function parseSelector(selector: string): LocatorStep[];
export declare function compileLocatorScript(steps: readonly LocatorStep[], operation: LocatorOperation): string;
//# sourceMappingURL=playwright-selectors.d.ts.map