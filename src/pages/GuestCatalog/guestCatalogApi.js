import { apiFetch } from "../../api/apiClient";

/* =========================================================
   GUEST CATALOG: light fittings not on display at the showroom.
   Public page: /guest   Staff page: /guestcatalog
========================================================= */

export const API_URL = "/serverphp/guest_catalog.php";

/* Page Access permission for staff who add / edit catalog images. */
export const GUEST_CATALOG_PERMISSION = "Guest Catalog";

export const CONFIRMATION_STATUSES = ["New", "Contacted", "Ordered", "Cancelled"];

/* GET with query params, or POST as FormData (image allowed). */
export async function gcApi(action, { params = {}, form = null } = {}) {
    let response;

    if (form) {
        const body = new FormData();
        body.append("action", action);
        Object.entries(form).forEach(([key, value]) => {
            if (value === undefined || value === null) return;
            if (value instanceof Blob) {
                body.append(key, value, value.name || "image.jpg");
            } else if (typeof value === "object") {
                body.append(key, JSON.stringify(value));
            } else {
                body.append(key, String(value));
            }
        });
        response = await apiFetch(API_URL, { method: "POST", body });
    } else {
        const query = new URLSearchParams({ action, ...params }).toString();
        response = await apiFetch(`${API_URL}?${query}`, { method: "GET" });
    }

    const result = await response.json();
    if (!result.success) {
        throw new Error(result.message || "Request failed");
    }
    return result;
}

/* Shrinks big phone photos before upload (longest side 1600px, JPEG).
   Small images and PNGs with transparency are left as they are. */
const MAX_SIDE = 1600;

export const prepareImage = (file) =>
    new Promise((resolve) => {
        if (!file.type.startsWith("image/") || file.size < 400 * 1024) {
            resolve(file);
            return;
        }

        const url = URL.createObjectURL(file);
        const img = new Image();

        img.onload = () => {
            const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
            const width = Math.round(img.width * scale);
            const height = Math.round(img.height * scale);

            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            URL.revokeObjectURL(url);

            canvas.toBlob(
                (blob) => {
                    if (!blob || blob.size >= file.size) {
                        resolve(file);
                        return;
                    }
                    const name = file.name.replace(/\.[^.]+$/, "") + ".jpg";
                    resolve(new File([blob], name, { type: "image/jpeg" }));
                },
                "image/jpeg",
                0.85
            );
        };

        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(file);
        };

        img.src = url;
    });

/* File name without extension, tidied up, as a default item name. */
export const titleFromFileName = (name) =>
    String(name || "")
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();

/* Public link customers open. */
export const guestLink = () => `${window.location.origin}/guest`;
