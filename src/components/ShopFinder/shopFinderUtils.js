// Helpers to turn a Shop Finder result into lead form values.

// "+91 98470 12345; +91 94470 11111" -> "9847012345"
export const firstMobile = (shop) => {
  const first = String(shop?.mobile || "").split(";")[0];
  const digits = first.replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
};

// "0484 2345678; 0484 1111111" -> "04842345678"
export const firstLandline = (shop) =>
  String(shop?.landline || "").split(";")[0].replace(/\D/g, "");

// Best single contact number: mobile first, then landline, then any other.
export const bestPhone = (shop) =>
  firstMobile(shop) ||
  firstLandline(shop) ||
  String(shop?.phone || shop?.other_numbers || "").split(";")[0].trim();

export const firstEmail = (shop) =>
  String(shop?.email || "").split(";")[0].trim();

export const shopKey = (shop) => shop.map_link || `${shop.name}|${shop.address}`;

const digitsOf = (value) => String(value || "").replace(/\D/g, "");

// True when two phone numbers are the same (ignores +91 / leading 0 / spaces).
export const samePhone = (a, b) => {
  const x = digitsOf(a);
  const y = digitsOf(b);
  return x.length >= 7 && y.length >= 7 && (x.endsWith(y) || y.endsWith(x));
};

// Name of the logged-in user, the same way CreatePartyModal finds it:
// Firebase displayName -> Users/{uid} firstName/name -> email.
export const getLoggedInUserName = async () => {
  const { auth, db } = await import("../firebase");
  const { doc, getDoc } = await import("firebase/firestore");
  const user = auth.currentUser;
  if (!user) return "";
  let name = user.displayName || "";
  if (!name) {
    try {
      const snap = await getDoc(doc(db, "Users", user.uid));
      if (snap.exists()) {
        const d = snap.data();
        name = d.firstName || d.name || d.displayName || "";
      }
    } catch (error) {
      console.error("Could not read user name:", error);
    }
  }
  return name || user.email || "User";
};
