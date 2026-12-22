/*
 * SPECIAL USERS
 * People who get the "special user" rights on:
 *   - KSEB Enquiry: see every enquiry, edit / delete any enquiry,
 *     "New" / "Edited" enquiry notifications
 *   - Tender: opens Tender Details (full view) instead of Tender Executive
 *   - PO Details, User Activity Report, KSEB incentive (manager)
 *   - LR page: Professional Courier Import Excel
 *
 * Admins add or remove them on the Manage Users page (Special User switch).
 * The list is saved on the server (serverphp/special_users.php), not here.
 *
 * Use:
 *   await loadSpecialUsers();   // once, before checking (e.g. in onAuthStateChanged)
 *   isSpecialUser(uid)          // true / false
 *   const { isSpecial } = useSpecialUsers();  // in a component; re-renders when loaded
 */

import { useEffect, useState } from "react";
import { apiFetch } from "../api/apiClient";

let specialUids = [];
let loading = null;
const listeners = new Set();

const setList = (uids) => {
    specialUids = Array.isArray(uids) ? uids : [];
    listeners.forEach((fn) => fn(specialUids));
};

// Loads the list from the server (once; pass true to load again).
export function loadSpecialUsers(force = false) {
    if (loading && !force) return loading;

    loading = apiFetch("/serverphp/special_users.php")
        .then((res) => res.json())
        .then((data) => {
            if (data && data.success) setList(data.uids);
            return specialUids;
        })
        .catch((err) => {
            console.error("Special users load failed:", err);
            loading = null; // try again next time
            return specialUids;
        });

    return loading;
}

export const isSpecialUser = (uid) => !!uid && specialUids.includes(uid);

// Admin only (the server checks). Returns the new list.
export async function setSpecialUser(uid, special, name = "") {
    const res = await apiFetch("/serverphp/special_users.php", {
        method: "POST",
        body: JSON.stringify({ uid, special, name }),
    });
    const data = await res.json();
    if (!data.success) {
        throw new Error(data.message || "Could not save");
    }
    setList(data.uids);
    return specialUids;
}

// React hook: { isSpecial(uid), uids, loaded }
export function useSpecialUsers() {
    const [uids, setUids] = useState(specialUids);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
        listeners.add(setUids);
        loadSpecialUsers().then((list) => {
            setUids(list);
            setLoaded(true);
        });
        return () => listeners.delete(setUids);
    }, []);

    return {
        uids,
        loaded,
        isSpecial: (uid) => !!uid && uids.includes(uid),
    };
}
