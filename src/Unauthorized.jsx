import Banner from "./components/Banner/Banner.jsx";
import React, { useEffect, useState } from "react";
import { auth, db } from "./components/firebase";
import { doc, getDoc } from "firebase/firestore";
import { Link, useLocation } from "react-router-dom";
import { homePathForRole } from "./utils/userHomePath";
const Unauthorized = () => {

    const location = useLocation();
    const deniedPage = location.state?.page || "";

    // ProtectedRoute passes the role along; only look it up when opened directly.
    const [userRole, setUserRole] = useState(location.state?.role || "");

    useEffect(() => {

        const loadRole = async () => {

            if (userRole || !auth.currentUser) return;

            try {

                const snap = await getDoc(
                    doc(db, "Users", auth.currentUser.uid)
                );

                if (snap.exists()) {
                    setUserRole(snap.data().role || "");
                }

            } catch (err) {
                console.log(err);
            }

        };

        loadRole();

    }, []);

    const homePath = homePathForRole(userRole.trim());

    return (
        <div className="min-h-screen bg-gray-100">

            <Banner />

            <div
                style={{
                    height: "calc(100vh - 70px)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexDirection: "column"
                }}
            >
                <h1
                    style={{
                        fontSize: "42px",
                        color: "#dc2626",
                        marginBottom: "15px"
                    }}
                >
                    🚫 Access Denied
                </h1>

                <p
                    style={{
                        fontSize: "18px",
                        color: "#555"
                    }}
                >
                    You don't have permission to access
                    {deniedPage ? <> the <b>{deniedPage}</b> page</> : " this page"}.
                </p>

                <p style={{ fontSize: "14px", color: "#777", marginTop: "6px" }}>
                    Ask your admin to enable it in Page Access.
                </p>

                {homePath && (
                    <Link
                        to={homePath}
                        style={{
                            marginTop: "20px",
                            padding: "10px 20px",
                            background: "#2563eb",
                            color: "#fff",
                            borderRadius: "8px",
                            fontWeight: 600,
                            textDecoration: "none"
                        }}
                    >
                        Go to my dashboard
                    </Link>
                )}
            </div>

        </div>
    );
};

export default Unauthorized;