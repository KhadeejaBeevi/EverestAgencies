import { doc, getDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import { auth, db } from "../components/firebase";
import { getUserRole } from "./userHomePath";

// One shared copy of the signed-in user's Page Access ticks and role.
//
// Pages open at once from the last known copy (kept in memory and in the
// browser, so it survives a refresh), and the copy is checked again with
// Firestore in the background. A change made in Page Access still reaches
// the user within a minute without them logging out.
const MAX_AGE = 60 * 1000;
const STORAGE_KEY = "everest_page_access";

let cache = null; // { uid, at, promise }
let known = null; // { uid, access } last successful answer

const readStored = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && saved.uid && saved.access && typeof saved.access === "object") {
      return saved;
    }
  } catch {
    // Storage blocked or damaged: start without it.
  }
  return null;
};

known = readStored();

const store = (uid, access) => {
  known = { uid, access };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(known));
  } catch {
    // Storage blocked: the copy simply is not remembered.
  }
};

export function loadAccess(uid) {
  const now = Date.now();
  if (cache && cache.uid === uid && now - cache.at < MAX_AGE) {
    return cache.promise;
  }

  const promise = Promise.all([
    getDoc(doc(db, "PagePermissions", uid)),
    getUserRole(uid).catch(() => null),
  ]).then(([permSnap, role]) => {
    const access = {
      permissions: permSnap.exists() ? permSnap.data() : {},
      role: role || "",
      isAdmin: (role || "").toLowerCase().trim() === "admin",
    };
    store(uid, access);
    return access;
  });

  // A failed read is not cached, so the next page change tries again.
  promise.catch(() => {
    if (cache && cache.promise === promise) cache = null;
  });

  cache = { uid, at: now, promise };
  return promise;
}

// The last known access, without waiting. uid is optional: before Firebase
// has restored the login after a refresh, the remembered user is used.
// Returns { uid, access } or null.
export function peekAccess(uid) {
  if (!known) return null;
  if (uid && known.uid !== uid) return null;
  return known;
}

// Call after saving Page Access for the current user, or on logout.
export function clearAccessCache() {
  cache = null;
  known = null;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to remove.
  }
}

// Whatever way the user signs out, forget their remembered access.
onAuthStateChanged(auth, (user) => {
  if (!user) clearAccessCache();
  else if (known && known.uid !== user.uid) clearAccessCache();
});
