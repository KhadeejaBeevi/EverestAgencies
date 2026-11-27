import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as XLSX from "xlsx";
import { toast } from "react-toastify";
import { useSearchParams } from "react-router-dom";
import Banner from "../../components/Banner/Banner.jsx";
import { whatsappCenter } from "../../api/waCenterApi";
import TemplatesTab from "./TemplatesTab.jsx";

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

// "9876543210, Rahul" per line → [{mobile, name}]
const parseRecipients = (text) =>
    text.split(/\r?\n/).map((line) => {
        const [mobile, ...rest] = line.split(/[,\t;]/);
        return { mobile: (mobile || "").trim(), name: rest.join(" ").trim() };
    }).filter((row) => row.mobile.replace(/\D/g, "").length >= 10);

const StatusBadge = ({ row }) => {
    if (row.status === "failed") {
        return <span title={row.error || ""} style={{ color: "#dc3545", fontWeight: 700 }}>❌ Failed</span>;
    }
    if (row.read_at) return <span style={{ color: "#0d6efd", fontWeight: 700 }}>✓✓ Seen</span>;
    if (row.delivered_at) return <span style={{ color: "#555", fontWeight: 700 }}>✓✓ Delivered</span>;
    return <span style={{ color: "#888", fontWeight: 700 }}>✓ Sent</span>;
};

// =====================================================================
// MESSAGES TAB
// =====================================================================
const MessagesTab = ({ campaignFilter, clearCampaignFilter }) => {
    const [filters, setFilters] = useState({ from_date: daysAgo(30), to_date: today(), state: "", purpose: "", search: "" });
    const [rows, setRows] = useState([]);
    const [summary, setSummary] = useState(null);
    const [loading, setLoading] = useState(false);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const body = { ...filters, campaign_id: campaignFilter?.id || 0 };
            const [list, totals] = await Promise.all([
                whatsappCenter("messages", body),
                whatsappCenter("summary", filters),
            ]);
            setRows(list.data || []);
            setSummary(totals.data || null);
        } catch (error) {
            toast.error(error.message);
        } finally {
            setLoading(false);
        }
    }, [filters, campaignFilter]);

    useEffect(() => { load(); }, [load]);

    const set = (key) => (e) => setFilters((previous) => ({ ...previous, [key]: e.target.value }));

    const exportExcel = () => {
        const sheet = XLSX.utils.json_to_sheet(rows.map((row, i) => ({
            "S.No": i + 1,
            "Sent At": row.created_at,
            "Mobile": row.to_number,
            "Customer": row.customer_name || "",
            "Type": row.purpose,
            "Template": row.template_name || "",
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
                    <div style={{ fontSize: "11px" }}>Type</div>
                    <select value={filters.purpose} onChange={set("purpose")} style={input}>
                        <option value="">All</option>
                        <option value="campaign">Campaign</option>
                        <option value="quotation">Quotation</option>
                        <option value="reply">Inbox reply</option>
                        <option value="password_link">Password link</option>
                        <option value="alert">Alert</option>
                    </select>
                </div>
                <div style={{ flex: 1, minWidth: "180px" }}>
                    <div style={{ fontSize: "11px" }}>Search</div>
                    <input value={filters.search} onChange={set("search")} placeholder="Mobile, name, template, reply..." style={input} />
                </div>
                <button type="button" onClick={load} style={btn(false)}>{loading ? "Loading..." : "Refresh"}</button>
                <button type="button" onClick={exportExcel} style={btn(false)} disabled={!rows.length}>Excel</button>
            </div>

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
                            <th style={th}>Sent</th><th style={th}>Customer</th><th style={th}>Template / Type</th>
                            <th style={th}>Status</th><th style={th}>Delivered</th><th style={th}>Seen</th>
                            <th style={th}>Reply</th><th style={th}>By</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((row) => (
                            <tr key={row.id}>
                                <td style={{ ...td, whiteSpace: "nowrap" }}>{fmt(row.created_at)}</td>
                                <td style={td}>
                                    <div style={{ fontWeight: 700 }}>{row.customer_name || "—"}</div>
                                    <div style={{ color: "#666" }}>{row.to_number}</div>
                                </td>
                                <td style={td}>
                                    <div style={{ fontWeight: 700, color: GREEN }}>{row.template_name || row.purpose}</div>
                                    <div style={{ color: "#666" }}>
                                        {row.category && <span style={{ textTransform: "capitalize" }}>{row.category}</span>}
                                        {row.campaign_name && ` · ${row.campaign_name}`}
                                        {row.purpose === "quotation" && row.reference && ` · ${row.reference}`}
                                    </div>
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
                            <tr><td colSpan={8} style={{ ...td, textAlign: "center", padding: "30px", color: "#888" }}>{loading ? "Loading..." : "No messages for these filters."}</td></tr>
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

    useEffect(() => {
        whatsappCenter("templates")
            .then((result) => setTemplates(result.data || []))
            .catch((error) => setTemplatesError(error.message));
    }, []);

    const template = templates.find((t) => `${t.name}|${t.language}` === selected);

    useEffect(() => {
        setParams(template ? template.params.map(() => "") : []);
        setHeaderValue("");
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
            const data = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: "" });
            const keys = Object.keys(data[0] || {});
            const mobileKey = keys.find((k) => /mobile|phone|number|whatsapp/i.test(k)) || keys[0];
            const nameKey = keys.find((k) => /name/i.test(k));
            const rows = data.map((row) => ({
                mobile: String(row[mobileKey] || "").trim(),
                name: nameKey ? String(row[nameKey] || "").trim() : "",
                extra: Object.fromEntries(keys.map((k) => [k, String(row[k] ?? "")])),
            })).filter((row) => row.mobile.replace(/\D/g, "").length >= 10);
            setSheetRows(rows);
            toast.success(`${rows.length} numbers loaded from ${file.name}`);
        } catch (error) {
            toast.error(`Could not read the file: ${error.message}`);
        }
    };

    const previewBody = template
        ? template.params.reduce((text, name, i) => {
            const sample = (params[i] || `{{${name}}}`).replace("{name}", recipients[0]?.name || "Customer");
            return text.split(`{{${name}}}`).join(sample);
        }, template.body)
        : "";

    const send = async () => {
        if (!template) return toast.error("Choose a template");
        if (!recipients.length) return toast.error("Add mobile numbers");
        if (template.params.some((_, i) => !String(params[i] || "").trim())) {
            return toast.error("Fill in every template value");
        }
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
                    params,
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
                        placeholder={"One per line:  mobile, name\n9876543210, Rahul\n9447000000, Anitha"}
                    />
                )}
                <div style={{ marginTop: "6px", fontSize: "12px" }}>
                    or upload Excel/CSV (column "Mobile", optional "Name"):{" "}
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
const InboxTab = ({ canSend, onUnreadChange }) => {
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

    const loadThread = useCallback(async (number) => {
        try {
            const result = await whatsappCenter("thread", { number });
            setThread(result);
        } catch (error) {
            toast.error(error.message);
        }
    }, []);

    // New replies show up every 15 seconds.
    useEffect(() => {
        loadChats();
        const timer = setInterval(() => {
            loadChats();
            if (active) loadThread(active.number);
        }, 15000);
        return () => clearInterval(timer);
    }, [loadChats, loadThread, active]);

    useEffect(() => { bottomRef.current?.scrollIntoView({ block: "end" }); }, [thread.data.length]);

    const open = async (chat) => {
        setActive(chat);
        setText("");
        await loadThread(chat.number);
        if (chat.unseen > 0 && canSend) {
            whatsappCenter("mark_seen", { number: chat.number }).then(loadChats).catch(() => {});
        }
    };

    const reply = async () => {
        if (!text.trim() || !active) return;
        setSending(true);
        try {
            await whatsappCenter("reply", { number: active.number, text });
            setText("");
            await loadThread(active.number);
            loadChats();
        } catch (error) {
            toast.error(error.message);
        } finally {
            setSending(false);
        }
    };

    const toggleOptout = async () => {
        try {
            await whatsappCenter(thread.opted_out ? "optin" : "optout", { number: active.number });
            loadThread(active.number);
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
                            key={chat.number}
                            type="button"
                            onClick={() => open(chat)}
                            style={{ display: "block", width: "100%", textAlign: "left", border: "none", borderTop: "1px solid #f0f0f0", padding: "10px 12px", cursor: "pointer", background: active?.number === chat.number ? "#e7f5f3" : "#fff" }}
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
                                <div style={{ fontSize: "11px", opacity: 0.85 }}>+{active.number}{thread.opted_out ? " · opted out of marketing" : ""}</div>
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

    useEffect(() => {
        whatsappCenter("summary")
            .then((result) => {
                setCanSend(!!result.can_send);
                setIsAdmin(!!result.is_admin);
                setUnread(result.data?.unread_chats || 0);
            })
            .catch((error) => toast.error(error.message));
    }, []);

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
                <div style={{ fontSize: "13px", color: "#666", marginBottom: "14px" }}>
                    Messages from the business WhatsApp number: who received, saw and replied.
                </div>

                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "14px" }}>
                    {TABS.map((t) => (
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

                {tab === "messages" && <MessagesTab campaignFilter={campaignFilter} clearCampaignFilter={() => setCampaignFilter(null)} />}
                {tab === "send" && <SendTab canSend={canSend} onDone={() => {}} />}
                {tab === "campaigns" && <CampaignsTab onOpen={(row) => { setCampaignFilter(row); setTab("messages"); }} />}
                {tab === "inbox" && <InboxTab canSend={canSend} onUnreadChange={setUnread} />}
                {tab === "templates" && <TemplatesTab canSend={canSend} isAdmin={isAdmin} />}
            </div>
        </>
    );
}
