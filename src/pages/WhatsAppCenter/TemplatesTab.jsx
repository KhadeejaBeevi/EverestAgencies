import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-toastify";
import { uploadTemplateSample, whatsappCenter } from "../../api/waCenterApi";

/*
 * WhatsApp Center → Templates
 * Lists every message template of the WhatsApp Business Account with its
 * Meta review status, and creates new ones (Meta reviews them, usually in
 * minutes; approved ones appear in Send Campaign).
 */

const GREEN = "#075e54";
const card = { background: "#fff", border: "1px solid #e3e3e3", borderRadius: "10px", padding: "16px" };
const input = { width: "100%", boxSizing: "border-box", padding: "8px 10px", border: "1px solid #ccc", borderRadius: "6px", fontSize: "14px", background: "#fff" };
const label = { display: "block", fontWeight: 700, fontSize: "13px", margin: "14px 0 5px" };
const hint = { fontSize: "11px", color: "#666", marginTop: "4px" };
const btn = (primary = true, disabled = false) => ({
    padding: "8px 14px", borderRadius: "6px", fontWeight: 700, cursor: disabled ? "not-allowed" : "pointer",
    border: primary ? "none" : `1px solid ${GREEN}`, background: disabled ? "#aaa" : primary ? GREEN : "#fff",
    color: primary ? "#fff" : GREEN, fontSize: "13px",
});
const th = { padding: "8px", background: GREEN, color: "#fff", textAlign: "left", fontSize: "12px", position: "sticky", top: 0, whiteSpace: "nowrap" };
const td = { padding: "7px 8px", borderBottom: "1px solid #eee", fontSize: "12px", verticalAlign: "top" };

const LANGUAGES = [
    ["en", "English"],
    ["en_US", "English (US)"],
    ["en_GB", "English (UK)"],
    ["ml", "Malayalam"],
    ["hi", "Hindi"],
    ["ta", "Tamil"],
    ["kn", "Kannada"],
    ["ar", "Arabic"],
];

const STATUS_STYLE = {
    APPROVED: { color: "#198754", bg: "#e8f5ee", text: "✅ Approved" },
    PENDING: { color: "#8a5a00", bg: "#fff8e1", text: "⏳ In review" },
    IN_APPEAL: { color: "#8a5a00", bg: "#fff8e1", text: "⏳ In appeal" },
    REJECTED: { color: "#dc3545", bg: "#fdecee", text: "❌ Rejected" },
    PAUSED: { color: "#666", bg: "#eee", text: "⏸ Paused" },
    DISABLED: { color: "#666", bg: "#eee", text: "⛔ Disabled" },
};

const EMPTY_FORM = {
    name: "",
    category: "MARKETING",
    language: "en",
    headerFormat: "NONE",
    headerText: "",
    headerExample: "",
    headerHandle: "",
    headerFileName: "",
    body: "",
    examples: [],
    footer: "",
    buttons: [],
};

// Quotation templates for Quotation Wise → WhatsApp API (automatic).
// Its sender fills {{1}} customer name, {{2}} quotation no, {{3}} amount
// (with GST), {{4}} quotation date, and attaches the quotation PDF as the
// Document header. Keep this variable order so no mapping is needed there.
const QUOTATION_PRESETS = [
    {
        key: "quotation",
        label: "+ Quotation template",
        form: {
            name: "quotation_ready",
            body: "Hello {{1}},\n\nThank you for your enquiry with Everest Agencies. Please find attached our quotation {{2}} for ₹{{3}} (including GST), dated {{4}}.\n\nPlease review it and reply to this message if you would like to confirm the order or need any changes.",
        },
    },
    {
        key: "followup",
        label: "+ Quotation follow-up",
        form: {
            name: "quotation_followup",
            body: "Hello {{1}},\n\nThis is a follow-up from Everest Agencies on our quotation {{2}} for ₹{{3}}, dated {{4}}. The quotation is attached again for your reference.\n\nPlease let us know if you have any questions or would like to go ahead with the order.",
        },
    },
].map((preset) => ({
    ...preset,
    form: {
        ...EMPTY_FORM,
        category: "UTILITY",
        language: "en",
        headerFormat: "DOCUMENT",
        examples: ["Rajesh Kumar", "EA/QT/2026/0142", "48,560.00", "26-11-2026"],
        footer: "Everest Agencies, Ernakulam",
        buttons: [
            { type: "QUICK_REPLY", text: "Confirm order" },
            { type: "QUICK_REPLY", text: "Need changes" },
        ],
        ...preset.form,
        isQuotation: true,
    },
}));

// {{1}}, {{2}} ... used in the text, in order.
const variablesIn = (text) =>
    [...new Set([...String(text || "").matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);

const fillSamples = (text, samples) =>
    String(text || "").replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n) => samples[Number(n) - 1] || all);

const toTemplateName = (value) =>
    value.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/_+/g, "_").replace(/^_/, "").slice(0, 512);

// Problems Meta would reject the template for, checked before sending.
const checkForm = (form) => {
    const problems = [];
    const vars = variablesIn(form.body);
    if (!/^[a-z0-9_]+$/.test(form.name)) problems.push("Template name: small letters, numbers and _ only.");
    if (!form.body.trim()) problems.push("Write the message body.");
    if (form.body.length > 1024) problems.push("Body is longer than 1024 characters.");
    if (vars.length && vars.join(",") !== vars.map((_, i) => i + 1).join(",")) problems.push("Variables must be {{1}}, {{2}}, {{3}} ... without gaps.");
    if (/^\s*\{\{|\}\}\s*$/.test(form.body)) problems.push("The body can't start or end with a variable. Add text before/after it.");
    if (/\}\}\s*\{\{/.test(form.body)) problems.push("Put some text between two variables.");
    vars.forEach((n) => { if (!String(form.examples[n - 1] || "").trim()) problems.push(`Sample value for {{${n}}} is missing.`); });
    if (form.headerFormat === "TEXT") {
        if (!form.headerText.trim()) problems.push("Write the header text.");
        if (form.headerText.length > 60) problems.push("Header is longer than 60 characters.");
        if (/\{\{\s*1\s*\}\}/.test(form.headerText) && !form.headerExample.trim()) problems.push("Sample value for the header {{1}} is missing.");
    }
    if (["IMAGE", "DOCUMENT", "VIDEO"].includes(form.headerFormat) && !form.headerHandle) problems.push(`Upload a sample ${form.headerFormat.toLowerCase()} for the header.`);
    if (form.footer.length > 60) problems.push("Footer is longer than 60 characters.");
    form.buttons.forEach((b, i) => {
        if (!b.text.trim()) problems.push(`Button ${i + 1}: text is missing.`);
        if (b.type === "URL" && !/^https?:\/\/\S+$/.test(b.url || "")) problems.push(`Button ${i + 1}: enter a full link (https://...).`);
        if (b.type === "PHONE_NUMBER" && String(b.phone_number || "").replace(/\D/g, "").length < 10) problems.push(`Button ${i + 1}: enter a phone number.`);
    });
    return problems;
};

const Preview = ({ form }) => {
    const header = form.headerFormat === "TEXT"
        ? fillSamples(form.headerText, [form.headerExample])
        : null;
    return (
        <div style={{ background: "#e5ddd5", padding: "16px", borderRadius: "8px" }}>
            <div style={{ background: "#fff", borderRadius: "8px", padding: "10px 12px", maxWidth: "330px", boxShadow: "0 1px 1px rgba(0,0,0,0.1)" }}>
                {["IMAGE", "DOCUMENT", "VIDEO"].includes(form.headerFormat) && (
                    <div style={{ background: "#eee", borderRadius: "6px", padding: "22px", textAlign: "center", marginBottom: "8px", color: "#666", fontSize: "12px" }}>
                        {form.headerFormat === "IMAGE" ? "🖼️" : form.headerFormat === "VIDEO" ? "🎬" : "📄"} {form.headerFileName || form.headerFormat.toLowerCase()}
                    </div>
                )}
                {header && <div style={{ fontWeight: 800, marginBottom: "6px" }}>{header}</div>}
                <div style={{ whiteSpace: "pre-wrap", fontSize: "13px", minHeight: "20px" }}>
                    {fillSamples(form.body, form.examples) || <span style={{ color: "#aaa" }}>Your message appears here</span>}
                </div>
                {form.footer && <div style={{ color: "#888", fontSize: "11px", marginTop: "6px" }}>{form.footer}</div>}
            </div>
            {form.buttons.map((b, i) => (
                <div key={i} style={{ background: "#fff", borderRadius: "8px", marginTop: "4px", padding: "8px", textAlign: "center", color: "#0d6efd", fontSize: "13px", maxWidth: "330px" }}>
                    {b.type === "URL" ? "🔗 " : b.type === "PHONE_NUMBER" ? "📞 " : "↩ "}{b.text || "Button"}
                </div>
            ))}
        </div>
    );
};

// =====================================================================
// NEW TEMPLATE FORM
// =====================================================================
const TemplateForm = ({ initial, onCancel, onCreated }) => {
    const [form, setForm] = useState(initial || EMPTY_FORM);
    const [uploading, setUploading] = useState(false);
    const [saving, setSaving] = useState(false);
    const bodyRef = useRef(null);

    const set = (key, value) => setForm((previous) => ({ ...previous, [key]: value }));
    const vars = variablesIn(form.body);
    const problems = useMemo(() => checkForm(form), [form]);

    // Inserts the next {{n}} where the cursor is.
    const addVariable = () => {
        const next = (vars[vars.length - 1] || 0) + 1;
        const tag = `{{${next}}}`;
        const el = bodyRef.current;
        const start = el ? el.selectionStart : form.body.length;
        const end = el ? el.selectionEnd : form.body.length;
        const body = form.body.slice(0, start) + tag + form.body.slice(end);
        set("body", body);
        setTimeout(() => {
            if (el) {
                el.focus();
                el.selectionStart = el.selectionEnd = start + tag.length;
            }
        }, 0);
    };

    const uploadSample = async (file) => {
        if (!file) return;
        setUploading(true);
        try {
            const result = await uploadTemplateSample(file, form.headerFormat);
            setForm((previous) => ({ ...previous, headerHandle: result.handle, headerFileName: file.name }));
            toast.success("Sample uploaded");
        } catch (error) {
            toast.error(error.message);
        } finally {
            setUploading(false);
        }
    };

    const addButton = (type) => {
        const preset = {
            QUICK_REPLY: { type, text: "" },
            STOP: { type: "QUICK_REPLY", text: "Stop promotions" },
            URL: { type, text: "Visit website", url: "https://" },
            PHONE_NUMBER: { type, text: "Call us", phone_number: "+91" },
        }[type];
        set("buttons", [...form.buttons, preset]);
    };
    const setButton = (i, key, value) =>
        set("buttons", form.buttons.map((b, j) => (j === i ? { ...b, [key]: value } : b)));
    const urlCount = form.buttons.filter((b) => b.type === "URL").length;
    const phoneCount = form.buttons.filter((b) => b.type === "PHONE_NUMBER").length;

    const submit = async () => {
        if (problems.length) return toast.error(problems[0]);
        setSaving(true);
        try {
            const result = await whatsappCenter("template_create", {
                name: form.name,
                category: form.category,
                language: form.language,
                body: form.body,
                body_examples: vars.map((n) => form.examples[n - 1] || ""),
                footer: form.footer,
                header: {
                    format: form.headerFormat,
                    text: form.headerText,
                    example: form.headerExample,
                    handle: form.headerHandle,
                },
                buttons: form.buttons,
            });
            const status = String(result.status || "PENDING").toUpperCase();
            toast.success(
                status === "APPROVED"
                    ? `Template "${form.name}" approved. You can use it now.`
                    : `Template "${form.name}" sent to Meta for review (usually a few minutes).`
            );
            if (result.category && result.category.toUpperCase() !== form.category) {
                toast.info(`Meta set the category to ${result.category}.`);
            }
            onCreated();
        } catch (error) {
            toast.error(error.message);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.3fr) minmax(0, 1fr)", gap: "14px" }} className="wa-send-grid">
            <div style={card}>
                <div style={{ fontWeight: 800, fontSize: "16px", color: GREEN }}>New template</div>
                {form.isQuotation && (
                    <div style={{ marginTop: "8px", padding: "9px 10px", background: "#e8f5ee", border: "1px solid #bfe4cc", borderRadius: "6px", fontSize: "12px", color: "#05693a", lineHeight: 1.5 }}>
                        For Quotation Wise → WhatsApp API. Upload any sample PDF below, then submit.
                        After Meta approves it, it shows under Utility there and sends each customer their own quotation PDF.
                        Keep {"{{1}}"} name, {"{{2}}"} quotation no, {"{{3}}"} amount, {"{{4}}"} date in this order.
                    </div>
                )}

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                    <div>
                        <label style={label}>Category</label>
                        <select value={form.category} onChange={(e) => set("category", e.target.value)} style={input}>
                            <option value="MARKETING">Marketing (offers, promotions)</option>
                            <option value="UTILITY">Utility (quotation, order, payment updates)</option>
                        </select>
                    </div>
                    <div>
                        <label style={label}>Language</label>
                        <select value={form.language} onChange={(e) => set("language", e.target.value)} style={input}>
                            {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                        </select>
                    </div>
                </div>

                <label style={label}>Template name</label>
                <input value={form.name} onChange={(e) => set("name", toTemplateName(e.target.value))} style={input} placeholder="e.g. diwali_offer_2026" />
                <div style={hint}>Small letters, numbers and _ only. Can't be changed later.</div>

                <label style={label}>Header (optional)</label>
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                    {[["NONE", "None"], ["TEXT", "Text"], ["IMAGE", "Image"], ["DOCUMENT", "Document"], ["VIDEO", "Video"]].map(([key, name]) => (
                        <button key={key} type="button" onClick={() => setForm((p) => ({ ...p, headerFormat: key, headerHandle: "", headerFileName: "" }))} style={btn(form.headerFormat === key)}>
                            {name}
                        </button>
                    ))}
                </div>
                {form.headerFormat === "TEXT" && (
                    <>
                        <input value={form.headerText} onChange={(e) => set("headerText", e.target.value)} maxLength={60} style={{ ...input, marginTop: "8px" }} placeholder="e.g. Diwali Offer 🎉  (you may use one variable {{1}})" />
                        {/\{\{\s*1\s*\}\}/.test(form.headerText) && (
                            <input value={form.headerExample} onChange={(e) => set("headerExample", e.target.value)} style={{ ...input, marginTop: "6px" }} placeholder="Sample value for header {{1}}" />
                        )}
                    </>
                )}
                {["IMAGE", "DOCUMENT", "VIDEO"].includes(form.headerFormat) && (
                    <div style={{ marginTop: "8px", fontSize: "13px" }}>
                        Sample {form.headerFormat.toLowerCase()} for Meta's review:{" "}
                        <input
                            type="file"
                            accept={{ IMAGE: "image/jpeg,image/png", DOCUMENT: "application/pdf", VIDEO: "video/mp4" }[form.headerFormat]}
                            onChange={(e) => uploadSample(e.target.files?.[0])}
                            disabled={uploading}
                        />
                        <div style={hint}>
                            {uploading ? "Uploading..." : form.headerHandle ? `✅ ${form.headerFileName} uploaded` : "JPG/PNG up to 5 MB · PDF up to 100 MB · MP4 up to 16 MB"}.
                            {form.isQuotation
                                ? " Quotation Wise attaches each customer's own quotation PDF when sending."
                                : ` When sending, you give the real ${form.headerFormat.toLowerCase()} link for each campaign.`}
                        </div>
                    </div>
                )}

                <label style={label}>Message body</label>
                <textarea
                    ref={bodyRef}
                    value={form.body}
                    onChange={(e) => set("body", e.target.value)}
                    rows={7}
                    maxLength={1024}
                    style={{ ...input, fontFamily: "inherit", lineHeight: 1.45 }}
                    placeholder={"Dear {{1}},\nFestival offer at Everest Agencies: {{2}} on {{3}}.\nReply to this message to order."}
                />
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "4px" }}>
                    <button type="button" onClick={addVariable} style={btn(false)}>+ Add variable</button>
                    <span style={{ fontSize: "11px", color: "#666" }}>{form.body.length}/1024 · *bold* _italic_</span>
                </div>
                {vars.length > 0 && (
                    <div style={{ marginTop: "10px", padding: "10px", background: "#f6f7f6", borderRadius: "6px" }}>
                        <div style={{ fontSize: "12px", fontWeight: 700, marginBottom: "6px" }}>Sample values (only for Meta's review)</div>
                        {vars.map((n) => (
                            <div key={n} style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "6px" }}>
                                <code style={{ width: "48px" }}>{`{{${n}}}`}</code>
                                <input
                                    value={form.examples[n - 1] || ""}
                                    onChange={(e) => {
                                        const examples = [...form.examples];
                                        examples[n - 1] = e.target.value;
                                        set("examples", examples);
                                    }}
                                    style={input}
                                    placeholder={n === 1 ? "e.g. Rahul" : "e.g. 20% off"}
                                />
                            </div>
                        ))}
                    </div>
                )}

                <label style={label}>Footer (optional)</label>
                <input value={form.footer} onChange={(e) => set("footer", e.target.value)} maxLength={60} style={input} placeholder="e.g. Everest Agencies" />

                <label style={label}>Buttons (optional)</label>
                {form.buttons.map((b, i) => (
                    <div key={i} style={{ display: "flex", gap: "6px", marginBottom: "6px", alignItems: "center" }}>
                        <span style={{ fontSize: "11px", width: "70px", flexShrink: 0, color: "#666" }}>
                            {b.type === "URL" ? "Website" : b.type === "PHONE_NUMBER" ? "Call" : "Quick reply"}
                        </span>
                        <input value={b.text} onChange={(e) => setButton(i, "text", e.target.value)} maxLength={25} style={input} placeholder="Button text" />
                        {b.type === "URL" && <input value={b.url} onChange={(e) => setButton(i, "url", e.target.value)} style={input} placeholder="https://..." />}
                        {b.type === "PHONE_NUMBER" && <input value={b.phone_number} onChange={(e) => setButton(i, "phone_number", e.target.value)} style={input} placeholder="+919876543210" />}
                        <button type="button" onClick={() => set("buttons", form.buttons.filter((_, j) => j !== i))} style={{ border: "none", background: "none", color: "#dc3545", cursor: "pointer", fontSize: "18px" }}>×</button>
                    </div>
                ))}
                {form.buttons.length < 10 && (
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        <button type="button" onClick={() => addButton("QUICK_REPLY")} style={btn(false)}>+ Quick reply</button>
                        {form.category === "MARKETING" && !form.buttons.some((b) => b.text === "Stop promotions") && (
                            <button type="button" onClick={() => addButton("STOP")} style={btn(false)}>+ Stop promotions</button>
                        )}
                        {urlCount < 2 && <button type="button" onClick={() => addButton("URL")} style={btn(false)}>+ Website</button>}
                        {phoneCount < 1 && <button type="button" onClick={() => addButton("PHONE_NUMBER")} style={btn(false)}>+ Call</button>}
                    </div>
                )}
                {form.category === "MARKETING" && (
                    <div style={hint}>Tip: add "Stop promotions" — customers who tap it are skipped in later campaigns.</div>
                )}

                {problems.length > 0 && form.body && (
                    <ul style={{ marginTop: "12px", color: "#8a5a00", fontSize: "12px", paddingLeft: "18px" }}>
                        {problems.slice(0, 5).map((p) => <li key={p}>{p}</li>)}
                    </ul>
                )}

                <div style={{ display: "flex", gap: "8px", marginTop: "16px" }}>
                    <button type="button" onClick={onCancel} style={btn(false)}>Cancel</button>
                    <button type="button" onClick={submit} disabled={saving || uploading} style={btn(true, saving || uploading)}>
                        {saving ? "Submitting..." : "Submit to Meta for approval"}
                    </button>
                </div>
            </div>

            <div style={card}>
                <div style={{ fontWeight: 800, marginBottom: "10px" }}>Preview</div>
                <Preview form={form} />
                <div style={{ ...hint, marginTop: "12px", lineHeight: 1.5 }}>
                    Meta checks every template (usually a few minutes, up to 24 hours). Rejected templates show the reason in the list.
                    Don't put promotional text in a Utility template, or Meta changes it to Marketing.
                </div>
            </div>
        </div>
    );
};

// =====================================================================
// TEMPLATES TAB
// =====================================================================
export default function TemplatesTab({ canSend, isAdmin }) {
    const [templates, setTemplates] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [creating, setCreating] = useState(null);
    const [filter, setFilter] = useState("");

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const result = await whatsappCenter("templates", { all: 1 });
            setTemplates(result.data || []);
            setError("");
        } catch (e) {
            setError(e.message);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    // Templates in review: check again every 30 seconds.
    useEffect(() => {
        if (creating || !templates.some((t) => t.status === "PENDING")) return undefined;
        const timer = setInterval(load, 30000);
        return () => clearInterval(timer);
    }, [templates, creating, load]);

    const remove = async (template) => {
        if (!window.confirm(`Delete template "${template.name}"? This removes it from WhatsApp (all languages). The same name can't be reused for 30 days.`)) return;
        try {
            await whatsappCenter("template_delete", { name: template.name });
            toast.success("Template deleted");
            load();
        } catch (e) {
            toast.error(e.message);
        }
    };

    // "Copy" fills the form with an existing template, to make a new version.
    const copyOf = (t) => {
        const header = t.header || {};
        const examples = variablesIn(t.body).map(() => "");
        setCreating({
            ...EMPTY_FORM,
            name: `${t.name}_v2`.slice(0, 512),
            category: (t.category || "marketing").toUpperCase() === "UTILITY" ? "UTILITY" : "MARKETING",
            language: t.language,
            headerFormat: header.format || "NONE",
            headerText: header.format === "TEXT" ? header.text : "",
            body: t.body,
            examples,
            footer: t.footer || "",
            buttons: [],
        });
    };

    if (creating) {
        return <TemplateForm initial={creating} onCancel={() => setCreating(null)} onCreated={() => { setCreating(null); load(); }} />;
    }

    const visible = templates.filter((t) => !filter || t.status === filter);
    const count = (status) => templates.filter((t) => t.status === status).length;

    return (
        <>
            <div style={{ ...card, display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", marginBottom: "12px" }}>
                {canSend && <button type="button" onClick={() => setCreating(EMPTY_FORM)} style={btn(true)}>+ New template</button>}
                {canSend && QUOTATION_PRESETS.map((preset) => (
                    <button key={preset.key} type="button" onClick={() => setCreating(preset.form)} style={btn(false)}>{preset.label}</button>
                ))}
                <select value={filter} onChange={(e) => setFilter(e.target.value)} style={{ ...input, width: "auto" }}>
                    <option value="">All ({templates.length})</option>
                    <option value="APPROVED">Approved ({count("APPROVED")})</option>
                    <option value="PENDING">In review ({count("PENDING")})</option>
                    <option value="REJECTED">Rejected ({count("REJECTED")})</option>
                </select>
                <button type="button" onClick={load} style={btn(false)}>{loading ? "Loading..." : "Refresh"}</button>
                <span style={{ fontSize: "12px", color: "#666" }}>Approved templates appear in Send Campaign.</span>
            </div>

            {error && <div style={{ ...card, color: "#dc3545", marginBottom: "12px" }}>{error}</div>}

            <div style={{ ...card, padding: 0, maxHeight: "65vh", overflow: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                        <tr>
                            <th style={th}>Name</th><th style={th}>Category</th><th style={th}>Language</th>
                            <th style={th}>Status</th><th style={th}>Message</th><th style={th}></th>
                        </tr>
                    </thead>
                    <tbody>
                        {visible.map((t) => {
                            const style = STATUS_STYLE[t.status] || { color: "#666", bg: "#eee", text: t.status };
                            return (
                                <tr key={`${t.name}|${t.language}`}>
                                    <td style={{ ...td, fontWeight: 700, color: GREEN }}>{t.name}</td>
                                    <td style={{ ...td, textTransform: "capitalize" }}>{t.category}</td>
                                    <td style={td}>{t.language}</td>
                                    <td style={td}>
                                        <span style={{ background: style.bg, color: style.color, padding: "2px 8px", borderRadius: "10px", fontWeight: 700, whiteSpace: "nowrap" }}>{style.text}</span>
                                        {t.status === "REJECTED" && t.rejected_reason && t.rejected_reason !== "NONE" && (
                                            <div style={{ color: "#dc3545", marginTop: "4px" }}>Reason: {t.rejected_reason.replace(/_/g, " ").toLowerCase()}</div>
                                        )}
                                    </td>
                                    <td style={{ ...td, maxWidth: "420px" }}>
                                        {t.header?.format === "TEXT" && <div style={{ fontWeight: 700 }}>{t.header.text}</div>}
                                        {t.header && t.header.format !== "TEXT" && <div style={{ color: "#666" }}>[{t.header.format.toLowerCase()} header]</div>}
                                        <div style={{ whiteSpace: "pre-wrap" }}>{t.body}</div>
                                        {t.footer && <div style={{ color: "#888" }}>{t.footer}</div>}
                                        {t.buttons?.length > 0 && <div style={{ color: "#0d6efd" }}>{t.buttons.join(" · ")}</div>}
                                    </td>
                                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                                        {canSend && <button type="button" onClick={() => copyOf(t)} style={{ ...btn(false), padding: "4px 8px", fontSize: "11px" }}>Copy</button>}{" "}
                                        {isAdmin && <button type="button" onClick={() => remove(t)} style={{ ...btn(false), padding: "4px 8px", fontSize: "11px", color: "#dc3545", borderColor: "#dc3545" }}>Delete</button>}
                                    </td>
                                </tr>
                            );
                        })}
                        {!visible.length && (
                            <tr><td colSpan={6} style={{ ...td, textAlign: "center", padding: "30px", color: "#888" }}>{loading ? "Loading..." : "No templates yet. Click + New template."}</td></tr>
                        )}
                    </tbody>
                </table>
            </div>
        </>
    );
}
