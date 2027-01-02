// https://w3c.github.io/webdriver/#keyboard-actions
const KEY_CODEPOINTS = new Map([
    ["Backspace", "\uE003"],
    ["Tab", "\uE004"],
    ["Clear", "\uE005"],
    ["Enter", "\uE006"],
    ["Return", "\uE006"],
    ["Shift", "\uE008"],
    ["ShiftLeft", "\uE008"],
    ["ShiftRight", "\uE008"],
    ["Control", "\uE009"],
    ["ControlLeft", "\uE009"],
    ["ControlRight", "\uE009"],
    ["Alt", "\uE00A"],
    ["AltLeft", "\uE00A"],
    ["AltRight", "\uE00A"],
    ["Pause", "\uE00B"],
    ["Escape", "\uE00C"],
    ["Space", "\uE00D"],
    ["PageUp", "\uE00E"],
    ["PageDown", "\uE00F"],
    ["End", "\uE010"],
    ["Home", "\uE011"],
    ["ArrowLeft", "\uE012"],
    ["ArrowUp", "\uE013"],
    ["ArrowRight", "\uE014"],
    ["ArrowDown", "\uE015"],
    ["Insert", "\uE016"],
    ["Delete", "\uE017"],
    ["F1", "\uE031"],
    ["F2", "\uE032"],
    ["F3", "\uE033"],
    ["F4", "\uE034"],
    ["F5", "\uE035"],
    ["F6", "\uE036"],
    ["F7", "\uE037"],
    ["F8", "\uE038"],
    ["F9", "\uE039"],
    ["F10", "\uE03A"],
    ["F11", "\uE03B"],
    ["F12", "\uE03C"],
    ["Meta", "\uE03D"],
    ["MetaLeft", "\uE03D"],
    ["MetaRight", "\uE03D"],
    ["ControlOrMeta", "\uE009"],
]);
const MODIFIER_KEYS = new Set([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "ControlOrMeta",
]);
export function mapKeyToWebDriver(key) {
    const codepoint = KEY_CODEPOINTS.get(key);
    if (codepoint !== undefined)
        return codepoint;
    if (Array.from(key).length === 1)
        return key;
    throw new Error(`unknown Playwright key: ${JSON.stringify(key)}`);
}
function splitModifiers(portion) {
    if (portion.length === 0)
        return [];
    return portion.split("+");
}
export function parseKeyChord(chord) {
    if (chord.length === 0)
        throw new Error("key chord is empty");
    if (chord === "+")
        return { modifiers: [], key: mapKeyToWebDriver("+") };
    let keyName;
    let modifierNames;
    if (chord.endsWith("++")) {
        keyName = "+";
        modifierNames = splitModifiers(chord.slice(0, -2));
    }
    else {
        const separator = chord.lastIndexOf("+");
        if (separator === -1) {
            keyName = chord;
            modifierNames = [];
        }
        else {
            keyName = chord.slice(separator + 1);
            modifierNames = splitModifiers(chord.slice(0, separator));
        }
    }
    const modifiers = [];
    for (const name of modifierNames) {
        if (!MODIFIER_KEYS.has(name)) {
            throw new Error(`unknown key modifier: ${JSON.stringify(name)}`);
        }
        modifiers.push(mapKeyToWebDriver(name));
    }
    if (keyName.length === 0) {
        throw new Error(`key chord ${JSON.stringify(chord)} is missing a key`);
    }
    return { modifiers, key: mapKeyToWebDriver(keyName) };
}
//# sourceMappingURL=playwright-keys.js.map