import React, { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-toastify";
import { FaWhatsapp } from "react-icons/fa";
import { sendTemplateMessage, whatsappCenter } from "../../api/waCenterApi";
import NumberSwitcher, { numberName, useWaNumbers } from "./NumberSwitcher.jsx";
import { SENDER_SIGNED_TEMPLATES, templateImageUrl, useSenderProfile } from "./senderProfile.js";

/*
 * Sends one approved WhatsApp template through the WhatsApp Business API,
 * from the user's business number (Admin assigns it in WhatsApp Center →
 * Numbers; Admin can choose any number here), to one customer or to many
 * (one after another, with a result per customer).
 * Nothing opens on the phone: each message goes out at once and is listed in
 * WhatsApp Center (Messages, Inbox) under that number.
 *
 * Props:
 *   recipients    [{ key, mobile, customerName, reference, title, fields }]
 *                 fields: { key: { label, value } } offered for {{1}}, {{2}}...
 *   (one customer: mobile, customerName, reference, fields instead of recipients)
 *   defaultOrder  field keys used for {{1}}, {{2}}... when nothing was chosen before
 *   documentUrl / documentName   PDF for templates with a document header
 *   purpose       saved with each message (e.g. "solar")
 *   storageKey    remembers the chosen field per template in this browser
 *   onSent(recipient, { templateName, text, number, pdfAttached })   after each send
 *   onFinished()  after a bulk send
 *
 * Every customer also gets "Your name" and "Your mobile" (the logged-in
 * user's profile), for templates signed by whoever sends them.
 */

const CUSTOM = "__custom";

const readMapping = (key) => {
    try {
        return JSON.parse(localStorage.getItem(key) || "{}") || {};
    } catch {
        return {};
    }
};
const writeMapping = (key, value) => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Not remembered.
    }
};

const fillBody = (body, params, values) => {
    let text = String(body || "");
    params.forEach((param, index) => {
        text = text.split(new RegExp(`\\{\\{\\s*${param}\\s*\\}\\}`)).join(values[index] || `{{${param}}}`);
    });
    return text;
};

const validMobile = (mobile) => String(mobile || "").replace(/\D/g, "").length >= 10;

export default function ApiTemplateSender({
    recipients: recipientsProp,
    mobile,
    customerName = "",
    reference = "",
    fields: singleFields = {},
    defaultOrder = [],
    documentUrl = "",
    documentName = "",
    purpose = "template",
    storageKey = "everest_wa_api_template_fields",
    onSent,
    onFinished,
}) {
    const sender = useSenderProfile();
    const recipients = useMemo(() => {
        const list = recipientsProp || [{ key: "single", mobile, customerName, reference, fields: singleFields }];
        return list.map((recipient) => ({
            ...recipient,
            fields: {
                sender_name: { label: "Your name", value: sender.name },
                ...(recipient.fields || {}),
                sender_mobile: { label: "Your mobile", value: sender.mobile },
            },
        }));
    }, [recipientsProp, mobile, customerName, reference, singleFields, sender.name, sender.mobile]);
    const bulk = !!recipientsProp;
    const fields = recipients[0]?.fields || {};

    const numbersState = useWaNumbers({ allowAll: false });
    const { ready, active, activeNumber, numbers, info } = numbersState;

    const [templates, setTemplates] = useState([]);
    const [templatesError, setTemplatesError] = useState("");
    const [loading, setLoading] = useState(false);
    const [selected, setSelected] = useState("");
    const [choices, setChoices] = useState([]);
    const [custom, setCustom] = useState([]);
    const [headerValue, setHeaderValue] = useState("");
    const [sending, setSending] = useState(false);
    const [results, setResults] = useState({});
    const stopRef = useRef(false);

    // Templates of the number being used (each WhatsApp account has its own).
    useEffect(() => {
        if (!ready || !numbers.length) return;
        let cancelled = false;
        setLoading(true);
        setTemplatesError("");
        whatsappCenter("templates")
            .then((result) => {
                if (cancelled) return;
                const list = result.data || [];
                setTemplates(list);
                setSelected((prev) => (list.some((t) => t.name === prev) ? prev : list[0]?.name || ""));
            })
            .catch((error) => !cancelled && setTemplatesError(error.message))
            .finally(() => !cancelled && setLoading(false));
        return () => { cancelled = true; };
    }, [ready, active, numbers.length]);

    const template = templates.find((t) => t.name === selected) || null;
    const params = useMemo(() => template?.params || [], [template]);
    const headerFormat = template?.header?.format || "";
    const fieldKeys = Object.keys(fields);

    // Field for each {{n}}: remembered choice, else the page's default order.
    useEffect(() => {
        if (!template) return;
        const saved = readMapping(storageKey)[template.name] || [];
        const order = SENDER_SIGNED_TEMPLATES[template.name] || defaultOrder;
        setChoices(params.map((param, index) => {
            const choice = saved[index];
            if (choice && (choice === CUSTOM || fields[choice])) return choice;
            if (order[index] && fields[order[index]]) return order[index];
            return defaultOrder[index] && fields[defaultOrder[index]] ? defaultOrder[index] : CUSTOM;
        }));
        setCustom(params.map(() => ""));
        setHeaderValue(headerFormat === "DOCUMENT" ? documentUrl : templateImageUrl(template.name));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [template?.name]);

    // Catalog changed on the page: use it for the document header.
    useEffect(() => {
        if (headerFormat === "DOCUMENT") setHeaderValue(documentUrl);
    }, [documentUrl, headerFormat]);

    const valuesFor = (recipient) => params.map((param, index) => {
        const choice = choices[index];
        return choice && choice !== CUSTOM
            ? String(recipient.fields?.[choice]?.value ?? "").trim()
            : String(custom[index] || "").trim();
    });

    // Why a customer cannot be sent: no mobile, or an empty value.
    const problemFor = (recipient) => {
        if (!validMobile(recipient.mobile)) return "No valid mobile number";
        const values = valuesFor(recipient);
        const emptyIndex = values.findIndex((v) => !v);
        if (emptyIndex >= 0) {
            const choice = choices[emptyIndex];
            if (choice === "sender_mobile") return "Your mobile is not in your profile: add it in Edit Profile";
            if (choice === "sender_name") return "Your name is not in your profile: add it in Edit Profile";
            return choice && choice !== CUSTOM
                ? `${fields[choice]?.label || choice} is empty`
                : `Type a value for {{${params[emptyIndex]}}}`;
        }
        return "";
    };

    const changeChoice = (index, value) => {
        const next = [...choices];
        next[index] = value;
        setChoices(next);
        const all = readMapping(storageKey);
        all[template.name] = next;
        writeMapping(storageKey, all);
    };

    const needsHeaderLink = ["DOCUMENT", "IMAGE", "VIDEO"].includes(headerFormat);
    const headerNeedsText = headerFormat === "TEXT" && template?.header_has_param;
    const headerMissing = (needsHeaderLink && !/^https:\/\//i.test(headerValue)) || (headerNeedsText && !headerValue.trim());
    const customMissing = params.some((p, i) => (choices[i] || CUSTOM) === CUSTOM && !String(custom[i] || "").trim());

    const sendable = recipients.filter((r) => !problemFor(r));
    const skipped = recipients.filter((r) => problemFor(r));
    const preview = recipients.find((r) => !problemFor(r)) || recipients[0] || { fields: {} };
    const previewValues = valuesFor(preview);
    const previewText = template ? fillBody(template.body, params, previewValues) : "";

    const sentCount = Object.values(results).filter((r) => r.state === "sent").length;
    const failedCount = Object.values(results).filter((r) => r.state === "failed").length;
    const started = Object.keys(results).length > 0;
    const remaining = sendable.filter((r) => results[r.key]?.state !== "sent");

    const sendOne = async (recipient) => {
        const values = valuesFor(recipient);
        const result = await sendTemplateMessage({
            to: recipient.mobile,
            templateName: template.name,
            language: template.language,
            category: template.category,
            paramNames: params,
            params: values,
            headerFormat: needsHeaderLink || headerNeedsText ? headerFormat : "",
            headerValue,
            headerFileName: headerFormat === "DOCUMENT" ? documentName : "",
            customerName: recipient.customerName || "",
            reference: recipient.reference || "",
            purpose,
        });
        onSent?.(recipient, {
            templateName: template.name,
            text: fillBody(template.body, params, values),
            number: result.number,
            pdfAttached: headerFormat === "DOCUMENT",
        });
        return result;
    };

    const send = async () => {
        if (!template || headerMissing || customMissing || !remaining.length) return;

        if (bulk && !window.confirm(
            `Send "${template.name}" to ${remaining.length} customer(s) from ${numberName(activeNumber) || "the business number"}?` +
            (template.category === "marketing"
                ? "\n\nThis is a MARKETING message: it costs more than Utility, and WhatsApp may not deliver it to customers who have not agreed to receive offers."
                : "")
        )) return;

        stopRef.current = false;
        setSending(true);
        let sentNow = 0;
        for (const recipient of remaining) {
            if (stopRef.current) break;
            setResults((prev) => ({ ...prev, [recipient.key]: { state: "sending" } }));
            try {
                const result = await sendOne(recipient);
                sentNow += 1;
                setResults((prev) => ({ ...prev, [recipient.key]: { state: "sent", number: result.number } }));
            } catch (error) {
                setResults((prev) => ({ ...prev, [recipient.key]: { state: "failed", error: error.message } }));
                if (!bulk) toast.error(error.message);
                // The same error for everyone (template, token): stop early.
                if (bulk && sentNow === 0 && /token|template|parameter|not set up|permission/i.test(error.message)) {
                    toast.error(`Stopped: ${error.message}`);
                    break;
                }
            }
        }
        setSending(false);
        if (sentNow > 0) {
            toast.success(bulk
                ? `${sentNow} WhatsApp message(s) sent from ${numberName(activeNumber) || "the business number"}.`
                : `WhatsApp sent from ${numberName(activeNumber) || "the business number"}.`);
        }
        if (bulk) onFinished?.();
    };

    if (!ready) return <p className="text-gray-500">Loading WhatsApp numbers...</p>;

    if (!numbers.length) {
        return (
            <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-4 text-sm text-yellow-800">
                {info?.is_admin
                    ? "No business WhatsApp number is set up. Add one in WhatsApp Center → Numbers."
                    : "No business WhatsApp number is set up yet. Ask Admin."}
            </div>
        );
    }

    if (info && !info.can_send) {
        return (
            <div className="bg-yellow-50 border border-yellow-200 rounded-xl p-4 text-sm text-yellow-800">
                You can't send from the business number yet. Ask Admin to assign you a WhatsApp number (WhatsApp Center → Numbers).
            </div>
        );
    }

    const stateBadge = (recipient) => {
        const problem = problemFor(recipient);
        const result = results[recipient.key];
        if (result?.state === "sent") return <span className="text-green-700 font-semibold">✓ Sent</span>;
        if (result?.state === "sending") return <span className="text-blue-700 font-semibold">Sending...</span>;
        if (result?.state === "failed") return <span className="text-red-600 font-semibold" title={result.error}>✗ {result.error}</span>;
        if (problem) return <span className="text-gray-500">Skipped: {problem}</span>;
        return <span className="text-gray-500">Ready</span>;
    };

    return (
        <div className="space-y-4">
            <NumberSwitcher state={numbersState} allowAll={false} compact />

            {loading && <p className="text-gray-500 text-sm">Loading approved templates...</p>}
            {templatesError && (
                <div className="text-red-600 text-sm bg-red-50 border border-red-200 rounded-xl p-3">
                    <p>Could not load templates: {templatesError}</p>
                    {/access token|session has been invalidated|OAuth/i.test(templatesError) && (
                        <p className="mt-2 text-red-800">
                            The WhatsApp access token on the server has expired or was cancelled. Admin: create a permanent
                            System User token (Business Settings → Users → System users → Generate token, expiry "Never") and put it in
                            serverphp/wa_center_config.php as access_token.
                        </p>
                    )}
                </div>
            )}
            {!loading && !templatesError && !templates.length && (
                <div className="text-sm text-yellow-800 bg-yellow-50 border border-yellow-200 rounded-xl p-3">
                    <p>
                        This number has no approved templates yet. WhatsApp only allows approved templates for the first message
                        to a customer.
                    </p>
                    {numbersState.isAdmin ? (
                        <>
                            <p className="mt-2">
                                Create them once for <strong>{numberName(activeNumber) || "this number"}</strong>: open WhatsApp Center, choose this
                                number at the top, then <strong>Templates</strong> → <strong>+ Solar introduction</strong>, <strong>+ Solar stock</strong>
                                or another ready-made button → Submit. After Meta approves them (usually minutes), every user of this number can
                                send them here, without access to the Templates page.
                            </p>
                            <a href="/whatsappcenter?tab=templates" target="_blank" rel="noopener noreferrer" className="inline-block mt-2 text-green-700 font-semibold hover:underline">
                                Open WhatsApp Center → Templates ›
                            </a>
                        </>
                    ) : (
                        <p className="mt-2">
                            Ask Admin to create the templates for <strong>{numberName(activeNumber) || "your number"}</strong>. Once Meta approves them they
                            appear here and you can send them; you don't need access to the Templates page.
                        </p>
                    )}
                </div>
            )}

            {templates.length > 0 && (
                <>
                    <div>
                        <label className="font-semibold text-gray-700">Approved template</label>
                        <select
                            value={selected}
                            onChange={(e) => setSelected(e.target.value)}
                            disabled={sending || started}
                            className="w-full mt-2 border border-gray-300 rounded-xl px-4 py-3"
                        >
                            {templates.map((t) => (
                                <option key={`${t.name}-${t.language}`} value={t.name}>
                                    {t.name} · {t.category} · {t.language}{t.header ? ` · ${t.header.format.toLowerCase()} header` : ""}
                                </option>
                            ))}
                        </select>
                        {template && (
                            <p className={`text-xs mt-1 font-semibold ${template.category === "marketing" ? "text-orange-700" : "text-green-700"}`}>
                                {template.category === "marketing"
                                    ? "Marketing message · charged at the Marketing rate; customers who sent STOP are skipped by the server"
                                    : `${template.category} message`}
                            </p>
                        )}
                    </div>

                    {params.length > 0 && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {params.map((param, index) => (
                                <div key={param}>
                                    <label className="text-sm font-semibold text-gray-700">{`{{${param}}}`}</label>
                                    <select
                                        value={choices[index] || CUSTOM}
                                        onChange={(e) => changeChoice(index, e.target.value)}
                                        disabled={sending || started}
                                        className="w-full mt-1 border border-gray-300 rounded-lg px-3 py-2"
                                    >
                                        {fieldKeys.map((key) => (
                                            <option key={key} value={key}>{fields[key].label}</option>
                                        ))}
                                        <option value={CUSTOM}>{bulk ? "Same text for everyone..." : "Type a value..."}</option>
                                    </select>
                                    {(choices[index] || CUSTOM) === CUSTOM ? (
                                        <input
                                            value={custom[index] || ""}
                                            onChange={(e) => setCustom((prev) => { const next = [...prev]; next[index] = e.target.value; return next; })}
                                            disabled={sending || started}
                                            className="w-full mt-1 border border-gray-300 rounded-lg px-3 py-2"
                                            placeholder="Value"
                                        />
                                    ) : (
                                        <p className={`text-xs mt-1 break-all ${previewValues[index] ? "text-gray-500" : "text-red-600"}`}>
                                            {previewValues[index]
                                                ? `${bulk ? "e.g. " : ""}${previewValues[index]}`
                                                : "Empty for this lead: choose another field or type a value."}
                                        </p>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}

                    {needsHeaderLink && (
                        <div>
                            <label className="text-sm font-semibold text-gray-700">
                                {headerFormat === "DOCUMENT" ? "PDF sent with the message" : `${headerFormat.toLowerCase()} link`}
                            </label>
                            <input
                                value={headerValue}
                                onChange={(e) => setHeaderValue(e.target.value)}
                                disabled={sending || started}
                                className="w-full mt-1 border border-gray-300 rounded-lg px-3 py-2"
                                placeholder="https://..."
                            />
                            <p className={`text-xs mt-1 ${/^https:\/\//i.test(headerValue) ? "text-gray-500" : "text-red-600"}`}>
                                {/^https:\/\//i.test(headerValue)
                                    ? headerFormat === "DOCUMENT" ? `WhatsApp attaches this file${documentName ? ` as ${documentName}` : ""}.` : "WhatsApp shows this file in the message."
                                    : "Needs a public https:// link (choose a catalog above, or paste a link)."}
                            </p>
                        </div>
                    )}

                    {headerNeedsText && (
                        <div>
                            <label className="text-sm font-semibold text-gray-700">Header text ({template.header.text})</label>
                            <input
                                value={headerValue}
                                onChange={(e) => setHeaderValue(e.target.value)}
                                disabled={sending || started}
                                maxLength={60}
                                className="w-full mt-1 border border-gray-300 rounded-lg px-3 py-2"
                            />
                        </div>
                    )}

                    {!started && (
                        <div>
                            <label className="font-semibold text-gray-700">
                                Preview{bulk && preview.title ? ` for ${preview.title}` : ""}
                            </label>
                            <div className="mt-2 bg-[#e5ddd5] rounded-xl p-3">
                                <div className="bg-[#dcf8c6] rounded-lg p-3 text-sm whitespace-pre-wrap shadow-sm">
                                    {headerFormat === "DOCUMENT" && <div className="text-xs text-green-800 font-semibold mb-1">📎 {documentName || "PDF"}</div>}
                                    {headerFormat === "TEXT" && template.header.text && <div className="font-bold mb-1">{template.header.text}</div>}
                                    {previewText}
                                    {template.footer && <div className="text-xs text-gray-500 mt-2">{template.footer}</div>}
                                    {template.buttons?.length > 0 && (
                                        <div className="mt-2 pt-2 border-t border-green-200 text-xs text-blue-700 font-semibold">{template.buttons.join(" · ")}</div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {bulk && (
                        <div>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <label className="font-semibold text-gray-700">
                                    Customers ({recipients.length}) · {sendable.length} ready
                                    {skipped.length > 0 ? ` · ${skipped.length} skipped` : ""}
                                </label>
                                {started && (
                                    <span className="text-sm font-semibold">
                                        <span className="text-green-700">{sentCount} sent</span>
                                        {failedCount > 0 && <span className="text-red-600"> · {failedCount} failed</span>}
                                        {sending && <span className="text-blue-700"> · sending...</span>}
                                    </span>
                                )}
                            </div>
                            <div className="mt-2 max-h-64 overflow-y-auto border border-gray-200 rounded-xl">
                                <table className="w-full text-sm">
                                    <tbody>
                                        {recipients.map((r, index) => (
                                            <tr key={r.key} className="border-b last:border-b-0">
                                                <td className="p-2 text-gray-400 w-8 align-top">{index + 1}</td>
                                                <td className="p-2 align-top">
                                                    <div className="font-semibold text-gray-800">{r.title || r.customerName || "-"}</div>
                                                    <div className="text-xs text-gray-500">{r.mobile || "No number"}</div>
                                                </td>
                                                <td className="p-2 text-xs align-top text-right break-words max-w-[45%]">{stateBadge(r)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    <div className="flex flex-wrap justify-end gap-3">
                        {sending && bulk && (
                            <button
                                onClick={() => { stopRef.current = true; }}
                                className="bg-red-100 hover:bg-red-200 text-red-700 px-5 py-3 rounded-xl font-semibold"
                            >
                                Stop
                            </button>
                        )}
                        <button
                            onClick={send}
                            disabled={sending || headerMissing || customMissing || !remaining.length}
                            className="bg-green-600 hover:bg-green-700 disabled:opacity-60 text-white px-6 py-3 rounded-xl font-semibold inline-flex items-center gap-2"
                        >
                            <FaWhatsapp className="text-xl" />
                            {sending
                                ? "Sending..."
                                : !bulk
                                ? started && !remaining.length
                                    ? "Sent ✓"
                                    : `Send from ${activeNumber ? activeNumber.label : "business number"}`
                                : started
                                ? remaining.length ? `Retry ${remaining.length} not sent` : "All sent ✓"
                                : `Send to ${sendable.length} customer(s)`}
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}
