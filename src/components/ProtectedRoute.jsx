import React, { useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { auth } from "./firebase";
import { onAuthStateChanged } from "firebase/auth";
import { loadAccess, peekAccess } from "../utils/pagePermissions";

// page:      the Page Access name the user must have ticked
// adminOnly: also require the admin role (e.g. KSEB Incentive)
//
// status: "loading" | "guest" (not logged in) | "allowed" | "denied"
export default function ProtectedRoute({ page, adminOnly = false, children }) {


    
    const location = useLocation();

    const decide = (access) =>
        access.permissions[page] === true && (!adminOnly || access.isAdmin)
            ? "allowed"
            : "denied";

    // Start from the last known Page Access (remembered from the previous
    // visit), so the page opens at once instead of after a Firestore read.
    // It is checked again below and corrected if anything changed.
    const initial = () => {
        const known = peekAccess(auth.currentUser?.uid);
        return known ? decide(known.access) : "loading";
    };

    const [status, setStatus] = useState(initial);
    const [role, setRole] = useState(() => peekAccess(auth.currentUser?.uid)?.access.role || "");

    useEffect(() => {

        setStatus(initial());

        const unsubscribe = onAuthStateChanged(auth, async (user) => {

            if (!user) {
                setRole("");
                setStatus("guest");
                return;
            }

            // Remembered access belongs to someone else: wait for the real one.
            if (!peekAccess(user.uid)) setStatus("loading");

            try {

                const access = await loadAccess(user.uid);

                setRole(access.role);
                setStatus(decide(access));

            } catch (err) {

                console.log(err);
                // Keep the remembered answer if Firestore is unreachable.
                const known = peekAccess(user.uid);
                setStatus(known ? decide(known.access) : "denied");

            }

        });

        return () => unsubscribe();

    }, [page, adminOnly]);

    if (status === "loading") {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-100">
                <div className="h-10 w-10 rounded-full border-4 border-blue-200 border-t-blue-600 animate-spin" />
            </div>
        );
    }

    // Not logged in (or the session expired): go to the login page and
    // remember where they were, so login brings them straight back here.
    if (status === "guest") {
        return (
            <Navigate
                to="/login"
                replace
                state={{ from: location }}
            />
        );
    }

    // Logged in, but this page is not ticked for them in Page Access
    // (or it is admin-only and they are not an admin).
    if (status === "denied") {
        return (
            <Navigate
                to="/unauthorized"
                replace
                state={{ role, page }}
            />
        );
    }

    return children;
}
