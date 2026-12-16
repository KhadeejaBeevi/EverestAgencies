import { onAuthStateChanged } from "firebase/auth";
import { auth } from "../components/firebase";
import { peekAccess } from "./pagePermissions";

// Last loaded data of a page, so the page can show it immediately when it
// is opened again (also after a refresh) while fresh data loads in the
// background. Kept in memory and in the browser's IndexedDB (no 5 MB limit
// like localStorage). Each entry belongs to one user and everything is
// removed when the user signs out.

const DB_NAME = "everest_page_cache";
const STORE = "entries";
const memory = new Map(); // key -> { uid, at, value }

const currentUid = () => auth.currentUser?.uid || peekAccess()?.uid || "";

let dbPromise = null;
const openDb = () => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
        try {
            if (typeof indexedDB === "undefined") return resolve(null);
            const request = indexedDB.open(DB_NAME, 1);
            request.onupgradeneeded = () => request.result.createObjectStore(STORE);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => resolve(null);
            request.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
    return dbPromise;
};

const idb = async (mode, run) => {
    const db = await openDb();
    if (!db) return undefined;
    return new Promise((resolve) => {
        try {
            const tx = db.transaction(STORE, mode);
            const request = run(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(request?.result);
            tx.onerror = () => resolve(undefined);
            tx.onabort = () => resolve(undefined);
        } catch {
            resolve(undefined);
        }
    });
};

const valid = (entry) => entry && entry.uid && entry.uid === currentUid();

// Instant (same browser tab, already loaded once). Returns the value or undefined.
export function peekCache(key) {
    const entry = memory.get(key);
    return valid(entry) ? entry.value : undefined;
}

// Memory first, then IndexedDB (a few milliseconds). Resolves to the value or undefined.
export async function readCache(key) {
    const inMemory = peekCache(key);
    if (inMemory !== undefined) return inMemory;
    const entry = await idb("readonly", (store) => store.get(key));
    if (!valid(entry)) return undefined;
    memory.set(key, entry);
    return entry.value;
}

export function writeCache(key, value) {
    const uid = currentUid();
    if (!uid) return;
    const entry = { uid, at: Date.now(), value };
    memory.set(key, entry);
    // Saving to IndexedDB happens after the screen has updated.
    setTimeout(() => {
        idb("readwrite", (store) => store.put(entry, key));
    }, 0);
}

export function clearCache() {
    memory.clear();
    idb("readwrite", (store) => store.clear());
}

// The user signed out (or another user signed in): forget everything.
let lastUid = null;
onAuthStateChanged(auth, (user) => {
    const uid = user?.uid || "";
    if (!uid || (lastUid && lastUid !== uid)) clearCache();
    lastUid = uid;
});
