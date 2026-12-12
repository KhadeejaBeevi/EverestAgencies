import React, { useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { waDesk } from "../../api/waDeskApi";
import { formatDateTime, formatNumber } from "./deskUtils";

/*
 * Brand protection. Customers check a number on the public /verify page;
 * numbers they report land here. Admin confirms a fake (the verify page
 * then warns everyone who checks it) or marks it as one of ours.
 */
export default function ProtectionTab() {
    const [data, setData] = useState(null);
    const [form, setForm] = useState({ number: "", label: "" });
    const [busy, setBusy] = useState(false);
    const verifyUrl = `${window.location.origin}/verify`;

    const load = useCallback(async () => {
        try {
            setData(await waDesk("protection"));
        } catch (error) {
            toast.error(error.message);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const run = async (action, body, success) => {
        setBusy(true);
        try {
            await waDesk(action, body);
            if (success) toast.success(success);
            await load();
            return true;
        } catch (error) {
            toast.error(error.message);
            return false;
        } finally {
            setBusy(false);
        }
    };

    const copyLink = async () => {
        try {
            await navigator.clipboard.writeText(verifyUrl);
            toast.success("Verify page link copied.");
        } catch {
            window.prompt("Copy the verify page link:", verifyUrl);
        }
    };

    const addOfficial = async (e) => {
        e.preventDefault();
        if (await run("official_save", form, "Official number saved.")) setForm({ number: "", label: "" });
    };

    if (!data) return <div className="wd-card-box wd-muted">Loading…</div>;

    const isAdmin = data.is_admin;
    const needsReview = data.reports.filter((r) => !r.verdict).length;

    return (
        <div className="wd-protect">
            <div className="wd-verify-banner">
                <div>
                    <small>● Verify page is live</small>
                    <strong>{verifyUrl}</strong>
                    <span>Put this link in your Instagram bio, invoices, quotations and WhatsApp auto-reply.</span>
                </div>
                <div className="wd-row-end">
                    <button type="button" className="wd-btn is-light" onClick={copyLink}>Copy link</button>
                    <a className="wd-btn is-outline-light" href="/verify" target="_blank" rel="noreferrer">Preview page</a>
                </div>
            </div>

            <div className="wd-stats">
                <div><small>Numbers checked · 7 days</small><strong>{data.stats.checks_7d}</strong></div>
                <div><small>Confirmed fake numbers</small><strong>{data.stats.fake_numbers}</strong></div>
                <div><small>Customers warned before paying · 7 days</small><strong>{data.stats.warned_7d}</strong></div>
            </div>

            <div className="wd-protect-grid">
                <section className="wd-card-box">
                    <h3>Reported numbers {needsReview > 0 && <span className="wd-chip is-due">{needsReview} need review</span>}</h3>
                    <p className="wd-muted">Confirm a fake and the verify page warns everyone who checks that number.</p>
                    {data.reports.map((r) => (
                        <article key={r.number} className={`wd-report ${r.verdict ? `is-${r.verdict}` : ""}`}>
                            <div className="wd-report-head">
                                <strong>{formatNumber(r.number)}</strong>
                                <span className={`wd-chip ${r.verdict === "fake" ? "is-late" : r.verdict === "ours" ? "is-ok" : "is-due"}`}>
                                    {r.verdict === "fake" ? "✕ Confirmed fake" : r.verdict === "ours" ? "✓ One of ours" : "⚠ Needs review"}
                                </span>
                            </div>
                            <small className="wd-muted">
                                Reported by {r.reports} customer{Number(r.reports) === 1 ? "" : "s"} · last {formatDateTime(r.last_at)}
                                {r.reviewed_by ? ` · reviewed by ${r.reviewed_by}` : ""}
                            </small>
                            {r.messages && r.messages.split("\n---\n").map((m, i) => (
                                <blockquote key={i}>“{m}”</blockquote>
                            ))}
                            {isAdmin && (
                                <div className="wd-row">
                                    {r.verdict !== "fake" && (
                                        <button type="button" className="wd-btn is-danger is-small" disabled={busy}
                                            onClick={() => run("report_review", { number: r.number, verdict: "fake" }, "Marked as fake.")}>
                                            Confirm fake
                                        </button>
                                    )}
                                    {r.verdict !== "ours" && (
                                        <button type="button" className="wd-btn is-ghost is-small" disabled={busy}
                                            onClick={() => run("report_review", { number: r.number, verdict: "ours" }, "Marked as one of ours.")}>
                                            It is one of ours
                                        </button>
                                    )}
                                    {r.verdict && (
                                        <button type="button" className="wd-link" disabled={busy}
                                            onClick={() => run("report_review", { number: r.number, verdict: "" })}>
                                            Undo
                                        </button>
                                    )}
                                </div>
                            )}
                        </article>
                    ))}
                    {!data.reports.length && <p className="wd-muted">No reports yet.</p>}
                </section>

                <section className="wd-card-box">
                    <h3>Official numbers</h3>
                    <p className="wd-muted">The only WhatsApp numbers that speak for Everest Agencies. The verify page lists these.</p>
                    <ul className="wd-official">
                        {data.official.map((o) => (
                            <li key={o.id}>
                                <span className="wd-ok">✓</span>
                                <strong>{formatNumber(o.number)}</strong>
                                <span className="wd-muted">{o.label}</span>
                                {isAdmin && (
                                    <button type="button" className="wd-link is-danger" disabled={busy}
                                        onClick={() => window.confirm(`Remove ${formatNumber(o.number)} from official numbers?`) && run("official_delete", { id: o.id })}>
                                        Remove
                                    </button>
                                )}
                            </li>
                        ))}
                        {!data.official.length && <li className="wd-muted">None yet. {isAdmin ? "Add your business numbers below." : "Ask an Admin to add them."}</li>}
                    </ul>
                    {isAdmin && (
                        <form className="wd-official-form" onSubmit={addOfficial}>
                            <input className="wd-input" value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} placeholder="+91 98765 43210" required />
                            <input className="wd-input" value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="Label, e.g. Sales" maxLength={100} />
                            <button type="submit" className="wd-btn" disabled={busy}>Add</button>
                        </form>
                    )}
                </section>
            </div>
        </div>
    );
}
