import React from "react";
import { Link } from "react-router-dom";
import Banner from "./components/Banner/Banner.jsx";

// Shown for any address that has no page (mistyped or old link),
// instead of a blank screen.
export default function NotFound() {
  return (
    <div className="min-h-screen bg-gray-100">
      <Banner />
      <div className="flex flex-col items-center justify-center text-center px-4" style={{ height: "calc(100vh - 70px)" }}>
        <h1 className="text-6xl font-bold text-slate-300">404</h1>
        <p className="mt-3 text-xl font-semibold text-slate-700">Page not found</p>
        <p className="mt-1 text-sm text-slate-500">This link is wrong or the page has moved.</p>
        <Link
          to="/"
          className="mt-6 rounded-lg bg-blue-600 px-5 py-2.5 font-semibold text-white hover:bg-blue-700"
        >
          Go to home
        </Link>
      </div>
    </div>
  );
}
