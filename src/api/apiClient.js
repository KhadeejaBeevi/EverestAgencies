import { auth } from "../components/firebase";

const API_KEY = import.meta.env.VITE_API_KEY;

export async function apiFetch(url, options = {}) {
    const headers = new Headers(options.headers || {});

    // Add API key automatically
    if (API_KEY) {
        headers.set("X-API-Key", API_KEY);
    }

    // Logged-in user's Firebase ID token, so PHP endpoints that check the
    // login (firebase_auth.php) know who is calling. Waits for Firebase to
    // restore the session on page load, otherwise the first request of a
    // page would go out without it.
    if (!headers.has("Authorization") || !headers.has("X-Firebase-Token")) {
        try {
            await auth.authStateReady();
            const user = auth.currentUser;
            if (user) {
                const token = await user.getIdToken();
                if (!headers.has("Authorization")) {
                    headers.set("Authorization", `Bearer ${token}`);
                }
                // Copy for hosts that strip Authorization (firebase_auth.php
                // reads both). Also added when the caller already set
                // Authorization itself (e.g. authHeaders()).
                if (!headers.has("X-Firebase-Token")) {
                    headers.set("X-Firebase-Token", token);
                }
            }
        } catch (error) {
            console.error("Firebase token error:", error);
        }
    }

    // Don't manually set Content-Type for FormData
    if (!(options.body instanceof FormData)) {
        if (!headers.has("Content-Type")) {
            headers.set("Content-Type", "application/json");
        }
    }

    const response = await fetch(url, {
        ...options,
        headers,
    });

    // API authentication failed. Prefer the server's own message
    // (e.g. "Only Admin can edit Long-Term Client.") when it sends one.
    if (response.status === 401 || response.status === 403) {
        let serverMessage = "";
        try {
            serverMessage = (await response.clone().json())?.message || "";
        } catch {
            // Not JSON.
        }

        if (response.status === 401) {
            throw new Error(serverMessage || "API authentication failed. Invalid or missing API key.");
        }

        throw new Error(serverMessage || "API access forbidden. API key may be disabled or expired.");
    }

    if (!response.ok) {
        let serverMessage = "";
        try {
            serverMessage = (await response.clone().json())?.message || "";
        } catch {
            // Not JSON.
        }
        throw new Error(serverMessage || `API request failed: ${response.status}`);
    }

    return response;
}