// Shared lists and helpers for the WhatsApp Sales Desk.
// Stage and customer type keys must match WA_DESK_STAGES and
// WA_DESK_SEGMENTS in serverphp/wa_desk.php.
import { useEffect, useState } from "react";

export const STAGES = [
    { key: "new", label: "New", color: "#2563eb" },
    { key: "talking", label: "Talking", color: "#d97706" },
    { key: "quoted", label: "Quotation sent", color: "#7c3aed" },
    { key: "won", label: "Won", color: "#16a34a" },
    { key: "lost", label: "Lost", color: "#6b7280" },
];

export const SEGMENTS = [
    { key: "", label: "Not set" },
    { key: "retail", label: "Retail" },
    { key: "dealer", label: "Dealer" },
    { key: "contractor", label: "Contractor" },
    { key: "institution", label: "Institution" },
];

export const stageOf = (key) => STAGES.find((s) => s.key === key) || STAGES[0];
export const segmentLabel = (key) => SEGMENTS.find((s) => s.key === key)?.label || "";

// "2026-12-11 14:03:00" (server time) -> ms. Returns 0 when empty/invalid.
export const parseTime = (value) => {
    if (!value) return 0;
    const ms = new Date(String(value).replace(" ", "T")).getTime();
    return Number.isNaN(ms) ? 0 : ms;
};

export const formatTime = (value) => {
    const ms = parseTime(value);
    if (!ms) return "";
    const d = new Date(ms);
    const today = new Date();
    if (d.toDateString() === today.toDateString()) {
        return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
    }
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
};

export const formatDateTime = (value) => {
    const ms = parseTime(value);
    if (!ms) return "";
    return new Date(ms).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

// Now as "YYYY-MM-DD HH:MM:SS" in local time, like the server's times.
export const localSqlNow = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

// "919876543210" -> "+91 98765 43210"
export const formatNumber = (number) => {
    const digits = String(number || "").replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) {
        return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
    }
    return digits ? `+${digits}` : "";
};

export const initials = (name) => {
    const words = String(name || "").replace(/[^\p{L}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "+";
    return (words[0][0] + (words[1]?.[0] || "")).toUpperCase();
};

export const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || "";

// "3:54" while due, "Late 6 min" after.
export const formatDue = (dueMs) => {
    if (dueMs >= 0) {
        const total = Math.floor(dueMs / 1000);
        return `Due in ${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
    }
    const late = Math.ceil(-dueMs / 60000);
    return late >= 60 ? `Late ${Math.floor(late / 60)} h ${late % 60} min` : `Late ${late} min`;
};

// WhatsApp allows free replies for 24 hours after the customer's last message.
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000;

// Current time, updated every `intervalMs`, for the reply timers.
export const useNow = (intervalMs = 1000) => {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(timer);
    }, [intervalMs]);
    return now;
};

/*
 * Joins WhatsApp Center's chat list (number, name, last_at, last_direction,
 * last_text, unseen) with the desk's own data for each number.
 *
 * A chat marked done opens again by itself when the customer writes after
 * that. A chat is "waiting" when the last message is from the customer and
 * came in the last 24 hours (WhatsApp's free-reply window). Older
 * unanswered chats are "unanswered": they no longer count as Late, since
 * only an approved template can be sent to them.
 */
export const buildRows = ({ chats, deskChats, noteCounts, me, replyMinutes, now }) => {
    const replyMs = (replyMinutes || 15) * 60000;
    return chats.map((raw) => {
        // Always a string, so it matches ?chat= and the desk's keys.
        const chat = { ...raw, number: String(raw.number ?? "") };
        const desk = deskChats[chat.number] || {};
        const lastAt = parseTime(chat.last_at);
        const reopened = desk.status === "done" && chat.last_direction === "in" && lastAt > parseTime(desk.done_at);
        const done = desk.status === "done" && !reopened;
        const lastIn = !done && chat.last_direction === "in";
        const waiting = lastIn && now - lastAt < REPLY_WINDOW_MS;
        const dueMs = waiting ? lastAt + replyMs - now : null;
        return {
            ...chat,
            stage: desk.stage || "new",
            segment: desk.segment || "",
            assignedUid: desk.assigned_uid || "",
            assignedName: desk.assigned_name || "",
            done,
            waiting,
            dueMs,
            late: waiting && dueMs < 0,
            unanswered: lastIn && !waiting,
            mine: !!me && desk.assigned_uid === me.uid,
            notes: Number(noteCounts?.[chat.number] || 0),
            lastAtMs: lastAt,
        };
    });
};

// Late first, then the ones due soonest, then newest.
export const sortRows = (rows) => [...rows].sort((a, b) => {
    if (a.late !== b.late) return a.late ? -1 : 1;
    if (a.waiting !== b.waiting) return a.waiting ? -1 : 1;
    if (a.waiting && b.waiting) return a.dueMs - b.dueMs;
    return b.lastAtMs - a.lastAtMs;
});
