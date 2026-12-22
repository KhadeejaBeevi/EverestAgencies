import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import { toast } from "react-toastify";
import { useSearchParams } from "react-router-dom";
import Banner from "../../components/Banner/Banner.jsx";
import { whatsappCenter, syncApiMessages, setActiveNumber } from "../../api/waCenterApi";

// Quotation Wise API sends are copied into WhatsApp Center before a list
// loads. At most one sync runs at a time; a failure is shown once.
let syncRunning = null;
let syncErrorShown = false;
const syncQuotationSends = () => {
    if (!syncRunning) {
        syncRunning = syncApiMessages()
            .then((result) => {
                if (result?.error && !syncErrorShown) {
                    syncErrorShown = true;
                    toast.warn(`Quotation WhatsApp messages could not be added: ${result.error}`);
                }
            })
            .finally(() => { syncRunning = null; });
    }
    return syncRunning;
};

// How often the lists refresh by themselves.
const INBOX_REFRESH_MS = 5000;
const MESSAGES_REFRESH_MS = 20000;
import TemplatesTab from "./TemplatesTab.jsx";
import NumbersTab from "./NumbersTab.jsx";
import NumberSwitcher, { numberName, useWaNumbers } from "../../components/WhatsApp/NumberSwitcher.jsx";
import { fillSenderTags, senderTagsFor, templateImageUrl, useSenderProfile } from "../../components/WhatsApp/senderProfile.js";

/*
 * WhatsApp Center: messages sent from the business number through the
 * WhatsApp Business API.
 *   Messages  – every message with Sent / Delivered / Seen / Replied / Failed
 *   Send      – one approved template (marketing or utility) to many numbers
 *   Campaigns – results per bulk send
 *   Inbox     – customer replies, with answer box (24-hour window)
 * Delivered / Seen / Replied come from Meta's webhook (wa_center_webhook.php).
 */

const GREEN = "#075e54";
const BATCH_SIZE = 50;

const card = { background: "#fff", border: "1px solid #e3e3e3", borderRadius: "10px", padding: "16px" };
const input = { width: "100%", boxSizing: "border-box", padding: "8px 10px", border: "1px solid #ccc", borderRadius: "6px", fontSize: "14px", background: "#fff" };
const label = { display: "block", fontWeight: 700, fontSize: "13px", margin: "12px 0 5px" };
const btn = (primary = true, disabled = false) => ({
    padding: "9px 16px", borderRadius: "6px", fontWeight: 700, cursor: disabled ? "not-allowed" : "pointer",
    border: primary ? "none" : `1px solid ${GREEN}`, background: disabled ? "#aaa" : primary ? GREEN : "#fff",
    color: primary ? "#fff" : GREEN,
});
const th = { padding: "8px", background: GREEN, color: "#fff", textAlign: "left", fontSize: "12px", position: "sticky", top: 0, whiteSpace: "nowrap" };
const td = { padding: "7px 8px", borderBottom: "1px solid #eee", fontSize: "12px", verticalAlign: "top" };

const today = () => new Date().toLocaleDateString("en-CA");
const daysAgo = (n) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.toLocaleDateString("en-CA");
};
const fmt = (value) => {
    if (!value) return "";
    const d = new Date(String(value).replace(" ", "T"));
    if (isNaN(d.getTime())) return value;
    return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

const isMobile = (value) => String(value || "").replace(/\D/g, "").length >= 10;
const mobileKey10 = (value) => String(value || "").replace(/\D/g, "").slice(-10);

// Same number twice (e.g. a lead entered on two days) gets one message.
const uniqueByMobile = (rows) => {
    const seen = new Set();
    return rows.filter((row) => {
        const key = mobileKey10(row.mobile);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

// One per line, number and name in either order, separated by comma, tab
// (pasted from Excel) or semicolon: "9876543210, Rahul" or "Rahul	9876543210".
// The first part that looks like a mobile number is the number; the rest
// (except other numbers such as S.No) is the name.
const parseRecipients = (text) =>
    uniqueByMobile(text.split(/\r?\n/).map((line) => {
        const parts = line.split(/[,\t;]/).map((part) => part.trim()).filter(Boolean);
        const mobile = parts.find(isMobile) || "";
        const name = parts.filter((part) => part !== mobile && !/^[\d\s+()-]+$/.test(part)).join(" ");
        return { mobile, name };
    }).filter((row) => isMobile(row.mobile)));

// Where a message was sent from. phone_app / other_app are saved by the
// webhook (serverphp/wa_center_capture.php); everything else by this web app.
const SOURCE = {
    phone_app: { label: "📱 Phone app", color: "#6f42c1", title: "Sent from the WhatsApp Business app on the phone" },
    other_app: { label: "🔌 Other app", color: "#b35c00", title: "Sent through the WhatsApp API by another app or tool (text not available)" },
};
const PURPOSE_LABEL = {
    campaign: "Campaign", quotation: "Quotation", reply: "Inbox reply", password_link: "Password link", alert: "Alert",
    phone_app: "Phone app", other_app: "Other app", solar: "Solar", template: "Template",
};
const isOutside = (row) => !!SOURCE[row.purpose];

const StatusBadge = ({ row }) => {
    if (row.status === "failed") {
        return <span title={row.error || ""} style={{ color: "#dc3545", fontWeight: 700 }}>❌ Failed</span>;
    }
    if (row.read_at) return <span style={{ color: "#0d6efd", fontWeight: 700 }}>✓✓ Seen</span>;
    if (row.delivered_at) return <span style={{ color: "#555", fontWeight: 700 }}>✓✓ Delivered</span>;
    return <span style={{ color: "#888", fontWeight: 700 }}>✓ Sent</span>;
};

// =====================================================================
// CHECK SETUP: why messages stay at "Sent" (wa_center.php "diagnose")
// =====================================================================
const LEVEL = {
    ok: { icon: "✅", color: "#198754", bg: "#eef8f1" },
    warn: { icon: "⚠️", color: "#8a5a00", bg: "#fff8e6" },
    error: { icon: "❌", color: "#dc3545", bg: "#fdeeee" },
};

const SetupCheck = ({ onClose }) => {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(false);
    const [connecting, setConnecting] = useState(false);

    const run = useCallback(async () => {
        setLoading(true);
        try {
            setData(await whatsappCenter("diagnose"));
        } catch (error) {
            toast.error(error.message);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { run(); }, [run]);

    const connect = async () => {
        setConnecting(true);
        try {
            const result = await whatsappCenter("webhook_subscribe");
            toast[result.success ? "success" : "error"](result.message);
            run();
        } catch (error) {
            toast.error(error.message);
        } finally {
            setConnecting(false);
        }
    };

    return (
        <div style={{ ...card, marginBottom: "14px", borderColor: GREEN }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px", flexWrap: "wrap" }}>
                <strong style={{ fontSize: "15px", flex: 1 }}>🩺 WhatsApp setup check</strong>
                <button type="button" onClick={run} style={btn(false)} disabled={loading}>{loading ? "Checking..." : "Check again"}</button>
                <button type="button" onClick={onClose} style={btn(false)}>Close</button>
            </div>
            {!data && loading && <div style={{ fontSize: "13px", color: "#666" }}>Asking Meta...</div>}
            {data?.checks?.map((check, i) => {
                const level = LEVEL[check.level] || LEVEL.warn;
                return (
                    <div key={i} style={{ background: level.bg, borderRadius: "8px", padding: "10px 12px", marginBottom: "8px" }}>
                        <div style={{ fontWeight: 700, color: level.color, fontSize: "13px" }}>{level.icon} {check.label}</div>
                        <div style={{ fontSize: "12px", whiteSpace: "pre-wrap", marginTop: "4px", wordBreak: "break-word" }}>{check.detail}</div>
                        {check.fix === "subscribe" && (
                            data.is_admin
                                ? <button type="button" onClick={connect} disabled={connecting} style={{ ...btn(true, connecting), marginTop: "8px" }}>{connecting ? "Connecting..." : "Connect webhook"}</button>
                                : <div style={{ fontSize: "12px", marginTop: "6px", fontWeight: 700 }}>Ask an Admin to open this check and press "Connect webhook".</div>
                        )}
                    </div>
                );
            })}
            {data?.webhook_log?.length > 0 && (
                <details style={{ marginTop: "6px" }}>
                    <summary style={{ cursor: "pointer", fontSize: "12px", fontWeight: 700 }}>Last webhook calls from Meta</summary>
                    <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", marginTop: "6px" }}>
                            <thead><tr>{["Time", "Result", "Statuses", "Replies", "Matched", "Note"].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
                            <tbody>
                                {data.webhook_log.map((row, i) => (
                                    <tr key={i}>
                                        <td style={td}>{fmt(row.received_at)}</td>
                                        <td style={{ ...td, color: row.result === "ok" ? "#198754" : "#dc3545", fontWeight: 700 }}>{row.result}</td>
                                        <td style={td}>{row.statuses || "—"}</td>
                                        <td style={td}>{row.incoming}</td>
                                        <td style={td}>{row.matched}</td>
                                        <td style={td}>{row.note || ""}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </details>
            )}
        </div>
    );
};

// =====================================================================
// NUMBER CARDS (Messages & Status, Inbox)
// One card per business number with its figures for the last 30 days
// and its unread chats. Click a card to switch to that number.
// =====================================================================
const NUMBER_STATS_REFRESH_MS = 30000;
const NumberCards = ({ numbersState, onAddNumber }) => {
    const { numbers, active, isAdmin } = numbersState;
    const [stats, setStats] = useState({});

    const load = useCallback(async () => {
        try {
            const result = await whatsappCenter("number_stats", { number_id: "all" });
            setStats(Object.fromEntries((result.data || []).map((row) => [String(row.number_id), row])));
        } catch (error) {
            console.error("number_stats:", error);
        }
    }, []);

    useEffect(() => {
        load();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") load();
        }, NUMBER_STATS_REFRESH_MS);
        return () => clearInterval(timer);
    }, [load]);

    if (!numbers.length) return null;
    const empty = { total: 0, sent: 0, delivered: 0, seen: 0, replied: 0, failed: 0, unread_chats: 0, chats_today: 0 };
    const visible = isAdmin ? numbers : numbers.filter((n) => String(n.id) === String(active));
    const total = Object.values(stats).reduce((sum, row) => {
        Object.keys(empty).forEach((k) => { sum[k] += Number(row[k] || 0); });
        return sum;
    }, { ...empty });

    const figures = (row) => (
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", fontSize: "12px", marginTop: "6px" }}>
            <span title="Sent in the last 30 days"><strong>{row.sent}</strong> sent</span>
            <span style={{ color: "#555" }}><strong>{row.delivered}</strong> delivered</span>
            <span style={{ color: "#0d6efd" }}><strong>{row.seen}</strong> seen</span>
            <span style={{ color: "#198754" }}><strong>{row.replied}</strong> replied</span>
            {row.failed > 0 && <span style={{ color: "#dc3545" }}><strong>{row.failed}</strong> failed</span>}
        </div>
    );
    const unreadBadge = (n) => n > 0 && (
        <span style={{ background: "#25D366", color: "#fff", borderRadius: "10px", padding: "1px 8px", fontSize: "11px", fontWeight: 700 }}>
            {n} unread chat{n === 1 ? "" : "s"}
        </span>
    );
    const cardStyle = (selected) => ({
        ...card, padding: "10px 12px", textAlign: "left", cursor: isAdmin ? "pointer" : "default",
        minWidth: "220px", flex: "1 1 220px", maxWidth: "360px",
        borderColor: selected ? GREEN : "#e3e3e3", borderWidth: selected ? 2 : 1,
        background: selected ? "#e7f5f3" : "#fff",
    });

    return (
        <div style={{ marginBottom: "14px" }}>
            <div style={{ fontSize: "12px", color: "#666", marginBottom: "6px" }}>
                {isAdmin ? "WhatsApp numbers (last 30 days) — click a number to see only its messages and chats:" : "Your WhatsApp number (last 30 days):"}
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                {isAdmin && numbers.length > 1 && (
                    <button type="button" onClick={() => setActiveNumber("all")} style={cardStyle(active === "all")}>
                        <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "center" }}>
                            <strong style={{ color: GREEN }}>🌐 All numbers</strong>
                            {unreadBadge(total.unread_chats)}
                        </div>
                        <div style={{ fontSize: "12px", color: "#666" }}>{numbers.length} numbers together</div>
                        {figures(total)}
                    </button>
                )}
                {visible.map((n) => {
                    const row = { ...empty, ...(stats[String(n.id)] || {}) };
                    return (
                        <button
                            key={n.id}
                            type="button"
                            onClick={() => isAdmin && setActiveNumber(String(n.id))}
                            style={{ ...cardStyle(String(active) === String(n.id)), opacity: n.active === false || Number(n.active) === 0 ? 0.6 : 1 }}
                        >
                            <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "center" }}>
                                <strong style={{ color: GREEN }}>📱 {n.label}</strong>
                                {unreadBadge(row.unread_chats)}
                            </div>
                            <div style={{ fontSize: "12px", color: "#666" }}>
                                {n.display_number || "—"}
                                {n.verified_name ? ` · ${n.verified_name}` : ""}
                                {Number(n.is_default) ? " · default" : ""}
                            </div>
                            {figures(row)}
                        </button>
                    );
                })}
                {isAdmin && numbers.length < 2 && (
                    <button type="button" onClick={onAddNumber} style={{ ...card, padding: "10px 12px", textAlign: "left", cursor: "pointer", borderStyle: "dashed", background: "#fffdf3", minWidth: "220px", flex: "1 1 220px", maxWidth: "360px" }}>
                        <strong style={{ color: GREEN }}>+ Add your marketing number</strong>
                        <div style={{ fontSize: "12px", color: "#666", marginTop: "4px" }}>
                            Only one number is set up. Open the Numbers tab and add the new number&apos;s Phone number ID and WhatsApp Business Account ID from Meta.
                        </div>
                    </button>
                )}
            </div>
        </div>
    );
};

// =====================================================================
// MESSAGES TAB
// =====================================================================
const MessagesTab = ({ campaignFilter, clearCampaignFilter, numberLabel, exportNumberName }) => {
    const [filters, setFilters] = useState({ from_date: daysAgo(30), to_date: today(), state: "", purpose: "", kind: "", template_name: "", search: "" });
    const [templateNames, setTemplateNames] = useState([]);
    const [rows, setRows] = useState([]);
    const [summary, setSummary] = useState(null);
    const [loading, setLoading] = useState(false);
    const [showCheck, setShowCheck] = useState(false);
    const [canCheck, setCanCheck] = useState(false);

    // quiet: background refresh, without the loading state or error toasts.
    const load = useCallback(async (quiet = false) => {
        if (!quiet) setLoading(true);
        try {
            await syncQuotationSends();
            const body = { ...filters, campaign_id: campaignFilter?.id || 0 };
            const [list, totals] = await Promise.all([
                whatsappCenter("messages", body),
                whatsappCenter("summary", body),
            ]);
            setRows(list.data || []);
            setSummary(totals.data || null);
            setCanCheck(!!totals.can_send);
        } catch (error) {
            if (!quiet) toast.error(error.message);
        } finally {
            if (!quiet) setLoading(false);
        }
    }, [filters, campaignFilter]);

    // Loads now, then refreshes by itself while the browser tab is visible.
    useEffect(() => {
        load();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") load(true);
        }, MESSAGES_REFRESH_MS);
        return () => clearInterval(timer);
    }, [load]);

    // Template names used so far (for the Template filter).
    useEffect(() => {
        whatsappCenter("template_names")
            .then((result) => setTemplateNames(result.data || []))
            .catch(() => {});
    }, []);

    const set = (key) => (e) => setFilters((previous) => ({ ...previous, [key]: e.target.value }));
    const setKind = (kind) => setFilters((previous) => ({
        ...previous,
        kind,
        template_name: kind === "text" ? "" : previous.template_name,
    }));

    const exportExcel = () => {
        const sheet = XLSX.utils.json_to_sheet(rows.map((row, i) => ({
            "S.No": i + 1,
            "Sent At": row.created_at,
            "Mobile": row.to_number,
            "Customer": row.customer_name || "",
            "WhatsApp Number": exportNumberName ? exportNumberName(row.number_id) : "",
            "Sent From": SOURCE[row.purpose] ? PURPOSE_LABEL[row.purpose] : "Web app",
            "Kind": row.is_template ? "Template" : "Normal message",
            "Type": PURPOSE_LABEL[row.purpose] || row.purpose,
            "Template": row.template_name || "",
            "Message": row.message || "",
            "Category": row.category || "",
            "Campaign": row.campaign_name || "",
            "Status": row.status,
            "Delivered At": row.delivered_at || "",
            "Seen At": row.read_at || "",
            "Replied At": row.replied_at || "",
            "Reply": row.reply_text || "",
            "Error": row.error || "",
            "Sent By": row.sent_by || "",
        })));
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, "WhatsApp Messages");
        XLSX.writeFile(book, "WhatsApp_Messages.xlsx");
    };

    const stat = (title, value, color, state) => (
        <button
            type="button"
            onClick={() => setFilters((previous) => ({ ...previous, state: previous.state === state ? "" : state }))}
            style={{ ...card, padding: "12px", textAlign: "left", cursor: "pointer", borderColor: filters.state === state ? color : "#e3e3e3", borderWidth: filters.state === state ? 2 : 1 }}
        >
            <div style={{ fontSize: "12px", color: "#666" }}>{title}</div>
            <div style={{ fontSize: "24px", fontWeight: 800, color }}>{value ?? "–"}</div>
        </button>
    );

    const pct = (n) => (summary?.sent ? ` (${Math.round((n / summary.sent) * 100)}%)` : "");

    return (
        <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: "10px", marginBottom: "14px" }}>
                {stat("Sent", summary?.sent, GREEN, "")}
                {stat(`Delivered${pct(summary?.delivered || 0)}`, summary?.delivered, "#555", "delivered")}
                {stat(`Seen${pct(summary?.seen || 0)}`, summary?.seen, "#0d6efd", "seen")}
                {stat(`Replied${pct(summary?.replied || 0)}`, summary?.replied, "#198754", "replied")}
                {stat("Not seen", summary ? summary.sent - summary.seen : null, "#8a5a00", "not_seen")}
                {stat("Failed", summary?.failed, "#dc3545", "failed")}
            </div>

            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center", marginBottom: "10px" }}>
                <span style={{ fontSize: "12px", fontWeight: 700, color: "#444" }}>Show:</span>
                {[
                    { key: "", label: "All messages", count: summary?.total },
                    { key: "template", label: "📋 Templates", count: summary?.templates },
                    { key: "text", label: "💬 Normal messages", count: summary?.texts },
                ].map((option) => (
                    <button
                        key={option.key || "all"}
                        type="button"
                        onClick={() => setKind(option.key)}
                        style={{ ...btn(filters.kind === option.key), padding: "6px 12px", fontSize: "13px" }}
                    >
                        {option.label}{option.count != null ? ` (${option.count})` : ""}
                    </button>
                ))}
                {summary?.outside > 0 && (
                    <span style={{ fontSize: "12px", color: "#666", marginLeft: "6px" }}>
                        {summary.outside} sent from the phone app or other apps
                    </span>
                )}
            </div>

            <div style={{ ...card, display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "flex-end", marginBottom: "12px" }}>
                <div><div style={{ fontSize: "11px" }}>From</div><input type="date" value={filters.from_date} onChange={set("from_date")} style={input} /></div>
                <div><div style={{ fontSize: "11px" }}>To</div><input type="date" value={filters.to_date} onChange={set("to_date")} style={input} /></div>
                <div>
                    <div style={{ fontSize: "11px" }}>Status</div>
                    <select value={filters.state} onChange={set("state")} style={input}>
                        <option value="">All</option>
                        <option value="not_delivered">Not delivered</option>
                        <option value="delivered">Delivered, not seen</option>
                        <option value="seen">Seen</option>
                        <option value="not_seen">Not seen</option>
                        <option value="replied">Replied</option>
                        <option value="not_replied">Not replied</option>
                        <option value="failed">Failed</option>
                    </select>
                </div>
                <div>
                    <div style={{ fontSize: "11px" }}>Sent from / Type</div>
                    <select value={filters.purpose} onChange={set("purpose")} style={input}>
                        <option value="">All</option>
                        <optgroup label="Sent from">
                            <option value="web_app">This web app</option>
                            <option value="outside">Outside the web app (all)</option>
                            <option value="phone_app">WhatsApp Business phone app</option>
                            <option value="other_app">Other apps (API)</option>
                        </optgroup>
                        <optgroup label="Web app type">
                            <option value="campaign">Campaign</option>
                            <option value="quotation">Quotation</option>
                            <option value="reply">Inbox reply</option>
                            <option value="password_link">Password link</option>
                            <option value="alert">Alert</option>
                        </optgroup>
                    </select>
                </div>
                {filters.kind !== "text" && (
                    <div>
                        <div style={{ fontSize: "11px" }}>Template</div>
                        <select value={filters.template_name} onChange={set("template_name")} style={{ ...input, maxWidth: "220px" }}>
                            <option value="">All templates</option>
                            {templateNames.map((t) => (
                                <option key={t.name} value={t.name}>{t.name} ({t.count})</option>
                            ))}
                        </select>
                    </div>
                )}
                <div style={{ flex: 1, minWidth: "180px" }}>
                    <div style={{ fontSize: "11px" }}>Search</div>
                    <input value={filters.search} onChange={set("search")} placeholder="Mobile, name, template, message, reply..." style={input} />
                </div>
                <button type="button" onClick={() => load()} style={btn(false)}>{loading ? "Loading..." : "Refresh"}</button>
                <button type="button" onClick={exportExcel} style={btn(false)} disabled={!rows.length}>Excel</button>
                {canCheck && (
                    <button type="button" onClick={() => setShowCheck(true)} style={btn(false)} title="Why are messages not delivered?">🩺 Check setup</button>
                )}
            </div>

            {showCheck && <SetupCheck onClose={() => setShowCheck(false)} />}

            {canCheck && !showCheck && summary && summary.sent > 0 && summary.delivered === 0 && summary.failed === 0 && (
                <div style={{ ...card, background: "#fff8e6", borderColor: "#f0d38a", marginBottom: "10px", fontSize: "13px" }}>
                    ⚠️ No message has a Delivered or Failed update yet. Usually Meta's webhook is not connected, so updates never arrive.{" "}
                    <button type="button" onClick={() => setShowCheck(true)} style={{ border: "none", background: "none", color: GREEN, cursor: "pointer", fontWeight: 700, padding: 0 }}>Check setup →</button>
                </div>
            )}

            {campaignFilter && (
                <div style={{ marginBottom: "10px", fontSize: "13px" }}>
                    Showing campaign <strong>{campaignFilter.name}</strong>{" "}
                    <button type="button" onClick={clearCampaignFilter} style={{ border: "none", background: "none", color: GREEN, cursor: "pointer", fontWeight: 700 }}>✕ Show all</button>
                </div>
            )}

            <div style={{ ...card, padding: 0, maxHeight: "60vh", overflow: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                        <tr>
                            <th style={th}>Sent</th>{numberLabel && <th style={th}>From number</th>}<th style={th}>Customer</th><th style={th}>Template / Type</th>
                            <th style={th}>Status</th><th style={th}>Delivered</th><th style={th}>Seen</th>
                            <th style={th}>Reply</th><th style={th}>By</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.id}>
                                <td style={{ ...td, whiteSpace: "nowrap" }}>{fmt(row.created_at)}</td>
                                {numberLabel && <td style={{ ...td, color: GREEN, fontWeight: 700 }}>📱 {numberLabel(row.number_id)}</td>}
                                <td style={td}>
                                    <div style={{ fontWeight: 700 }}>{row.customer_name || "—"}</div>
                                    <div style={{ color: "#666" }}>{row.to_number}</div>
                                </td>
                                <td style={{ ...td, maxWidth: "320px" }}>
                                    <div style={{ fontWeight: 700, color: GREEN }}>
                                        {row.is_template ? "📋 " : "💬 "}
                                        {row.template_name || (row.is_template ? "Template" : "Normal message")}
                                    </div>
                                    <div style={{ color: "#666" }}>
                                        {isOutside(row) ? (
                                            <span title={SOURCE[row.purpose].title} style={{ color: SOURCE[row.purpose].color, fontWeight: 700 }}>{SOURCE[row.purpose].label}</span>
                                        ) : (
                                            <span>{PURPOSE_LABEL[row.purpose] || row.purpose}</span>
                                        )}
                                        {row.category && <span style={{ textTransform: "capitalize" }}> · {row.category}</span>}
                                        {row.campaign_name && ` · ${row.campaign_name}`}
                                        {row.purpose === "quotation" && row.reference && ` · ${row.reference}`}
                                    </div>
                                    {!row.is_template && row.message && (
                                        <div style={{ marginTop: "3px", whiteSpace: "pre-wrap", color: "#222", maxHeight: "60px", overflow: "hidden" }} title={row.message}>
                                            {row.message}
                                        </div>
                                    )}
                                    {row.purpose === "other_app" && (
                                        <div style={{ marginTop: "3px", color: "#999", fontStyle: "italic" }}>Text not available</div>
                                    )}
                                </td>
                                <td style={td}>
                                    <StatusBadge row={row} />
                                    {row.status === "failed" && row.error && <div style={{ color: "#dc3545", maxWidth: "220px" }}>{row.error}</div>}
                                </td>
                                <td style={{ ...td, whiteSpace: "nowrap" }}>{fmt(row.delivered_at) || "—"}</td>
                                <td style={{ ...td, whiteSpace: "nowrap" }}>{fmt(row.read_at) || "—"}</td>
                                <td style={{ ...td, maxWidth: "260px" }}>
                                    {row.replied_at ? (
                                        <>
                                            <div style={{ color: "#198754", fontWeight: 700 }}>💬 {fmt(row.replied_at)}</div>
                                            <div style={{ whiteSpace: "pre-wrap" }}>{row.reply_text}</div>
                                        </>
                                    ) : <span style={{ color: "#999" }}>No reply</span>}
                                </td>
                                <td style={td}>{row.sent_by}</td>
                            </tr>
                        ))}
                        {!rows.length && (
                            <tr><td colSpan={numberLabel ? 9 : 8} style={{ ...td, textAlign: "center", padding: "30px", color: "#888" }}>{loading ? "Loading..." : "No messages for these filters."}</td></tr>
                        )}
                    </tbody>
                </table>
            </div>
        </>
    );
};

// =====================================================================
// SEND CAMPAIGN TAB
// =====================================================================
const SendTab = ({ canSend, onDone }) => {
    const [templates, setTemplates] = useState([]);
    const [templatesError, setTemplatesError] = useState("");
    const [selected, setSelected] = useState("");
    const [campaignName, setCampaignName] = useState("");
    const [params, setParams] = useState([]);
    const [headerValue, setHeaderValue] = useState("");
    const [recipientsText, setRecipientsText] = useState("");
    const [sheetRows, setSheetRows] = useState(null);
    const [progress, setProgress] = useState(null);
    const fileRef = useRef(null);
    const sender = useSenderProfile();

    useEffect(() => {
        whatsappCenter("templates")
            .then((result) => setTemplates(result.data || []))
            .catch((error) => setTemplatesError(error.message));
    }, []);

    const template = templates.find((t) => `${t.name}|${t.language}` === selected);

    useEffect(() => {
        const signed = template && senderTagsFor(template.name);
        setParams(template ? template.params.map((_, i) => signed?.[i] || "") : []);
        setHeaderValue(template ? templateImageUrl(template.name) : "");
    }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

    const recipients = useMemo(
        () => sheetRows || parseRecipients(recipientsText),
        [sheetRows, recipientsText]
    );

    // Excel/CSV: a column named mobile/phone/number, optional name column;
    // other columns can be used in values as {col:Column Name}.
    const loadSheet = async (file) => {
        if (!file) return;
        try {
            const book = XLSX.read(await file.arrayBuffer());
            const sheet = book.Sheets[book.SheetNames[0]];
            // The heading row may not be row 1 (title or notes above it):
            // use the first row within the top 20 that has a Mobile/Phone heading.
            const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false });
            const mobileHeading = (cell) => /mobile|phone|whatsapp|contact\s*no|number/i.test(String(cell)) && !/alternate|alt\.?\s|other|second/i.test(String(cell));
            let headerIndex = grid.slice(0, 20).findIndex((row) => row.some(mobileHeading));
            if (headerIndex < 0) headerIndex = 0;
            const data = XLSX.utils.sheet_to_json(sheet, { range: headerIndex, defval: "", raw: false });
            const keys = Object.keys(data[0] || {});
            const mobileKey = keys.find(mobileHeading) || keys.find((k) => /mobile|phone|number|whatsapp/i.test(k)) || keys[0];
            const nameKey = keys.find((k) => /^\s*(customer\s*|party\s*)?name\s*$/i.test(k)) || keys.find((k) => /name/i.test(k));
            const all = data.map((row) => ({
                mobile: String(row[mobileKey] || "").trim(),
                name: nameKey ? String(row[nameKey] || "").trim() : "",
                extra: Object.fromEntries(keys.map((k) => [k, String(row[k] ?? "")])),
            })).filter((row) => isMobile(row.mobile));
            let rows = uniqueByMobile(all);
            // No Phone heading found, or that column is empty: take every
            // cell that looks like a mobile number, with the cell left of it
            // (if it is text) as the name.
            if (!rows.length) {
                const found = [];
                grid.forEach((row) => {
                    row.forEach((cell, i) => {
                        if (isMobile(cell) && String(cell).replace(/\D/g, "").length <= 13) {
                            const left = [...row.slice(0, i)].reverse().find((c) => String(c).trim() && !/^[\d\s+()-]+$/.test(String(c)));
                            found.push({ mobile: String(cell).trim(), name: left ? String(left).trim() : "", extra: {} });
                        }
                    });
                });
                rows = uniqueByMobile(found);
            }
            if (!rows.length) {
                setSheetRows(null);
                toast.error(`No mobile numbers found in "${book.SheetNames[0]}" (the first sheet). Put the leads on the first sheet, with a "Phone" or "Mobile" column.`);
                return;
            }
            setSheetRows(rows);
            const skipped = all.length - rows.length;
            toast.success(`${rows.length} numbers loaded from ${file.name} (columns "${mobileKey}"${nameKey ? ` and "${nameKey}"` : ""})` + (skipped ? `, ${skipped} duplicate(s) skipped` : ""));
        } catch (error) {
            toast.error(`Could not read the file: ${error.message}`);
        }
    };

    const previewBody = template
        ? template.params.reduce((text, name, i) => {
            const sample = fillSenderTags(params[i] || `{{${name}}}`, sender).replace("{name}", recipients[0]?.name || "Customer");
            return text.split(`{{${name}}}`).join(sample);
        }, template.body)
        : "";

    const send = async () => {
        if (!template) return toast.error("Choose a template");
        if (!recipients.length) return toast.error("Add mobile numbers");
        if (template.params.some((_, i) => !String(params[i] || "").trim())) {
            return toast.error("Fill in every template value");
        }
        const usesTag = (tag) => params.some((v) => String(v || "").includes(tag));
        if (usesTag("{my_name}") && !sender.name) return toast.error("Your name is not in your profile: add it in Edit Profile");
        if (usesTag("{my_mobile}") && !sender.mobile) return toast.error("Your mobile is not in your profile: add it in Edit Profile");
        const values = params.map((v) => fillSenderTags(v, sender));
        if (["IMAGE", "DOCUMENT", "VIDEO"].includes(template.header?.format) && !headerValue.startsWith("https://")) {
            return toast.error(`Paste a public https link to the ${template.header.format.toLowerCase()}`);
        }
        const kind = template.category === "marketing" ? "MARKETING" : template.category.toUpperCase();
        if (!window.confirm(`Send "${template.name}" (${kind}) to ${recipients.length} number(s)? WhatsApp charges per message.`)) return;

        const totals = { sent: 0, failed: 0, skipped: 0, opted_out: 0, errors: [] };
        let campaignId = 0;
        setProgress({ done: 0, total: recipients.length, ...totals });

        try {
            for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
                const batch = recipients.slice(i, i + BATCH_SIZE);
                const result = await whatsappCenter("campaign", {
                    campaign_id: campaignId,
                    total: recipients.length,
                    name: campaignName,
                    template_name: template.name,
                    language: template.language,
                    category: template.category,
                    param_names: template.params,
                    params: values,
                    header_format: template.header?.format || "",
                    header_value: headerValue,
                    recipients: batch,
                });
                campaignId = result.campaign_id;
                ["sent", "failed", "skipped", "opted_out"].forEach((k) => { totals[k] += result[k] || 0; });
                totals.errors.push(...(result.errors || []));
                setProgress({ done: Math.min(i + BATCH_SIZE, recipients.length), total: recipients.length, ...totals });
                if (result.sent === 0 && result.failed >= 3) break;
            }
            toast.success(`Campaign sent: ${totals.sent} sent, ${totals.failed} failed`);
            onDone?.();
        } catch (error) {
            toast.error(error.message);
            setProgress((previous) => ({ ...previous, errors: [...(previous?.errors || []), error.message] }));
        }
    };

    const sending = progress && progress.done < progress.total && !progress.errors.length;

    if (!canSend) {
        return <div style={card}>You can view messages but not send them. Ask Admin for <strong>WhatsApp Center</strong> page access.</div>;
    }

    return (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)", gap: "14px" }} className="wa-send-grid">
            <div style={card}>
                <label style={{ ...label, marginTop: 0 }}>Approved template</label>
                {templatesError ? (
                    <div style={{ color: "#dc3545", fontSize: "13px" }}>{templatesError}</div>
                ) : (
                    <select value={selected} onChange={(e) => setSelected(e.target.value)} style={input}>
                        <option value="">{templates.length ? "Choose template..." : "Loading templates..."}</option>
                        {["marketing", "utility", "authentication"].map((category) => {
                            const list = templates.filter((t) => t.category === category);
                            return list.length ? (
                                <optgroup key={category} label={category.toUpperCase()}>
                                    {list.map((t) => <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>{t.name} ({t.language})</option>)}
                                </optgroup>
                            ) : null;
                        })}
                    </select>
                )}
                <div style={{ fontSize: "11px", color: "#666", marginTop: "4px" }}>
                    Create templates in the 📝 Templates tab. Only approved ones appear here.
                </div>

                {template && (
                    <>
                        {template.header?.format === "TEXT" && template.header_has_param && (
                            <>
                                <label style={label}>Header value</label>
                                <input value={headerValue} onChange={(e) => setHeaderValue(e.target.value)} style={input} placeholder={template.header.text} />
                            </>
                        )}
                        {["IMAGE", "DOCUMENT", "VIDEO"].includes(template.header?.format) && (
                            <>
                                <label style={label}>{template.header.format.toLowerCase()} link (public https URL)</label>
                                <input value={headerValue} onChange={(e) => setHeaderValue(e.target.value)} style={input} placeholder="https://..." />
                            </>
                        )}
                        {template.params.map((name, i) => (
                            <div key={name}>
                                <label style={label}>Value for {`{{${name}}}`}</label>
                                <input
                                    value={params[i] || ""}
                                    onChange={(e) => setParams((previous) => previous.map((v, j) => (j === i ? e.target.value : v)))}
                                    style={input}
                                    placeholder={i === 0 ? "{name}  ← customer's name" : "Text"}
                                />
                            </div>
                        ))}
                        {template.params.length > 0 && (
                            <div style={{ fontSize: "11px", color: "#666", marginTop: "4px" }}>
                                <code>{"{name}"}</code> is replaced with each customer's name. From an Excel file you can also use <code>{"{col:Column Name}"}</code>.
                                {" "}<code>{"{my_name}"}</code> and <code>{"{my_mobile}"}</code> are your own name and mobile from your profile{sender.ready ? ` (${sender.name || "no name"}, ${sender.mobile || "no mobile"})` : ""}.
                            </div>
                        )}
                    </>
                )}

                <label style={label}>Campaign name (optional)</label>
                <input value={campaignName} onChange={(e) => setCampaignName(e.target.value)} style={input} placeholder="e.g. Diwali offer 2026" />

                <label style={label}>Mobile numbers</label>
                {sheetRows ? (
                    <div style={{ fontSize: "13px", padding: "10px", background: "#f1f8f5", borderRadius: "6px" }}>
                        <strong>{sheetRows.length}</strong> numbers from Excel.{" "}
                        <button type="button" onClick={() => { setSheetRows(null); if (fileRef.current) fileRef.current.value = ""; }} style={{ border: "none", background: "none", color: GREEN, cursor: "pointer", fontWeight: 700 }}>Remove</button>
                    </div>
                ) : (
                    <textarea
                        value={recipientsText}
                        onChange={(e) => setRecipientsText(e.target.value)}
                        rows={7}
                        style={{ ...input, fontFamily: "monospace" }}
                        placeholder={"One per line (or paste the Name and Phone columns from Excel):\n9876543210, Rahul\nAnitha\t9447000000"}
                    />
                )}
                <div style={{ marginTop: "6px", fontSize: "12px" }}>
                    or upload Excel/CSV (first sheet; a "Phone" or "Mobile" column, optional "Name"; headings may be below a title row):{" "}
                    <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={(e) => loadSheet(e.target.files?.[0])} />
                </div>

                {template?.category === "marketing" && (
                    <div style={{ marginTop: "12px", padding: "9px 10px", background: "#fff8e1", border: "1px solid #ffe08a", borderRadius: "6px", color: "#705d00", fontSize: "12px" }}>
                        Marketing: only send to customers who agreed to receive WhatsApp offers from you. Numbers that replied STOP are skipped automatically.
                    </div>
                )}

                <div style={{ marginTop: "14px", display: "flex", gap: "8px", alignItems: "center" }}>
                    <button type="button" onClick={send} disabled={!!sending} style={btn(true, !!sending)}>
                        {sending ? `Sending ${progress.done}/${progress.total}...` : `Send to ${recipients.length} number(s)`}
                    </button>
                </div>

                {progress && (
                    <div style={{ marginTop: "12px", fontSize: "13px" }}>
                        <div style={{ height: "6px", background: "#e5e5e5", borderRadius: "3px", overflow: "hidden" }}>
                            <div style={{ height: "100%", width: `${(progress.done / progress.total) * 100}%`, background: "#25D366" }} />
                        </div>
                        <div style={{ marginTop: "6px" }}>
                            ✓ {progress.sent} sent · ❌ {progress.failed} failed · {progress.skipped} invalid/duplicate · {progress.opted_out} opted out
                        </div>
                        {progress.errors.length > 0 && (
                            <ul style={{ color: "#dc3545", fontSize: "12px", paddingLeft: "18px" }}>
                                {progress.errors.slice(0, 10).map((e, i) => <li key={i}>{e}</li>)}
                            </ul>
                        )}
                    </div>
                )}
            </div>

            <div style={card}>
                <div style={{ fontWeight: 800, marginBottom: "10px" }}>Preview</div>
                {template ? (
                    <div style={{ background: "#e5ddd5", padding: "16px", borderRadius: "8px" }}>
                        <div style={{ background: "#fff", borderRadius: "8px", padding: "10px 12px", maxWidth: "320px", boxShadow: "0 1px 1px rgba(0,0,0,0.1)" }}>
                            {template.header?.format === "TEXT" && (
                                <div style={{ fontWeight: 800, marginBottom: "6px" }}>{headerValue || template.header.text}</div>
                            )}
                            {["IMAGE", "DOCUMENT", "VIDEO"].includes(template.header?.format) && (
                                <div style={{ background: "#eee", borderRadius: "6px", padding: "20px", textAlign: "center", marginBottom: "6px", color: "#666", fontSize: "12px" }}>
                                    {template.header.format === "IMAGE" ? "🖼️" : template.header.format === "VIDEO" ? "🎬" : "📄"} {template.header.format.toLowerCase()}
                                </div>
                            )}
                            <div style={{ whiteSpace: "pre-wrap", fontSize: "13px" }}>{previewBody}</div>
                            {template.footer && <div style={{ color: "#888", fontSize: "11px", marginTop: "6px" }}>{template.footer}</div>}
                        </div>
                        {template.buttons.map((b) => (
                            <div key={b} style={{ background: "#fff", borderRadius: "8px", marginTop: "4px", padding: "8px", textAlign: "center", color: "#0d6efd", fontSize: "13px", maxWidth: "320px" }}>{b}</div>
                        ))}
                    </div>
                ) : (
                    <div style={{ color: "#888", fontSize: "13px" }}>Choose a template to see the message.</div>
                )}
                {recipients.length > 0 && (
                    <div style={{ marginTop: "12px", fontSize: "12px", color: "#444" }}>
                        First numbers: {recipients.slice(0, 5).map((r) => r.name ? `${r.name} (${r.mobile})` : r.mobile).join(", ")}
                        {recipients.length > 5 && ` … +${recipients.length - 5} more`}
                    </div>
                )}
            </div>
        </div>
    );
};

// =====================================================================
// CAMPAIGNS TAB
// =====================================================================
const CampaignsTab = ({ onOpen }) => {
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        whatsappCenter("campaigns")
            .then((result) => setRows(result.data || []))
            .catch((error) => toast.error(error.message))
            .finally(() => setLoading(false));
    }, []);

    const pct = (n, total) => (Number(total) ? `${n || 0} (${Math.round(((n || 0) / total) * 100)}%)` : n || 0);

    return (
        <div style={{ ...card, padding: 0, overflow: "auto", maxHeight: "70vh" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                    <tr>
                        <th style={th}>Date</th><th style={th}>Campaign</th><th style={th}>Template</th><th style={th}>Numbers</th>
                        <th style={th}>Sent</th><th style={th}>Delivered</th><th style={th}>Seen</th><th style={th}>Replied</th>
                        <th style={th}>Failed</th><th style={th}>By</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.id} onClick={() => onOpen(row)} style={{ cursor: "pointer" }} title="Show messages">
                            <td style={{ ...td, whiteSpace: "nowrap" }}>{fmt(row.created_at)}</td>
                            <td style={{ ...td, fontWeight: 700, color: GREEN }}>{row.name}</td>
                            <td style={td}>{row.template_name}<div style={{ color: "#666", textTransform: "capitalize" }}>{row.category}</div></td>
                            <td style={td}>{row.total}</td>
                            <td style={td}>{row.sent || 0}</td>
                            <td style={td}>{pct(row.delivered, row.sent)}</td>
                            <td style={{ ...td, color: "#0d6efd", fontWeight: 700 }}>{pct(row.seen, row.sent)}</td>
                            <td style={{ ...td, color: "#198754", fontWeight: 700 }}>{pct(row.replied, row.sent)}</td>
                            <td style={{ ...td, color: Number(row.failed) ? "#dc3545" : undefined }}>{row.failed || 0}</td>
                            <td style={td}>{row.sent_by}</td>
                        </tr>
                    ))}
                    {!rows.length && (
                        <tr><td colSpan={10} style={{ ...td, textAlign: "center", padding: "30px", color: "#888" }}>{loading ? "Loading..." : "No campaigns yet."}</td></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
};

// =====================================================================
// INBOX TAB
// =====================================================================
// One conversation = one customer on one business number.
const chatKey = (chat) => `${chat?.number_id ?? ""}:${chat?.number ?? ""}`;

const InboxTab = ({ canSend, onUnreadChange, numberLabel }) => {
    const [chats, setChats] = useState([]);
    const [active, setActive] = useState(null);
    const [thread, setThread] = useState({ data: [], can_reply: false, opted_out: false });
    const [text, setText] = useState("");
    const [sending, setSending] = useState(false);
    const [search, setSearch] = useState("");
    const bottomRef = useRef(null);

    const loadChats = useCallback(async () => {
        try {
            const result = await whatsappCenter("inbox");
            setChats(result.data || []);
            onUnreadChange?.((result.data || []).filter((c) => c.unseen > 0).length);
        } catch (error) {
            console.error(error);
        }
    }, [onUnreadChange]);

    const loadThread = useCallback(async (chat) => {
        try {
            const result = await whatsappCenter("thread", { number: chat.number, number_id: chat.number_id });
            setThread(result);
        } catch (error) {
            toast.error(error.message);
        }
    }, []);

    // Live inbox: new messages and replies show up within a few seconds
    // (checked every 5 s while the browser tab is visible, and at once when
    // you come back to the tab). Quotation API sends are synced first so
    // they appear in the chats too.
    useEffect(() => {
        const refresh = () => {
            loadChats();
            if (active) loadThread(active);
        };
        syncQuotationSends().then(refresh);
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") refresh();
        }, INBOX_REFRESH_MS);
        const onVisible = () => {
            if (document.visibilityState === "visible") syncQuotationSends().then(refresh);
        };
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [loadChats, loadThread, active]);

    useEffect(() => { bottomRef.current?.scrollIntoView({ block: "end" }); }, [thread.data.length]);

    const open = async (chat) => {
        setActive(chat);
        setText("");
        await loadThread(chat);
        if (chat.unseen > 0 && canSend) {
            whatsappCenter("mark_seen", { number: chat.number, number_id: chat.number_id }).then(loadChats).catch(() => {});
        }
    };

    const reply = async () => {
        if (!text.trim() || !active) return;
        setSending(true);
        try {
            await whatsappCenter("reply", { number: active.number, number_id: active.number_id, text });
            setText("");
            await loadThread(active);
            loadChats();
        } catch (error) {
            toast.error(error.message);
        } finally {
            setSending(false);
        }
    };

    const toggleOptout = async () => {
        try {
            await whatsappCenter(thread.opted_out ? "optin" : "optout", { number: active.number, number_id: active.number_id });
            loadThread(active);
        } catch (error) {
            toast.error(error.message);
        }
    };

    const visible = chats.filter((c) => !search || `${c.number} ${c.name || ""}`.toLowerCase().includes(search.toLowerCase()));

    return (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(220px, 320px) 1fr", gap: "12px", height: "70vh" }} className="wa-inbox-grid">
            <div style={{ ...card, padding: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
                <div style={{ padding: "8px" }}>
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search number or name" style={input} />
                </div>
                <div style={{ overflowY: "auto", flex: 1 }}>
                    {visible.map((chat) => (
                        <button
                            key={chatKey(chat)}
                            type="button"
                            onClick={() => open(chat)}
                            style={{ display: "block", width: "100%", textAlign: "left", border: "none", borderTop: "1px solid #f0f0f0", padding: "10px 12px", cursor: "pointer", background: chatKey(active) === chatKey(chat) ? "#e7f5f3" : "#fff" }}
                        >
                            <div style={{ display: "flex", justifyContent: "space-between", gap: "6px" }}>
                                <strong style={{ fontSize: "13px" }}>{chat.name || `+${chat.number}`}</strong>
                                <span style={{ fontSize: "11px", color: chat.unseen ? "#25D366" : "#888" }}>{fmt(chat.last_at)}</span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", gap: "6px", marginTop: "2px" }}>
                                <span style={{ fontSize: "12px", color: "#666", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {chat.last_direction === "out" ? "You: " : ""}{chat.last_text}
                                </span>
                                {chat.unseen > 0 && <span style={{ background: "#25D366", color: "#fff", borderRadius: "10px", padding: "0 7px", fontSize: "11px", fontWeight: 700 }}>{chat.unseen}</span>}
                            </div>
                            {numberLabel && <div style={{ fontSize: "11px", color: GREEN, marginTop: "2px" }}>📱 {numberLabel(chat.number_id)}</div>}
                        </button>
                    ))}
                    {!visible.length && <div style={{ padding: "20px", color: "#888", fontSize: "13px" }}>No conversations yet. Replies appear here once the webhook is connected.</div>}
                </div>
            </div>

            <div style={{ ...card, padding: 0, display: "flex", flexDirection: "column", overflow: "hidden" }}>
                {active ? (
                    <>
                        <div style={{ padding: "10px 14px", background: GREEN, color: "#fff", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <div>
                                <div style={{ fontWeight: 800 }}>{active.name || `+${active.number}`}</div>
                                <div style={{ fontSize: "11px", opacity: 0.85 }}>+{active.number}{numberLabel ? ` · on ${numberLabel(active.number_id)}` : ""}{thread.opted_out ? " · opted out of marketing" : ""}</div>
                            </div>
                            {canSend && (
                                <button type="button" onClick={toggleOptout} style={{ border: "1px solid #fff", background: "transparent", color: "#fff", borderRadius: "5px", padding: "4px 8px", cursor: "pointer", fontSize: "11px" }}>
                                    {thread.opted_out ? "Allow marketing" : "Stop marketing"}
                                </button>
                            )}
                        </div>
                        <div style={{ flex: 1, overflowY: "auto", background: "#e5ddd5", padding: "12px" }}>
                            {thread.data.map((m) => (
                                <div key={m.id} style={{ display: "flex", justifyContent: m.direction === "out" ? "flex-end" : "flex-start", marginBottom: "6px" }}>
                                    <div style={{ maxWidth: "75%", background: m.direction === "out" ? "#dcf8c6" : "#fff", borderRadius: "8px", padding: "7px 10px", fontSize: "13px", boxShadow: "0 1px 1px rgba(0,0,0,0.1)" }}>
                                        {m.direction === "out" && m.template_name && (
                                            <div style={{ fontSize: "11px", color: GREEN, fontWeight: 700 }}>📋 {m.template_name}</div>
                                        )}
                                        <div style={{ whiteSpace: "pre-wrap" }}>
                                            {m.text || (m.direction === "in" ? `[${m.type}]` : `[${m.type}]`)}
                                        </div>
                                        <div style={{ fontSize: "10px", color: "#888", textAlign: "right", marginTop: "2px" }}>
                                            {fmt(m.at)}{" "}
                                            {m.direction === "out" && (
                                                m.status === "failed"
                                                    ? <span style={{ color: "#dc3545" }} title={m.error || ""}>❌</span>
                                                    : m.read_at ? <span style={{ color: "#0d6efd" }}>✓✓</span>
                                                        : m.delivered_at ? "✓✓" : "✓"
                                            )}
                                            {m.direction === "out" && m.sent_by && ` · ${m.sent_by}`}
                                        </div>
                                    </div>
                                </div>
                            ))}
                            <div ref={bottomRef} />
                        </div>
                        {canSend && (
                            thread.can_reply ? (
                                <div style={{ display: "flex", gap: "8px", padding: "8px", borderTop: "1px solid #ddd" }}>
                                    <textarea
                                        value={text}
                                        onChange={(e) => setText(e.target.value)}
                                        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); reply(); } }}
                                        rows={2}
                                        placeholder="Type a reply (Enter to send, Shift+Enter for new line)"
                                        style={{ ...input, resize: "none" }}
                                    />
                                    <button type="button" onClick={reply} disabled={sending || !text.trim()} style={btn(true, sending || !text.trim())}>
                                        {sending ? "..." : "Send"}
                                    </button>
                                </div>
                            ) : (
                                <div style={{ padding: "10px", fontSize: "12px", color: "#705d00", background: "#fff8e1", borderTop: "1px solid #ffe08a" }}>
                                    The customer hasn't messaged in the last 24 hours, so WhatsApp only allows an approved template. Use <strong>Send Campaign</strong> with this number.
                                </div>
                            )
                        )}
                    </>
                ) : (
                    <div style={{ margin: "auto", color: "#888" }}>Choose a conversation</div>
                )}
            </div>
        </div>
    );
};

// =====================================================================
// PAGE
// =====================================================================
const TABS = [
    { key: "messages", label: "📊 Messages & Status" },
    { key: "send", label: "📤 Send Campaign" },
    { key: "campaigns", label: "📁 Campaigns" },
    { key: "inbox", label: "💬 Inbox" },
    { key: "templates", label: "📝 Templates" },
    { key: "numbers", label: "📱 Numbers", adminOnly: true },
];

export default function WhatsAppCenter() {
    // The banner's WhatsApp menu opens a tab with ?tab=send / campaigns / inbox.
    const [searchParams, setSearchParams] = useSearchParams();
    const tabParam = searchParams.get("tab");
    const tab = TABS.some((t) => t.key === tabParam) ? tabParam : "messages";
    const setTab = (key) => setSearchParams(key === "messages" ? {} : { tab: key });
    const [canSend, setCanSend] = useState(false);
    const [isAdmin, setIsAdmin] = useState(false);
    const [unread, setUnread] = useState(0);
    const [campaignFilter, setCampaignFilter] = useState(null);
    const numbersState = useWaNumbers({ allowAll: true });
    const { active, numbers, ready } = numbersState;

    // In "All numbers" the Inbox shows which number each chat is on.
    const numberLabel = useMemo(() => {
        if (active !== "all" || numbers.length < 2) return null;
        const byId = Object.fromEntries(numbers.map((n) => [String(n.id), n]));
        return (id) => numberName(byId[String(id)]) || "Unknown number";
    }, [active, numbers]);

    // Excel export always names the number.
    const exportNumberName = useMemo(() => {
        const byId = Object.fromEntries(numbers.map((n) => [String(n.id), n]));
        return (id) => numberName(byId[String(id)]) || "";
    }, [numbers]);

    useEffect(() => {
        if (!ready) return;
        whatsappCenter("summary")
            .then((result) => {
                setCanSend(!!result.can_send);
                setIsAdmin(!!result.is_admin);
                setUnread(result.data?.unread_chats || 0);
            })
            .catch((error) => toast.error(error.message));
    }, [ready, active]);

    const tabs = TABS.filter((t) => !t.adminOnly || isAdmin);

    return (
        <>
            <Banner />
            <style>{`
                @media (max-width: 800px) {
                    .wa-send-grid, .wa-inbox-grid { grid-template-columns: 1fr !important; height: auto !important; }
                }
            `}</style>
            <div style={{ maxWidth: "1400px", margin: "0 auto", padding: "16px", background: "#f6f7f6", minHeight: "100vh" }}>
                <h2 style={{ margin: "0 0 4px", color: GREEN }}>WhatsApp Center</h2>
                <div style={{ fontSize: "13px", color: "#666", marginBottom: "10px" }}>
                    Every message from the business WhatsApp number (this web app, the phone app and other apps): who received, saw and replied.
                </div>
                <div style={{ marginBottom: "14px" }}>
                    <NumberSwitcher state={numbersState} allowAll />
                </div>

                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "14px" }}>
                    {tabs.map((t) => (
                        <button
                            key={t.key}
                            type="button"
                            onClick={() => { setTab(t.key); if (t.key !== "messages") setCampaignFilter(null); }}
                            style={{ ...btn(tab === t.key), position: "relative" }}
                        >
                            {t.label}
                            {t.key === "inbox" && unread > 0 && (
                                <span style={{ marginLeft: "6px", background: "#25D366", color: "#fff", borderRadius: "10px", padding: "0 7px", fontSize: "11px" }}>{unread}</span>
                            )}
                        </button>
                    ))}
                </div>

                {ready && (tab === "messages" || tab === "inbox") && (
                    <NumberCards numbersState={numbersState} onAddNumber={() => setTab("numbers")} />
                )}

                {/* Each tab loads again when another number is chosen. */}
                {ready && (
                    <React.Fragment key={active}>
                        {tab === "messages" && <MessagesTab campaignFilter={campaignFilter} clearCampaignFilter={() => setCampaignFilter(null)} numberLabel={numberLabel} exportNumberName={exportNumberName} />}
                        {tab === "send" && <SendTab canSend={canSend} onDone={() => {}} />}
                        {tab === "campaigns" && <CampaignsTab onOpen={(row) => { setCampaignFilter(row); setTab("messages"); }} />}
                        {tab === "inbox" && <InboxTab canSend={canSend} onUnreadChange={setUnread} numberLabel={numberLabel} />}
                        {tab === "templates" && <TemplatesTab canSend={canSend} isAdmin={isAdmin} />}
                        {tab === "numbers" && isAdmin && <NumbersTab numbersState={numbersState} />}
                    </React.Fragment>
                )}
            </div>
        </>
    );
}
