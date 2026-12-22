// Small copy button (LR number / C.Note number). Shows a tick for a moment
// after copying. Works on http pages and in the Android app's WebView too,
// where navigator.clipboard is not always available.
import React, { useState } from "react";
import { Check, Copy } from "lucide-react";

export async function copyText(text) {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // fall back below
    }
    try {
        const box = document.createElement("textarea");
        box.value = text;
        box.setAttribute("readonly", "");
        box.style.position = "fixed";
        box.style.opacity = "0";
        document.body.appendChild(box);
        box.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(box);
        return ok;
    } catch {
        return false;
    }
}

export default function CopyButton({ text, title = "Copy", size = 14 }) {
    const [copied, setCopied] = useState(false);

    const copy = async (e) => {
        e.stopPropagation();
        if (!text) return;
        if (await copyText(String(text))) {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } else {
            window.prompt("Copy this:", String(text));
        }
    };

    return (
        <button
            type="button"
            onClick={copy}
            title={copied ? "Copied" : title}
            aria-label={title}
            className={`p-1.5 rounded-lg ${
                copied ? "bg-green-100 text-green-700" : "bg-gray-100 hover:bg-gray-200 text-gray-600"
            }`}
        >
            {copied ? <Check size={size} /> : <Copy size={size} />}
        </button>
    );
}
