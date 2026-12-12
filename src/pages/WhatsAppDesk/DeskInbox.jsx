import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-toastify";
import { whatsappCenter } from "../../api/waCenterApi";
import { waDesk } from "../../api/waDeskApi";
import {
    STAGES, SEGMENTS, stageOf, segmentLabel, sortRows, formatDue, formatTime, formatDateTime,
    formatNumber, initials, firstName, parseTime, localSqlNow,
} from "./deskUtils";
import QuickReplies from "./QuickReplies.jsx";

const THREAD_REFRESH_MS = 5000;

const FILTERS = [
    { key: "all", label: "All", test: (r) => !r.done },
    { key: "mine", label: "Mine", test: (r) => !r.done && r.mine },
    { key: "unassigned", label: "Unassigned", test: (r) => !r.done && !r.assignedUid },
    { key: "new", label: "New", test: (r) => !r.done && r.stage === "new" },
    { key: "late", label: "Late", test: (r) => r.late },
    { key: "unanswered", label: "Not answered", test: (r) => r.unanswered },
    { key: "done", label: "Done", test: (r) => r.done },
];

const displayName = (row) => row?.name || formatNumber(row?.number);

const isTyping = (el) => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);

// =====================================================================
// Chat list
// =====================================================================
const ChatList = ({ rows, loaded, activeNumber, onOpen }) => {
    const [filter, setFilter] = useState("all");
    const [search, setSearch] = useState("");

    const counts = useMemo(
        () => Object.fromEntries(FILTERS.map((f) => [f.key, rows.filter(f.test).length])),
        [rows]
    );

    const visible = useMemo(() => {
        const test = FILTERS.find((f) => f.key === filter).test;
        const q = search.trim().toLowerCase();
        const qDigits = q.replace(/\D/g, "");
        return sortRows(rows.filter((r) => {
            if (!test(r)) return false;
            if (!q) return true;
            return (r.name || "").toLowerCase().includes(q) || (qDigits && r.number.includes(qDigits));
        }));
    }, [rows, filter, search]);

    // J / K move between chats, like the list order.
    useEffect(() => {
        const onKey = (e) => {
            if (isTyping(document.activeElement) || e.ctrlKey || e.metaKey || e.altKey) return;
            const key = e.key.toLowerCase();
            if (key !== "j" && key !== "k") return;
            const index = visible.findIndex((r) => r.number === activeNumber);
            const next = visible[key === "j" ? index + 1 : Math.max(index - 1, 0)];
            if (next) {
                e.preventDefault();
                onOpen(next.number);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [visible, activeNumber, onOpen]);

    return (
        <aside className="wd-list">
            <div className="wd-list-top">
                <input
                    className="wd-input"
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search name or number"
                    aria-label="Search chats"
                />
                <div className="wd-filters" role="tablist">
                    {FILTERS.map((f) => (
                        <button
                            key={f.key}
                            type="button"
                            role="tab"
                            aria-selected={filter === f.key}
                            className={`${filter === f.key ? "is-active" : ""} ${f.key === "late" && counts.late ? "has-late" : ""}`}
                            onClick={() => setFilter(f.key)}
                        >
                            {f.label} <span>{counts[f.key]}</span>
                        </button>
                    ))}
                </div>
            </div>

            <div className="wd-list-items">
                {visible.map((row) => (
                    <button
                        key={row.number}
                        type="button"
                        className={`wd-chat ${row.number === activeNumber ? "is-active" : ""}`}
                        onClick={() => onOpen(row.number)}
                    >
                        <span className="wd-avatar">{initials(row.name)}</span>
                        <span className="wd-chat-body">
                            <span className="wd-chat-line">
                                <strong>{displayName(row)}</strong>
                                <time>{formatTime(row.last_at)}</time>
                            </span>
                            <span className="wd-chat-line">
                                <span className="wd-chat-text">
                                    {row.last_direction === "out" ? "You: " : ""}{row.last_text || "…"}
                                </span>
                                {row.unseen > 0 && <span className="wd-unseen">{row.unseen}</span>}
                            </span>
                            <span className="wd-chips">
                                <span className="wd-chip" style={{ "--chip": stageOf(row.stage).color }}>{stageOf(row.stage).label}</span>
                                {row.segment && <span className="wd-chip is-plain">{segmentLabel(row.segment)}</span>}
                                {row.waiting && (
                                    <span className={`wd-chip ${row.late ? "is-late" : "is-due"}`}>{formatDue(row.dueMs)}</span>
                                )}
                                {row.unanswered && <span className="wd-chip is-plain" title="No reply was sent and the 24-hour window has closed">Not answered</span>}
                                {row.assignedName && (
                                    <span className="wd-owner" title={`Owner: ${row.assignedName}`}>{initials(row.assignedName)}</span>
                                )}
                            </span>
                        </span>
                    </button>
                ))}
                {!visible.length && (
                    <div className="wd-empty">
                        {!loaded ? "Loading chats…"
                            : rows.length ? "No chats in this view."
                                : "No conversations yet. Customer messages appear here once the WhatsApp webhook is connected in WhatsApp Center."}
                    </div>
                )}
            </div>
            <div className="wd-list-foot">J and K move between chats</div>
        </aside>
    );
};

// =====================================================================
// Conversation
// =====================================================================
const Conversation = ({ row, desk, canSend, deskAction, reloadChats, onBack, onToggleDetails }) => {
    const [thread, setThread] = useState({ data: [], can_reply: false, opted_out: false });
    const [info, setInfo] = useState({ notes: [], events: [] });
    const [mode, setMode] = useState("reply");
    const [text, setText] = useState("");
    const [sending, setSending] = useState(false);
    const [showQuick, setShowQuick] = useState(false);
    const bottomRef = useRef(null);
    const textRef = useRef(null);
    const number = row.number;
    const me = desk.me;

    const loadThread = useCallback(async () => {
        try {
            setThread(await whatsappCenter("thread", { number }));
        } catch (error) {
            console.error(error);
        }
    }, [number]);

    const loadInfo = useCallback(async () => {
        try {
            setInfo(await waDesk("chat_info", { number }));
        } catch (error) {
            console.error(error);
        }
    }, [number]);

    useEffect(() => {
        setThread({ data: [], can_reply: false, opted_out: false });
        setInfo({ notes: [], events: [] });
        setText("");
        setMode("reply");
        loadThread();
        loadInfo();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") loadThread();
        }, THREAD_REFRESH_MS);
        return () => clearInterval(timer);
    }, [loadThread, loadInfo]);

    // Opening a chat marks the customer's messages as seen.
    useEffect(() => {
        if (row.unseen > 0 && canSend) {
            whatsappCenter("mark_seen", { number }).then(reloadChats).catch(() => {});
        }
    }, [number, row.unseen, canSend, reloadChats]);

    // Messages and activity ("Anita took this chat") in time order.
    const timeline = useMemo(() => {
        const items = [
            ...thread.data.map((m) => ({ kind: "msg", at: parseTime(m.at), key: `m${m.id}`, m })),
            ...info.events.map((e) => ({ kind: "event", at: parseTime(e.created_at), key: `e${e.id}`, e })),
        ];
        return items.sort((a, b) => a.at - b.at);
    }, [thread.data, info.events]);

    useEffect(() => { bottomRef.current?.scrollIntoView({ block: "end" }); }, [timeline.length]);

    const act = async (action, body = {}, patch) => {
        try {
            await deskAction(action, { number, ...body }, patch);
            loadInfo();
        } catch {
            // deskAction already showed the error.
        }
    };

    const takeOrAssign = (uid) => {
        const person = desk.staff.find((s) => s.uid === uid);
        act("assign", { uid }, { assigned_uid: uid || null, assigned_name: person?.name || null });
    };

    const send = async () => {
        const body = text.trim();
        if (!body) return;
        setSending(true);
        try {
            if (mode === "note") {
                await waDesk("add_note", { number, note: body });
                setText("");
                loadInfo();
                toast.success("Note saved for the team.");
                return;
            }
            await whatsappCenter("reply", { number, text: body });
            setText("");
            await loadThread();
            reloadChats();
            // Replying to an unowned chat makes it yours; a new lead is now
            // being talked to.
            if (!row.assignedUid && me) {
                await deskAction("assign", { number, uid: me.uid }, { assigned_uid: me.uid, assigned_name: me.name });
            }
            if (row.stage === "new") {
                await deskAction("update", { number, stage: "talking" }, { stage: "talking" });
            }
            loadInfo();
        } catch (error) {
            toast.error(error.message);
        } finally {
            setSending(false);
        }
    };

    const insertQuickReply = (body) => {
        const filled = body.replace(/\{name\}/gi, firstName(row.name) || "there");
        setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${filled}` : filled));
        setShowQuick(false);
        textRef.current?.focus();
    };

    const replyBlocked = mode === "reply" && (!canSend || !thread.can_reply);

    return (
        <section className="wd-convo">
            <header className="wd-convo-head">
                <button type="button" className="wd-icon-btn wd-only-mobile" onClick={onBack} aria-label="Back to chats">←</button>
                <div className="wd-convo-title">
                    <strong>{displayName(row)}</strong>
                    {row.segment && <span className="wd-chip is-plain">{segmentLabel(row.segment)}</span>}
                    <small>{row.name ? formatNumber(number) : ""}{thread.opted_out ? `${row.name ? " · " : ""}opted out of marketing` : ""}</small>
                </div>
                <div className="wd-convo-actions">
                    {me && row.assignedUid !== me.uid && (
                        <button type="button" className="wd-btn is-ghost" onClick={() => takeOrAssign(me.uid)}>Take it</button>
                    )}
                    <select
                        className="wd-select"
                        value={row.assignedUid}
                        onChange={(e) => takeOrAssign(e.target.value)}
                        aria-label="Chat owner"
                    >
                        <option value="">Unassigned</option>
                        {desk.staff.map((s) => (
                            <option key={s.uid} value={s.uid}>{s.name}{me && s.uid === me.uid ? " (you)" : ""}</option>
                        ))}
                    </select>
                    {row.done ? (
                        <button type="button" className="wd-btn is-ghost" onClick={() => act("reopen", {}, { status: "open", done_at: null })}>Reopen</button>
                    ) : (
                        <button
                            type="button"
                            className="wd-btn"
                            onClick={() => act("done", {}, { status: "done", done_at: localSqlNow() })}
                        >
                            ✓ Mark done
                        </button>
                    )}
                    <button type="button" className="wd-icon-btn wd-hide-wide" onClick={onToggleDetails} aria-label="Customer details">ⓘ</button>
                </div>
            </header>

            <div className="wd-messages">
                {timeline.map((item) => item.kind === "event" ? (
                    <div key={item.key} className="wd-event">{item.e.event} · {formatTime(item.e.created_at)}</div>
                ) : (
                    <div key={item.key} className={`wd-msg ${item.m.direction === "out" ? "is-out" : "is-in"}`}>
                        <div className="wd-bubble">
                            {item.m.direction === "out" && item.m.template_name && (
                                <div className="wd-bubble-template">📋 {item.m.template_name}</div>
                            )}
                            <div className="wd-bubble-text">{item.m.text || `[${item.m.type}]`}</div>
                            <div className="wd-bubble-meta">
                                {formatDateTime(item.m.at)}
                                {item.m.direction === "out" && (
                                    <>
                                        {" "}
                                        {item.m.status === "failed"
                                            ? <span className="is-failed" title={item.m.error || ""}>Failed</span>
                                            : item.m.read_at ? <span className="is-read">✓✓</span>
                                                : item.m.delivered_at ? "✓✓" : "✓"}
                                        {item.m.sent_by && ` · ${item.m.sent_by}`}
                                    </>
                                )}
                            </div>
                        </div>
                    </div>
                ))}
                {!timeline.length && <div className="wd-empty">Loading conversation…</div>}
                <div ref={bottomRef} />
            </div>

            <div className={`wd-composer ${mode === "note" ? "is-note" : ""}`}>
                <div className="wd-composer-tabs">
                    <button type="button" className={mode === "reply" ? "is-active" : ""} onClick={() => setMode("reply")}>Reply on WhatsApp</button>
                    <button type="button" className={mode === "note" ? "is-active" : ""} onClick={() => setMode("note")}>Internal note</button>
                </div>

                {replyBlocked ? (
                    <div className="wd-composer-blocked">
                        {!canSend
                            ? "Your login can read chats but not send WhatsApp messages."
                            : "The customer hasn't messaged in the last 24 hours, so WhatsApp only allows an approved template. Send one from WhatsApp Center → Send Campaign."}
                    </div>
                ) : (
                    <>
                        <textarea
                            ref={textRef}
                            value={text}
                            onChange={(e) => setText(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
                            rows={3}
                            placeholder={mode === "note"
                                ? "Only your team sees this note (Enter to save)"
                                : `Write to ${firstName(row.name) || "the customer"} (Enter to send, Shift+Enter for a new line)`}
                        />
                        <div className="wd-composer-bar">
                            {mode === "reply" && (
                                <div className="wd-quick-wrap">
                                    <button type="button" className="wd-btn is-ghost is-small" onClick={() => setShowQuick((v) => !v)}>⚡ Quick replies</button>
                                    {showQuick && (
                                        <QuickReplies
                                            items={desk.quick_replies}
                                            isAdmin={!!me?.is_admin}
                                            onPick={insertQuickReply}
                                            onClose={() => setShowQuick(false)}
                                            deskAction={deskAction}
                                        />
                                    )}
                                </div>
                            )}
                            <span className="wd-composer-hint">{mode === "reply" && me ? `Sent as ${me.name}` : ""}</span>
                            <button type="button" className="wd-btn" onClick={send} disabled={sending || !text.trim()}>
                                {sending ? "…" : mode === "note" ? "Save note" : "Send"}
                            </button>
                        </div>
                    </>
                )}
            </div>

            <CustomerPanel row={row} info={info} thread={thread} canSend={canSend} act={act} reloadThread={loadThread} />
        </section>
    );
};

// =====================================================================
// Customer panel
// =====================================================================
const CustomerPanel = ({ row, info, thread, canSend, act, reloadThread }) => {
    const toggleOptout = async () => {
        try {
            await whatsappCenter(thread.opted_out ? "optin" : "optout", { number: row.number });
            reloadThread();
        } catch (error) {
            toast.error(error.message);
        }
    };

    return (
        <aside className="wd-panel">
            {row.waiting && (
                <div className={`wd-panel-timer ${row.late ? "is-late" : ""}`}>
                    <small>Reply time</small>
                    <strong>{formatDue(row.dueMs)}</strong>
                    <span>Customer has been waiting since {formatTime(row.last_at)}</span>
                </div>
            )}
            {row.unanswered && (
                <div className="wd-panel-timer is-closed">
                    <small>Not answered</small>
                    <span>Last message {formatDateTime(row.last_at)}. The 24-hour reply window has closed, so only an approved template can be sent.</span>
                </div>
            )}

            <h4>Customer</h4>
            <dl className="wd-facts">
                <dt>Stage</dt>
                <dd>
                    <select className="wd-select" value={row.stage} onChange={(e) => act("update", { stage: e.target.value }, { stage: e.target.value })}>
                        {STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                    </select>
                </dd>
                <dt>Type</dt>
                <dd>
                    <select className="wd-select" value={row.segment} onChange={(e) => act("update", { segment: e.target.value }, { segment: e.target.value })}>
                        {SEGMENTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                    </select>
                </dd>
                <dt>Owner</dt>
                <dd>{row.assignedName || "Nobody yet"}</dd>
                <dt>Number</dt>
                <dd>{formatNumber(row.number)}</dd>
                <dt>Marketing</dt>
                <dd>
                    {thread.opted_out ? "Opted out" : "Allowed"}
                    {canSend && (
                        <button type="button" className="wd-link" onClick={toggleOptout}>
                            {thread.opted_out ? "Allow" : "Stop"}
                        </button>
                    )}
                </dd>
            </dl>

            <h4>Notes for the team</h4>
            {info.notes.length ? (
                <ul className="wd-notes">
                    {info.notes.map((n) => (
                        <li key={n.id}>
                            <p>{n.note}</p>
                            <small>{n.created_by} · {formatDateTime(n.created_at)}</small>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="wd-muted">No notes yet. Use “Internal note” under the chat to add one.</p>
            )}
        </aside>
    );
};

// =====================================================================
// Inbox tab
// =====================================================================
export default function DeskInbox({ rows, loaded, desk, canSend, activeNumber, onOpen, deskAction, reloadChats }) {
    const [showDetails, setShowDetails] = useState(false);
    const lastActive = useRef(null);

    // Keep the open chat even while a refresh is in flight.
    const found = rows.find((r) => r.number === activeNumber);
    if (found) lastActive.current = found;
    const active = found || (lastActive.current?.number === activeNumber ? lastActive.current : null);

    return (
        <div className={`wd-inbox ${active ? "has-active" : ""} ${showDetails ? "show-details" : ""}`}>
            <ChatList rows={rows} loaded={loaded} activeNumber={activeNumber} onOpen={onOpen} />
            {active ? (
                <Conversation
                    key={active.number}
                    row={active}
                    desk={desk}
                    canSend={canSend}
                    deskAction={deskAction}
                    reloadChats={reloadChats}
                    onBack={() => onOpen("")}
                    onToggleDetails={() => setShowDetails((v) => !v)}
                />
            ) : (
                <section className="wd-convo wd-placeholder">
                    <div>
                        <strong>Pick a conversation</strong>
                        <p>Late and waiting chats are at the top of the list. J and K move between them.</p>
                    </div>
                </section>
            )}
        </div>
    );
}
