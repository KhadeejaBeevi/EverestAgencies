import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { waVerify } from "../../api/waDeskApi";
import { formatNumber } from "./deskUtils";
import "./WhatsAppDesk.css";

/*
 * Public page (/verify, no login): "Is this really Everest Agencies?"
 * Customers check a WhatsApp number before paying, and report fakes.
 * Numbers come from the Sales Desk's Protection tab.
 */

const BUSINESS = "Everest Agencies";

const NEVER = [
    "Ask you to pay into a personal UPI ID or a personal bank account",
    "Ask for an OTP, PIN or card details on WhatsApp",
    "Ask for an advance to “book” a discount or a festival offer",
    "Message you from a number that is not on this page",
];

export default function VerifyNumber() {
    const [searchParams] = useSearchParams();
    const [number, setNumber] = useState(searchParams.get("number") || "");
    const [official, setOfficial] = useState([]);
    const [result, setResult] = useState(null);
    const [error, setError] = useState("");
    const [checking, setChecking] = useState(false);
    const [report, setReport] = useState({ open: false, message: "", sent: false, sending: false, error: "" });

    useEffect(() => {
        document.title = `Is this really ${BUSINESS}?`;
        waVerify("official").then((r) => setOfficial(r.official || [])).catch(() => {});
    }, []);

    const check = async (e) => {
        e?.preventDefault();
        setError("");
        setResult(null);
        setReport({ open: false, message: "", sent: false, sending: false, error: "" });
        setChecking(true);
        try {
            const r = await waVerify("check", { number });
            setResult(r);
            if (r.result !== "official") setReport((p) => ({ ...p, open: true }));
        } catch (err) {
            setError(err.message);
        } finally {
            setChecking(false);
        }
    };

    const sendReport = async (e) => {
        e.preventDefault();
        setReport((p) => ({ ...p, sending: true, error: "" }));
        try {
            await waVerify("report", { number: result?.number || number, message: report.message });
            setReport((p) => ({ ...p, sending: false, sent: true }));
        } catch (err) {
            setReport((p) => ({ ...p, sending: false, error: err.message }));
        }
    };

    return (
        <div className="wv-page">
            <main className="wv-card">
                <header className="wv-brand">
                    <img src="/everestlogo.png" alt="" onError={(e) => { e.currentTarget.style.display = "none"; }} />
                    <span>{BUSINESS}</span>
                </header>

                <h1>Is this really {BUSINESS}?</h1>
                <p className="wv-lead">
                    People sometimes pretend to be us on WhatsApp. Check any number here before you pay.
                </p>

                <form onSubmit={check} className="wv-form">
                    <label htmlFor="wv-number">WhatsApp number</label>
                    <input
                        id="wv-number"
                        inputMode="tel"
                        autoComplete="off"
                        value={number}
                        onChange={(e) => setNumber(e.target.value)}
                        placeholder="+91 98765 43210"
                        required
                    />
                    <button type="submit" disabled={checking || !number.trim()}>{checking ? "Checking…" : "Check"}</button>
                </form>
                {error && <p className="wv-error" role="alert">{error}</p>}

                {result && (
                    <div className={`wv-result is-${result.result}`} role="status">
                        {result.result === "official" && (
                            <>
                                <strong>✓ Yes, this is our official number</strong>
                                <p>{formatNumber(result.number)}{result.label ? ` · ${result.label}` : ""} belongs to {BUSINESS}.</p>
                            </>
                        )}
                        {result.result === "fake" && (
                            <>
                                <strong>✕ This is NOT us. Do not pay.</strong>
                                <p>{formatNumber(result.number)} has been confirmed as a fake number pretending to be {BUSINESS}. Please block it.</p>
                            </>
                        )}
                        {result.result === "unknown" && (
                            <>
                                <strong>⚠ This is not one of our numbers</strong>
                                <p>{formatNumber(result.number)} is not on our list. Do not pay or share details until you speak to us on an official number below.</p>
                            </>
                        )}
                    </div>
                )}

                {report.open && (
                    report.sent ? (
                        <p className="wv-thanks">Thank you. Our team will review this number.</p>
                    ) : (
                        <form onSubmit={sendReport} className="wv-report">
                            <label htmlFor="wv-msg">Tell us what they said (optional)</label>
                            <textarea
                                id="wv-msg"
                                rows={3}
                                maxLength={1000}
                                value={report.message}
                                onChange={(e) => setReport((p) => ({ ...p, message: e.target.value }))}
                                placeholder="e.g. “Pay ₹999 advance on UPI to book the offer”"
                            />
                            {report.error && <p className="wv-error" role="alert">{report.error}</p>}
                            <button type="submit" disabled={report.sending}>{report.sending ? "Sending…" : "Report this number"}</button>
                        </form>
                    )
                )}

                <section className="wv-section">
                    <h2>Our only WhatsApp numbers</h2>
                    {official.length ? (
                        <ul className="wv-official">
                            {official.map((o) => (
                                <li key={o.number}>
                                    <span>✓ {formatNumber(o.number)}</span>
                                    <small>{o.label}</small>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="wv-muted">The list is being updated. Please call our office to confirm.</p>
                    )}
                </section>

                <section className="wv-section">
                    <h2>We will never</h2>
                    <ul className="wv-never">
                        {NEVER.map((n) => <li key={n}>{n}</li>)}
                    </ul>
                </section>
            </main>
        </div>
    );
}
