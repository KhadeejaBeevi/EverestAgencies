/* =====================================================
   WHAT WAS EDITED (KSEB Enquiry)
   kseb_enquiry.php sends before_edit = the enquiry as it was before
   the edit ({ enquiry_details, emails, phones, quotation_no }), or null.
   The text is compared word by word with the current text:
     • words that were added / changed are shown in RED
     • words that were removed are shown crossed out in grey
     • everything else is shown as normal text
   Only the changed words are marked, not the whole line.
===================================================== */
import React from "react";

const ADDED_STYLE = { color: "#dc2626", fontWeight: 700 };
const REMOVED_STYLE = { color: "#9ca3af", textDecoration: "line-through" };

// Words and the spaces / line breaks between them (spaces are kept as their own pieces)
const tokenize = (text) => String(text || "").match(/\s+|[^\s]+/g) || [];

/* Word-by-word comparison (longest common subsequence).
   Returns [{ text, type: "same" | "added" | "removed" }, …] */
export function diffWords(before, after) {
    const a = tokenize(before);
    const b = tokenize(after);

    // Same start and end are not compared (fast for long text with a small edit)
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
        endA--;
        endB--;
    }

    const midA = a.slice(start, endA);
    const midB = b.slice(start, endB);
    const out = [];
    const push = (text, type) => {
        const last = out[out.length - 1];
        if (last && last.type === type) last.text += text;
        else out.push({ text, type });
    };

    a.slice(0, start).forEach((t) => push(t, "same"));

    if (midA.length * midB.length > 4_000_000) {
        // Very long text completely rewritten: old part crossed out, new part red
        midA.forEach((t) => push(t, "removed"));
        midB.forEach((t) => push(t, "added"));
    } else {
        const n = midA.length;
        const m = midB.length;
        // lcs[i][j] = longest common part of midA[i..] and midB[j..]
        const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
            }
        }
        let i = 0;
        let j = 0;
        while (i < n && j < m) {
            if (midA[i] === midB[j]) {
                push(midB[j], "same");
                i++;
                j++;
            } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
                push(midA[i++], "removed");
            } else {
                push(midB[j++], "added");
            }
        }
        while (i < n) push(midA[i++], "removed");
        while (j < m) push(midB[j++], "added");
    }

    b.slice(endB).forEach((t) => push(t, "same"));

    // A space that was only removed is not worth showing
    return out.filter((p) => !(p.type === "removed" && !p.text.trim()));
}

/* Text with the edited words marked. Without `before` it is shown as plain text. */
export function EditedText({ before, text, showRemoved = true }) {
    if (before === undefined || before === null || String(before) === String(text || "")) {
        return <>{text}</>;
    }
    return (
        <>
            {diffWords(before, text).map((p, i) => {
                if (p.type === "same") return <React.Fragment key={i}>{p.text}</React.Fragment>;
                if (p.type === "removed") {
                    return showRemoved ? (
                        <span key={i} style={REMOVED_STYLE} title="Removed in the edit">
                            {p.text}
                        </span>
                    ) : null;
                }
                // Spaces between two added words stay plain; only words are coloured
                return /^\s+$/.test(p.text) ? (
                    <React.Fragment key={i}>{p.text}</React.Fragment>
                ) : (
                    <span key={i} style={ADDED_STYLE} title="Added in the edit">
                        {p.text}
                    </span>
                );
            })}
        </>
    );
}

/* Mail ID / phone list item: red when it was not in the list before the edit */
export const isNewInList = (beforeList, value) =>
    Array.isArray(beforeList) && !beforeList.map((x) => String(x).trim()).includes(String(value).trim());

/* Mail IDs / phones that were removed by the edit */
export const removedFromList = (beforeList, list) =>
    Array.isArray(beforeList)
        ? beforeList.filter((x) => !(list || []).map((y) => String(y).trim()).includes(String(x).trim()))
        : [];

export const addedStyle = ADDED_STYLE;
export const removedStyle = REMOVED_STYLE;
