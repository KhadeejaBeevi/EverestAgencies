import React, { useMemo, useState } from "react";
import { STAGES, SEGMENTS, segmentLabel, formatDue, formatTime, formatNumber, initials } from "./deskUtils";

const PAGE = 40;

/*
 * Every WhatsApp chat as a card, in columns by stage. Drag a card to
 * another column (or use its menu on a phone) to move the lead; click it
 * to open the chat.
 */
export default function LeadsBoard({ rows, desk, onOpen, deskAction }) {
    const [segment, setSegment] = useState("all");
    const [owner, setOwner] = useState("everyone");
    const [dragging, setDragging] = useState(null);
    const [over, setOver] = useState(null);
    const [shown, setShown] = useState({});
    const me = desk.me;

    const filtered = useMemo(() => rows.filter((r) => {
        if (segment !== "all" && r.segment !== segment) return false;
        if (owner === "me") return r.mine;
        if (owner === "nobody") return !r.assignedUid;
        if (owner !== "everyone") return r.assignedUid === owner;
        return true;
    }), [rows, segment, owner]);

    const columns = useMemo(() => STAGES.map((stage) => {
        const items = filtered
            .filter((r) => r.stage === stage.key)
            .sort((a, b) => (a.late !== b.late ? (a.late ? -1 : 1) : b.lastAtMs - a.lastAtMs));
        return { ...stage, items, waiting: items.filter((r) => r.waiting).length };
    }), [filtered]);

    const openCount = filtered.filter((r) => r.stage !== "won" && r.stage !== "lost").length;

    const move = (number, stage) => {
        const row = rows.find((r) => r.number === number);
        if (!row || row.stage === stage) return;
        deskAction("update", { number, stage }, { stage }).catch(() => {});
    };

    return (
        <div className="wd-board-wrap">
            <div className="wd-board-bar">
                <div className="wd-muted">{openCount} open lead{openCount === 1 ? "" : "s"} · {filtered.length} in this view</div>
                <div className="wd-board-filters">
                    <div className="wd-seg" role="group" aria-label="Customer type">
                        <button type="button" className={segment === "all" ? "is-active" : ""} onClick={() => setSegment("all")}>All</button>
                        {SEGMENTS.filter((s) => s.key).map((s) => (
                            <button key={s.key} type="button" className={segment === s.key ? "is-active" : ""} onClick={() => setSegment(s.key)}>
                                {s.label}
                            </button>
                        ))}
                    </div>
                    <select className="wd-select" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Owner">
                        <option value="everyone">Owner: everyone</option>
                        {me && <option value="me">Owner: me</option>}
                        <option value="nobody">Owner: nobody</option>
                        {desk.staff.filter((s) => s.uid !== me?.uid).map((s) => (
                            <option key={s.uid} value={s.uid}>Owner: {s.name}</option>
                        ))}
                    </select>
                </div>
            </div>

            <div className="wd-board">
                {columns.map((col) => {
                    const limit = shown[col.key] || PAGE;
                    return (
                        <section
                            key={col.key}
                            className={`wd-col ${over === col.key && dragging ? "is-over" : ""}`}
                            onDragOver={(e) => { if (dragging) { e.preventDefault(); setOver(col.key); } }}
                            onDragLeave={() => setOver((v) => (v === col.key ? null : v))}
                            onDrop={(e) => {
                                e.preventDefault();
                                if (dragging) move(dragging, col.key);
                                setDragging(null);
                                setOver(null);
                            }}
                        >
                            <header className="wd-col-head">
                                <span className="wd-dot" style={{ background: col.color }} />
                                <strong>{col.label}</strong>
                                <span className="wd-muted">{col.items.length}</span>
                                {col.waiting > 0 && <span className="wd-chip is-due">{col.waiting} waiting</span>}
                            </header>

                            <div className="wd-col-items">
                                {col.items.slice(0, limit).map((row) => (
                                    <article
                                        key={row.number}
                                        className={`wd-card ${dragging === row.number ? "is-dragging" : ""}`}
                                        draggable
                                        onDragStart={(e) => { setDragging(row.number); e.dataTransfer.effectAllowed = "move"; }}
                                        onDragEnd={() => { setDragging(null); setOver(null); }}
                                    >
                                        <button type="button" className="wd-card-open" onClick={() => onOpen(row.number)}>
                                            <span className="wd-card-line">
                                                <strong>{row.name || formatNumber(row.number)}</strong>
                                                <time>{formatTime(row.last_at)}</time>
                                            </span>
                                            <span className="wd-card-text">{row.last_text || "…"}</span>
                                        </button>
                                        <div className="wd-chips">
                                            {row.segment && <span className="wd-chip is-plain">{segmentLabel(row.segment)}</span>}
                                            {row.waiting && <span className={`wd-chip ${row.late ? "is-late" : "is-due"}`}>{formatDue(row.dueMs)}</span>}
                                            {row.unanswered && <span className="wd-chip is-plain">Not answered</span>}
                                            {row.done && <span className="wd-chip is-plain">Done</span>}
                                            <span className="wd-card-end">
                                                <select
                                                    className="wd-mini-select"
                                                    value={row.stage}
                                                    onChange={(e) => move(row.number, e.target.value)}
                                                    aria-label="Move to stage"
                                                    title="Move to stage"
                                                >
                                                    {STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                                                </select>
                                                {row.assignedName && <span className="wd-owner" title={`Owner: ${row.assignedName}`}>{initials(row.assignedName)}</span>}
                                            </span>
                                        </div>
                                    </article>
                                ))}
                                {!col.items.length && <div className="wd-col-empty">Nothing here for this filter.</div>}
                                {col.items.length > limit && (
                                    <button type="button" className="wd-btn is-ghost is-small" onClick={() => setShown({ ...shown, [col.key]: limit + PAGE })}>
                                        Show {Math.min(PAGE, col.items.length - limit)} more
                                    </button>
                                )}
                            </div>
                        </section>
                    );
                })}
            </div>
        </div>
    );
}
