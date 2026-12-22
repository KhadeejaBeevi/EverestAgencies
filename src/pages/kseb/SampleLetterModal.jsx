import React, { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../api/apiClient";
import { X, Download, FileText, Loader2, RefreshCcw } from "lucide-react";
import {
    buildSampleLetterPdf,
    defaultLetter,
    sampleLetterFileName,
} from "./SampleLetterPdf";
import { itemsSentence } from "./sampleItems";

const todayISO = () => {
    const d = new Date();
    const off = d.getTimezoneOffset();
    return new Date(d.getTime() - off * 60000).toISOString().split("T")[0];
};

// "To" block from the Tally ledger: Address 1-5 as they are in the ledger,
// then the contact number.
const ledgerToText = (data, sample) => {
    const lines = [1, 2, 3, 4, 5]
        .map((n) => String(data?.[`Ledger.$_Address${n}`] || "").trim())
        .filter(Boolean);
    if (lines.length === 0) return "";
    const phone =
        String(sample.caller_phone || "").trim() ||
        String(data?.["Ledger.$LedgerMobile"] || "").trim() ||
        String(data?.["Ledger.$_LedgerPhone"] || "").trim();
    if (phone) lines.push(`Cont: ${phone}`);
    return lines.join("\n");
};

// Popup that fills a sample letter from the sample's details.
// The "To" address comes from the sample's Tally ledger.
// Every line can be changed before the PDF is made.
export default function SampleLetterModal({ sample, ledgerName, onClose }) {
    const [letter, setLetter] = useState(() => defaultLetter(sample, todayISO()));
    const [busy, setBusy] = useState("");
    const [error, setError] = useState("");
    const [addressStatus, setAddressStatus] = useState("");
    const toEdited = useRef(false);

    const loadLedgerAddress = async (force) => {
        if (!ledgerName) {
            setAddressStatus("No Tally ledger for this sample, so the address is from the sample details.");
            return;
        }
        setAddressStatus("loading");
        try {
            const res = await apiFetch("/serverphp/party_details.php", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ PartyLedgerName: ledgerName }),
            });
            const data = await res.json();
            const to = data && !data.error ? ledgerToText(data, sample) : "";
            if (!to) {
                setAddressStatus(`No address in the ledger "${ledgerName}". Type the address below.`);
                return;
            }
            if (force || !toEdited.current) {
                toEdited.current = false;
                setLetter((prev) => ({ ...prev, to }));
            }
            setAddressStatus(`Address from ledger: ${ledgerName}`);
        } catch (err) {
            console.error(err);
            setAddressStatus("Could not load the ledger address. Type the address below.");
        }
    };

    useEffect(() => {
        loadLedgerAddress(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ledgerName]);

    const handleChange = (e) => {
        const { name, value } = e.target;
        if (name === "to") toEdited.current = true;
        setLetter((prev) => ({ ...prev, [name]: value }));
    };

    const make = async (mode) => {
        setBusy(mode);
        setError("");
        try {
            const doc = await buildSampleLetterPdf(letter);
            if (mode === "open") {
                const url = doc.output("bloburl");
                const win = window.open(url, "_blank");
                if (!win) doc.save(sampleLetterFileName(sample, letter));
            } else {
                doc.save(sampleLetterFileName(sample, letter));
            }
        } catch (err) {
            console.error(err);
            setError(err.message || "Could not make the letter.");
        }
        setBusy("");
    };

    return (
        <div className="sm-modal-overlay" onClick={onClose}>
            <div className="sm-modal" onClick={(e) => e.stopPropagation()}>
                <div className="sm-modal-header">
                    <h3>Sample Letter</h3>
                    <button type="button" className="sm-close-btn" onClick={onClose} aria-label="Close">
                        <X size={20} />
                    </button>
                </div>

                <div className="sm-modal-body">
                    <div className="sm-link-sample">
                        <strong>{itemsSentence(sample.item_name)}</strong>
                        <span>{sample.area_name}</span>
                    </div>

                    <label className="sm-field">
                        <span>Letter Date</span>
                        <input type="date" name="letter_date" value={letter.letter_date} onChange={handleChange} />
                    </label>

                    <label className="sm-field">
                        <span>To (one line each)</span>
                        <textarea name="to" rows={7} value={letter.to} onChange={handleChange} />
                        <small>
                            {addressStatus === "loading"
                                ? "Loading address from the Tally ledger..."
                                : addressStatus}
                        </small>
                        {ledgerName && (
                            <button
                                type="button"
                                className="sm-cancel-btn"
                                style={{ alignSelf: "flex-start", display: "inline-flex", alignItems: "center", gap: 6 }}
                                onClick={() => loadLedgerAddress(true)}
                                disabled={addressStatus === "loading"}
                            >
                                <RefreshCcw size={14} /> Use ledger address
                            </button>
                        )}
                    </label>

                    <label className="sm-field">
                        <span>Salutation</span>
                        <input name="salutation" value={letter.salutation} onChange={handleChange} />
                    </label>

                    <label className="sm-field">
                        <span>Letter</span>
                        <textarea name="body" rows={4} value={letter.body} onChange={handleChange} />
                        <small>Leave an empty line between paragraphs.</small>
                    </label>

                    <label className="sm-field">
                        <span>Signatory</span>
                        <input name="signatory" value={letter.signatory} onChange={handleChange} />
                    </label>

                    {error && <p className="sm-form-error">{error}</p>}
                </div>

                <div className="sm-modal-footer">
                    <button type="button" className="sm-cancel-btn" onClick={onClose} disabled={!!busy}>
                        Close
                    </button>
                    <button type="button" className="sm-cancel-btn" onClick={() => make("open")} disabled={!!busy}>
                        {busy === "open" ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />} View / Print
                    </button>
                    <button type="button" className="sm-save-btn" onClick={() => make("download")} disabled={!!busy}>
                        {busy === "download" ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} Download PDF
                    </button>
                </div>
            </div>
        </div>
    );
}
