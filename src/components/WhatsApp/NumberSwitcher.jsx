import React, { useCallback, useEffect, useState } from "react";
import { getActiveNumber, getWaNumbers, onActiveNumberChange, setActiveNumber } from "../../api/waCenterApi";

/*
 * Business WhatsApp numbers (serverphp/wa_center.php "numbers").
 *   Admin: chooses which number the page shows; "All numbers" where the
 *          page can list every number (allowAll).
 *   Others: see only the number Admin assigned to them (or the default).
 */

export const numberName = (number) =>
    number ? `${number.label}${number.display_number ? ` (${number.display_number})` : ""}` : "";

// {info, numbers, active, activeNumber, isAdmin, reload}. "active" is the
// chosen id as a string ("all" or "12"); always a real number for users
// who are not Admin and for pages without allowAll.
export const useWaNumbers = ({ allowAll = true } = {}) => {
    const [info, setInfo] = useState(null);
    const [chosen, setChosen] = useState(getActiveNumber());

    const reload = useCallback(async () => {
        try {
            setInfo(await getWaNumbers());
        } catch (error) {
            console.error("WhatsApp numbers:", error);
            setInfo({ data: [], is_admin: false, error: error.message });
        }
    }, []);

    useEffect(() => {
        reload();
        return onActiveNumberChange(setChosen);
    }, [reload]);

    const numbers = info?.data || [];
    const isAdmin = !!info?.is_admin;
    let active = chosen;
    if (info) {
        const known = numbers.some((n) => String(n.id) === String(chosen));
        if (!isAdmin) {
            active = String(info.my_number_id || "");
        } else if (!known && !(allowAll && chosen === "all")) {
            active = String(info.default_number_id || numbers[0]?.id || "all");
        }
    }
    // Admin pages without "All numbers" keep the stored choice in step.
    useEffect(() => {
        if (info && isAdmin && active !== chosen) setActiveNumber(active);
    }, [info, isAdmin, active, chosen]);

    const activeNumber = numbers.find((n) => String(n.id) === String(active)) || null;
    return { info, numbers, active, activeNumber, isAdmin, reload, ready: !!info };
};

export default function NumberSwitcher({ state, allowAll = true, compact = false }) {
    const { info, numbers, active, activeNumber, isAdmin } = state;
    if (!info) return null;

    const box = {
        display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
        background: "#e7f5f3", border: "1px solid #b7e0d8", borderRadius: "8px",
        padding: compact ? "4px 8px" : "6px 10px", fontSize: "13px",
    };

    if (!numbers.length) {
        return (
            <div style={{ ...box, background: "#fff8e1", borderColor: "#ffe08a" }}>
                {isAdmin ? "No WhatsApp number yet: add one in WhatsApp Center → Numbers." : "No WhatsApp number is set up yet. Ask Admin."}
            </div>
        );
    }

    if (!isAdmin) {
        return (
            <div style={box} title="Admin chooses which WhatsApp number you use">
                <span>📱 Your WhatsApp number:</span>
                <strong>{numberName(activeNumber) || "—"}</strong>
            </div>
        );
    }

    const defaultNumber = numbers.find((n) => n.is_default) || numbers[0];
    return (
        <div style={box}>
            <label htmlFor="wa-number-switch" style={{ fontWeight: 700 }}>📱 WhatsApp number:</label>
            <select
                id="wa-number-switch"
                value={active}
                onChange={(e) => setActiveNumber(e.target.value)}
                style={{ padding: "5px 8px", borderRadius: "6px", border: "1px solid #9ccfc5", background: "#fff", fontSize: "13px" }}
            >
                {allowAll && <option value="all">All numbers</option>}
                {numbers.map((n) => (
                    <option key={n.id} value={String(n.id)}>
                        {numberName(n)}{n.is_default ? " · default" : ""}{n.active ? "" : " · off"}
                    </option>
                ))}
            </select>
            {allowAll && active === "all" && defaultNumber && (
                <span style={{ fontSize: "12px", color: "#555" }}>Sending uses {numberName(defaultNumber)}</span>
            )}
        </div>
    );
}
