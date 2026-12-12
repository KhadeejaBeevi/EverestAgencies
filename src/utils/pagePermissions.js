import { doc, getDoc } from "firebase/firestore";
import { db } from "../components/firebase";
import { getUserRole } from "./userHomePath";

// One shared, short-lived copy of the signed-in user's Page Access ticks
// and role. Before this, every page change read Firestore again in
// ProtectedRoute, Banner and the KSEB Dashboard separately.
//
// Kept for 60 seconds, so a change made in Page Access reaches the user
// within a minute without them logging out.
const MAX_AGE = 60 * 1000;

let cache = null; // { uid, at, promise }

export function loadAccess(uid) {
  const now = Date.now();
  if (cache && cache.uid === uid && now - cache.at < MAX_AGE) {
    return cache.promise;
  }

  const promise = Promise.all([
    getDoc(doc(db, "PagePermissions", uid)),
    getUserRole(uid).catch(() => null),
  ]).then(([permSnap, role]) => ({
    permissions: permSnap.exists() ? permSnap.data() : {},
    role: role || "",
    isAdmin: (role || "").toLowerCase().trim() === "admin",
  }));

  // A failed read is not cached, so the next page change tries again.
  promise.catch(() => {
    if (cache && cache.promise === promise) cache = null;
  });

  cache = { uid, at: now, promise };
  return promise;
}

// Call after saving Page Access for the current user, or on logout.
export function clearAccessCache() {
  cache = null;
}
