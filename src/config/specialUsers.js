/*
 * SPECIAL USERS
 * Firebase UIDs that get the "special user" rights on:
 *   - KSEB Enquiry: see every enquiry, edit / delete any enquiry,
 *     "New" / "Edited" enquiry notifications
 *   - Tender: opens Tender Details (full view) instead of Tender Executive
 *
 * To add a person: Firebase console -> Authentication -> Users,
 * copy their "User UID" and add it to the list below.
 */
export const SPECIAL_UIDS = [
    "Zj0y6xogiIQLiP0qnYWoHFSLGrf2",
    "2vxxNvRH2tfl1YsoC7HcMcMNd0m2",
];

export const isSpecialUser = (uid) => !!uid && SPECIAL_UIDS.includes(uid);