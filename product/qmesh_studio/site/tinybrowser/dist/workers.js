import { createTinyBrowser, TinyBrowser } from "./driver.js";
import { createFetchTransport } from "./transport.js";
import { createMinimalWasi } from "./wasi.js";
export const CORE_MODULE_NAMES = {
    core: "tinybrowser.core.wasm",
    core2: "tinybrowser.core2.wasm",
    core3: "tinybrowser.core3.wasm",
};
export const CORE_MODULE_NAME = CORE_MODULE_NAMES.core;
export function createWorkersModules(modules) {
    return {
        [CORE_MODULE_NAMES.core]: modules.core,
        [CORE_MODULE_NAMES.core2]: modules.core2,
        [CORE_MODULE_NAMES.core3]: modules.core3,
    };
}
export function createWorkersWasi(options = {}) {
    return createMinimalWasi(options);
}
export function createWorkersTransport(options) {
    return createFetchTransport({
        ...options,
        stripCloudflareHeaders: options.stripCloudflareHeaders ?? true,
    });
}
export function createWorkersModuleLoader(coreModule, auxModules = {}) {
    return (name) => {
        if (name === CORE_MODULE_NAME)
            return coreModule;
        const aux = auxModules[name];
        if (aux !== undefined)
            return aux;
        throw new Error(`missing Wasm module ${name}`);
    };
}
export async function instantiateWorkers(options) {
    if ("coreModule" in options) {
        const { coreModule, auxModules, ...rest } = options;
        return createTinyBrowser({
            ...rest,
            module: createWorkersModuleLoader(coreModule, auxModules ?? {}),
        });
    }
    if ("modules" in options) {
        const { modules, ...rest } = options;
        return createTinyBrowser({
            ...rest,
            module: (name) => {
                const found = modules[name];
                if (found === undefined) {
                    throw new Error(`missing Wasm module ${name}`);
                }
                return found;
            },
        });
    }
    const { module, ...rest } = options;
    return createTinyBrowser({ ...rest, module });
}
//# sourceMappingURL=workers.js.map