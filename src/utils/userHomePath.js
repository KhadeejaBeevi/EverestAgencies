import { doc, getDoc } from "firebase/firestore";
import { db } from "../components/firebase";

const HOME_BY_ROLE = {
  admin: "/admin-dashboard",
  KsebUser: "/ksebuserdashboard",
  sales: "/salesdashboard",
  user: "/user-dashboard",
};

// Looks up a signed-in user's role and returns their dashboard path,
// or null when no known role is assigned.
export async function getUserRole(uid) {
  const userSnap = await getDoc(doc(db, "Users", uid));
  if (userSnap.exists() && userSnap.data().role) return userSnap.data().role;

  // Old admin accounts keep their role in the "roles" collection
  const roleSnap = await getDoc(doc(db, "roles", uid));
  if (roleSnap.exists() && roleSnap.data().role) return roleSnap.data().role;

  return null;
}

export const homePathForRole = (role) => HOME_BY_ROLE[role] || null;

export async function getUserHomePath(uid) {
  return homePathForRole(await getUserRole(uid));
}

// The page a user was sent away from by ProtectedRoute / SignedInOnly
// (location.state.from), so login can bring them back to it.
// Only same-site paths are accepted, and never the login page itself.
export function getReturnPath(locationState) {
  const from = locationState?.from;
  if (!from?.pathname) return null;
  const path = `${from.pathname}${from.search || ""}${from.hash || ""}`;
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  if (from.pathname === "/" || from.pathname.toLowerCase() === "/login") return null;
  return path;
}
