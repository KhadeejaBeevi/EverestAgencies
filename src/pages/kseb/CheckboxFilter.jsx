/* =====================================================
   EXCEL-STYLE CHECKBOX FILTER
   A button that opens a list of every value with a tick box and its
   count, like Excel's column filter:
     • (Select All) ticks / unticks every value
     • a search box narrows the list (long lists)
     • OK applies the ticks, Cancel closes without changing anything
   selected = null means "everything" (no filter); otherwise an array of
   the ticked values. onChange gets null again when every value is ticked.
===================================================== */
import React, { useEffect, useMemo, useRef, useState } from "react";

export default function CheckboxFilter({ label, options, selected, onChange, height = 36 }) {
    // options: [{ value, count }] in the order to show them
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [draft, setDraft] = useState(new Set());
    const boxRef = useRef(null);

    const allValues = useMemo(() => options.map((o) => o.value), [options]);
    const active = Array.isArray(selected);

    // Close when clicking outside
    useEffect(() => {
        if (!open) return undefined;
        const close = (e) => {
            if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
        };
        document.addEventListener("mousedown", close);
        return () => document.removeEventListener("mousedown", close);
    }, [open]);

    const openMenu = () => {
        setDraft(new Set(active ? selected : allValues));
        setQuery("");
        setOpen(true);
    };

    const shown = options.filter((o) => o.value.toLowerCase().includes(query.trim().toLowerCase()));
    const allShownTicked = shown.length > 0 && shown.every((o) => draft.has(o.value));

    const toggle = (value) =>
        setDraft((d) => {
            const next = new Set(d);
            if (next.has(value)) next.delete(value);
            else next.add(value);
            return next;
        });

    const toggleAll = () =>
        setDraft((d) => {
            const next = new Set(d);
            shown.forEach((o) => (allShownTicked ? next.delete(o.value) : next.add(o.value)));
            return next;
        });

    const apply = () => {
        const ticked = allValues.filter((v) => draft.has(v));
        // Everything ticked (also values not in the list right now) = no filter
        onChange(ticked.length === allValues.length ? null : ticked);
        setOpen(false);
    };

    const buttonText = !active
        ? `${label}: All`
        : selected.length === 1
        ? `${label}: ${selected[0]}`
        : `${label}: ${selected.length} selected`;

    return (
        <div ref={boxRef} style={{ position: "relative", display: "inline-block" }}>
            <button
                type="button"
                onClick={() => (open ? setOpen(false) : openMenu())}
                title={active ? selected.join(", ") : `Filter by ${label.toLowerCase()}`}
                style={{
                    height,
                    padding: "0 10px",
                    border: active ? "1px solid #b35c00" : "1px solid #ccc",
                    borderRadius: 6,
                    background: "#fff",
                    fontSize: 13,
                    fontWeight: active ? 700 : 400,
                    cursor: "pointer",
                    maxWidth: 260,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                }}
            >
                {buttonText} ▾
            </button>

            {open && (
                <div
                    style={{
                        position: "absolute",
                        top: height + 4,
                        left: 0,
                        zIndex: 50,
                        width: 270,
                        background: "#fff",
                        border: "1px solid #d1d5db",
                        borderRadius: 8,
                        boxShadow: "0 8px 24px rgba(0,0,0,0.15)",
                        padding: 8,
                        fontSize: 13,
                    }}
                >
                    {options.length > 8 && (
                        <input
                            autoFocus
                            placeholder="Search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            style={{
                                width: "100%",
                                boxSizing: "border-box",
                                height: 30,
                                padding: "4px 8px",
                                border: "1px solid #ccc",
                                borderRadius: 5,
                                marginBottom: 6,
                            }}
                        />
                    )}

                    <div style={{ maxHeight: 280, overflowY: "auto", borderTop: "1px solid #eee", paddingTop: 4 }}>
                        <label style={rowStyle}>
                            <input type="checkbox" checked={allShownTicked} onChange={toggleAll} />
                            <span style={{ fontWeight: 600 }}>(Select All)</span>
                        </label>
                        {shown.map((o) => (
                            <label key={o.value} style={rowStyle}>
                                <input type="checkbox" checked={draft.has(o.value)} onChange={() => toggle(o.value)} />
                                <span style={{ flex: 1 }}>{o.value}</span>
                                <span style={{ color: "#6b7280" }}>{o.count}</span>
                            </label>
                        ))}
                        {shown.length === 0 && <div style={{ color: "#6b7280", padding: 6 }}>No match</div>}
                    </div>

                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
                        <button type="button" onClick={() => setOpen(false)} style={btnStyle(false)}>
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={apply}
                            disabled={draft.size === 0}
                            style={btnStyle(true, draft.size === 0)}
                            title={draft.size === 0 ? "Tick at least one value" : undefined}
                        >
                            OK
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

const rowStyle = {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "4px 4px",
    cursor: "pointer",
    borderRadius: 4,
};

const btnStyle = (primary, disabled = false) => ({
    height: 30,
    padding: "0 14px",
    borderRadius: 5,
    border: primary ? "1px solid #1e3a8a" : "1px solid #ccc",
    background: primary ? "#1e3a8a" : "#f8f9fa",
    color: primary ? "#fff" : "#111",
    fontWeight: 600,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
});
