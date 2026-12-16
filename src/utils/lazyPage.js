import { lazy } from "react";

// Pages are loaded on their own instead of all inside one big file, so the
// first screen appears quickly after a refresh. Once the first page is on
// screen, every other page is downloaded quietly in the background
// (prefetchAllPages), so moving to another page later is instant too.

const loaders = [];

// After a new version is uploaded, old page files no longer exist on the
// server. Reload once to pick up the new version instead of showing a
// blank screen.
const RELOAD_KEY = "everest_chunk_reload_at";

const withReloadOnMissingFile = (loader) => () =>
    loader().catch((error) => {
        const message = String(error?.message || error);
        const isMissingFile =
            /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(message);
        if (isMissingFile) {
            const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
            if (Date.now() - last > 30_000) {
                sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
                window.location.reload();
                return new Promise(() => {});
            }
        }
        throw error;
    });

export function lazyPage(loader) {
    const safeLoader = withReloadOnMissingFile(loader);
    let promise = null;
    const load = () => {
        if (!promise) {
            promise = safeLoader().catch((error) => {
                promise = null; // allow a retry later
                throw error;
            });
        }
        return promise;
    };
    loaders.push(load);
    const Component = lazy(load);
    Component.preload = load;
    return Component;
}

const whenIdle = (fn) =>
    typeof window.requestIdleCallback === "function"
        ? window.requestIdleCallback(fn, { timeout: 3000 })
        : setTimeout(fn, 1200);

let prefetchStarted = false;

// Download the other pages one after another while the browser is idle.
export function prefetchAllPages() {
    if (prefetchStarted) return;
    prefetchStarted = true;

    // Respect "data saver" / very slow connections.
    const connection = navigator.connection;
    if (connection && (connection.saveData || /(^|-)2g$/.test(connection.effectiveType || ""))) {
        return;
    }

    let index = 0;
    const next = () => {
        if (index >= loaders.length) return;
        const load = loaders[index++];
        load()
            .catch(() => {})
            .finally(() => whenIdle(next));
    };
    // Give the current page a head start first.
    setTimeout(() => whenIdle(next), 1500);
}
