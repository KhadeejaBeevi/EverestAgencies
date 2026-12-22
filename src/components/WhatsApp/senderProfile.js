import { useEffect, useState } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { auth, db } from "../firebase";

/*
 * The logged-in user's name and mobile (Firestore Users/{uid}: firstName,
 * lastName, phone), for templates signed by whoever sends them.
 * Set or change them in Edit Profile / Manage Users.
 */

// "9048600050" / "919048600050" -> "+91 90486 00050". Other numbers stay as typed.
export const formatSenderMobile = (value) => {
    const raw = String(value || "").trim();
    let digits = raw.replace(/\D/g, "");
    if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    if (digits.length === 10) digits = `91${digits}`;
    if (digits.length === 12 && digits.startsWith("91")) {
        return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
    }
    return raw;
};

// Templates signed by whoever sends them: the field for {{1}}, {{2}}...
// "customer" = the customer's name (on the Solar page: the contact person).
export const SENDER_SIGNED_TEMPLATES = {
    zinc_spray_intro: ["customer", "sender_name", "sender_mobile"],
    solar_stock_malayalam: ["sender_name", "sender_name", "sender_mobile"],
    solar_stock_english: ["sender_name", "sender_name", "sender_mobile"],
};
const TAG = { customer: "{name}", sender_name: "{my_name}", sender_mobile: "{my_mobile}" };

// Product pictures sent as the image header, kept in public/whatsapp/ of
// this web app (WhatsApp fetches them from the live site over https).
const TEMPLATE_IMAGES = {
    zinc_spray_intro: "/whatsapp/zinc-spray.jpg",
};
export const templateImageUrl = (templateName) => {
    const path = TEMPLATE_IMAGES[templateName];
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    if (!path || !/^https:\/\//.test(origin) || /localhost|127\.0\.0\.1/.test(origin)) return "";
    return origin + path;
};
// Ready-made values for the Send Campaign boxes, or null.
export const senderTagsFor = (templateName) =>
    SENDER_SIGNED_TEMPLATES[templateName]?.map((field) => TAG[field]) || null;

let cache = null;

const loadProfile = async (user) => {
    if (cache?.uid === user.uid) return cache;
    let data = {};
    try {
        const snap = await getDoc(doc(db, "Users", user.uid));
        data = snap.exists() ? snap.data() : {};
    } catch (error) {
        console.error("Sender profile:", error);
    }
    cache = {
        uid: user.uid,
        name: [data.firstName, data.lastName].filter(Boolean).join(" ").trim() || data.name || user.displayName || "",
        mobile: formatSenderMobile(data.phone || data.mobile || user.phoneNumber || ""),
    };
    return cache;
};

// { name, mobile, ready }
export const useSenderProfile = () => {
    const [profile, setProfile] = useState(cache ? { ...cache, ready: true } : { name: "", mobile: "", ready: false });
    useEffect(() => onAuthStateChanged(auth, (user) => {
        if (!user) {
            cache = null;
            setProfile({ name: "", mobile: "", ready: true });
            return;
        }
        loadProfile(user).then((p) => setProfile({ ...p, ready: true }));
    }), []);
    return profile;
};

// {my_name} and {my_mobile} in a template value -> the sender's details.
export const fillSenderTags = (value, profile) =>
    String(value ?? "")
        .split("{my_name}").join(profile?.name || "")
        .split("{my_mobile}").join(profile?.mobile || "");
