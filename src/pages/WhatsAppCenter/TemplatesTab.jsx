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

// Solar templates for Solar New Leads → "Send from business number".
// Its sender fills {{1}} contact person, {{2}} company name, {{3}} your
// name (the staff member sending), and attaches the chosen catalog PDF as
// the Document header. Keep this order so nothing needs choosing there.
const SOLAR_PRESETS = [
    {
        key: "solar_intro",
        label: "+ Solar introduction",
        form: {
            name: "solar_introduction",
            body: "Dear {{1}},\n\nGreetings from *Everest Agencies*, Cochin!\n\nWe are a trusted, authorised electrical dealer at Chidambaram Chambers, Doraiswamy Iyer Road, Cochin, supplying complete *solar systems* along with industrial and domestic electrical goods.\n\nFor {{2}}, we can offer:\n☀️ Complete solar systems from one supplier\n✅ Genuine products from leading brands\n💰 Competitive dealer pricing\n🤝 Prompt support from our Cochin team\n\nOur solar catalog is attached. Reply to this message or call us on 9249181466 for details and a quotation.\n\nRegards,\n{{3}}\nEverest Agencies",
            buttons: [
                { type: "QUICK_REPLY", text: "Send quotation" },
                { type: "QUICK_REPLY", text: "Call me" },
            ],
        },
    },
    {
        key: "solar_catalog",
        label: "+ Solar catalog",
        form: {
            name: "solar_catalog_share",
            body: "Dear {{1}},\n\nAs discussed, please find our solar catalog attached for {{2}}.\n\nReply to this message if you need a quotation or any details.\n\nRegards,\n{{3}}\nEverest Agencies",
            buttons: [{ type: "QUICK_REPLY", text: "Send quotation" }],
        },
    },
    {
        key: "solar_followup",
        label: "+ Solar follow-up",
        form: {
            name: "solar_followup",
            body: "Dear {{1}},\n\nThis is a follow-up from Everest Agencies on our solar products for {{2}}. The catalog is attached again for your reference.\n\nPlease let us know a convenient time to discuss, or reply here with your requirement.\n\nRegards,\n{{3}}\nEverest Agencies",
            buttons: [
                { type: "QUICK_REPLY", text: "Interested" },
                { type: "QUICK_REPLY", text: "Call me later" },
            ],
        },
    },
].map((preset) => ({
    ...preset,
    form: {
        ...EMPTY_FORM,
        category: "MARKETING",
        language: "en",
        headerFormat: "DOCUMENT",
        examples: ["Rajesh Kumar", "ABC Industries", "Anil"],
        footer: "Reply STOP to stop these messages",
        ...preset.form,
        isSolar: true,
    },
}));

// Signed by whoever sends it (see SENDER_SIGNED_TEMPLATES).
const SENDER_PRESETS = [
    {
        key: "solar_stock_ml",
        label: "+ Solar stock (Malayalam)",
        form: {
            ...EMPTY_FORM,
            name: "solar_stock_malayalam",
            category: "MARKETING",
            language: "ml",
            headerFormat: "NONE",
            body: "നമസ്കാരം സർ/മാഡം,\n\nഎറണാകുളം എം.ജി. റോഡിലുള്ള *Everest Agencies*-ൽ നിന്നും ഞാൻ {{1}} (Sales Coordinator) ആണ്.\n\n*1991 മുതൽ കേരളത്തിലെ* പ്രമുഖ ഇലക്ട്രിക്കൽ & സോളാർ ഹോൾസെയിൽ വിതരണക്കാരാണ് ഞങ്ങൾ.\nഞങ്ങളുടെ കയ്യിൽ താഴെ പറയുന്ന സോളാർ മെറ്റീരിയൽസ് റെഡി സ്റ്റോക്ക് ഉണ്ട്:\n\n✅ സോളാർ പാനലുകൾ & ഇൻവെർട്ടറുകൾ\n✅ അലുമിനിയം മൗണ്ടിംഗ് സ്ട്രക്ചറുകൾ & ചാനൽ കപ്ലറുകൾ\n✅ മിഡ് & എൻഡ് ക്ലാമ്പുകൾ, L-ഫീറ്റ് & ആക്സസറീസ്\n✅ സോളാർ DC/AC കേബിളുകൾ, ACDB, DCDB & എർത്തിംഗ് മെറ്റീരിയൽസ്\n\nസോളാർ മെറ്റീരിയലുകളുടെ വില ഓരോ ദിവസവും മാറിക്കൊണ്ടിരിക്കുന്നതിനാൽ, അന്നന്നത്തെ ഏറ്റവും മികച്ച മാർക്കറ്റ് റേറ്റിലാണ് (Today's Best Dealer Price) ഞങ്ങൾ കൊട്ടേഷൻ നൽകുന്നത്.\n\nനന്ദി,\n{{2}}\nSales Coordinator | Everest Agencies\n📞 {{3}} | +91 70124 98332\n📍 ചിദംബരം ചേമ്പേഴ്സ്, ദൊരൈസ്വാമി അയ്യർ റോഡ്, എറണാകുളം\n🌐 www.everestagencies.com",
            examples: ["Bainu", "Bainu", "+91 90486 00050"],
            footer: "Reply STOP to stop these messages",
            buttons: [
                { type: "QUICK_REPLY", text: "Send quotation" },
                { type: "QUICK_REPLY", text: "Call me" },
            ],
            isSenderSigned: true,
        },
    },
    {
        key: "solar_stock_en",
        label: "+ Solar stock (English)",
        form: {
            ...EMPTY_FORM,
            name: "solar_stock_english",
            category: "MARKETING",
            language: "en",
            headerFormat: "NONE",
            body: "Hello Sir/Madam,\n\nI am {{1}} (Sales Coordinator) from *Everest Agencies*, M.G. Road, Ernakulam.\n\n*Since 1991*, we have been one of Kerala's leading wholesale distributors of electrical & solar products.\nWe have the following solar materials in ready stock:\n\n✅ Solar panels & inverters\n✅ Aluminium mounting structures & channel couplers\n✅ Mid & end clamps, L-feet & accessories\n✅ Solar DC/AC cables, ACDB, DCDB & earthing materials\n\nAs solar material prices change every day, we quote at the best market rate of the day (Today's Best Dealer Price).\n\nThank you,\n{{2}}\nSales Coordinator | Everest Agencies\n📞 {{3}} | +91 70124 98332\n📍 Chidambaram Chambers, Doraiswamy Iyer Road, Ernakulam\n🌐 www.everestagencies.com",
            examples: ["Bainu", "Bainu", "+91 90486 00050"],
            footer: "Reply STOP to stop these messages",
            buttons: [
                { type: "QUICK_REPLY", text: "Send quotation" },
                { type: "QUICK_REPLY", text: "Call me" },
            ],
            isSenderSigned: true,
        },
    },
    {
        key: "zinc_spray",
        label: "+ Zinc spray (image)",
        form: {
            ...EMPTY_FORM,
            name: "zinc_spray_intro",
            category: "MARKETING",
            language: "en",
            headerFormat: "IMAGE",
            body: "Hello {{1}},\n\nGreetings from *Everest Agencies*, M.G. Road, Ernakulam!\n\nIntroducing *I SUN GROUP Zinc Spray (400 ml)*, now *in stock*. Superior protection for metal surfaces, specially formulated for galvanizing.\n\n✅ Corrosion protection\n✅ Excellent adhesion\n✅ Durable coating\n✅ Long lasting performance\n\n💰 *Price (+ tax)*\n• 5 pack: ₹155 each\n• 3 pack: ₹160 each\n• Per piece: ₹175\n\nReply to this message or call us to place your order.\n\nThank you,\n{{2}}\nEverest Agencies\n📞 {{3}} | +91 85928 00101\n📍 M.G. Road, Ernakulam",
            examples: ["Rajesh", "Bainu", "+91 90486 00050"],
            footer: "Reply STOP to stop these messages",
            buttons: [
                { type: "QUICK_REPLY", text: "Place order" },
                { type: "QUICK_REPLY", text: "Call me" },
            ],
            isSenderSigned: true,
            isProductImage: true,
        },
    },
];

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
                {form.isProductImage && (
                    <div style={{ marginTop: "8px", padding: "9px 10px", background: "#fff8e1", border: "1px solid #ffe08a", borderRadius: "6px", fontSize: "12px", color: "#7a5b00", lineHeight: 1.5 }}>
                        Upload the Zinc Spray poster below as the sample image, then submit. {"{{1}}"} is the customer&apos;s name; {"{{2}}"} and {"{{3}}"} are the sender&apos;s name and mobile from their profile (keep the name &quot;zinc_spray_intro&quot;).
                        When sending, the poster is taken from this web app (public/whatsapp/zinc-spray.jpg) automatically.
                        Prices are part of the approved text: if they change, create a new template.
                    </div>
                )}
                {form.isSenderSigned && !form.isProductImage && (
                    <div style={{ marginTop: "8px", padding: "9px 10px", background: "#e8f5ee", border: "1px solid #bfe4cc", borderRadius: "6px", fontSize: "12px", color: "#05693a", lineHeight: 1.5 }}>
                        Signed by whoever sends it: {"{{1}}"} and {"{{2}}"} are the sender&apos;s name, {"{{3}}"} the sender&apos;s mobile.
                        The web app fills them from the logged-in user&apos;s profile (first name, last name, phone), so each user signs with their own name and number.
                        Keep the name &quot;{form.name}&quot; so the web app knows to fill them. Create it with the WhatsApp number that will send it chosen at the top.
                    </div>
                )}
                {form.isSolar && (
                    <div style={{ marginTop: "8px", padding: "9px 10px", background: "#e8f5ee", border: "1px solid #bfe4cc", borderRadius: "6px", fontSize: "12px", color: "#05693a", lineHeight: 1.5 }}>
                        For Solar New Leads → Send from business number. Upload the solar catalog (or any sample PDF) below, then submit.
                        After Meta approves it, it shows in the Solar WhatsApp popup and sends the catalog chosen there.
                        Keep {"{{1}}"} contact person, {"{{2}}"} company name, {"{{3}}"} your name in this order.
                        Create it with the WhatsApp number that will send it chosen at the top: each WhatsApp account has its own templates.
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
                                : form.isSolar
                                ? " Solar New Leads attaches the catalog chosen in its WhatsApp popup."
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
                {canSend && [...QUOTATION_PRESETS, ...SOLAR_PRESETS, ...SENDER_PRESETS].map((preset) => (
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
