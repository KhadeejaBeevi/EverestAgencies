import React, { useEffect, useRef, useState } from "react";

/*
 * Pop-up list of saved replies under the chat box. Clicking one puts it in
 * the box (with {name} replaced by the customer's first name) to edit
 * before sending. Admin can add, change and delete them here.
 */
export default function QuickReplies({ items, isAdmin, onPick, onClose, deskAction }) {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(null);
    const [saving, setSaving] = useState(false);
    const boxRef = useRef(null);

    useEffect(() => {
        const onDown = (e) => {
            if (boxRef.current && !boxRef.current.contains(e.target)) onClose();
        };
        const onKey = (e) => { if (e.key === "Escape") onClose(); };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
        };
    }, [onClose]);

    const save = async () => {
        if (!draft?.title.trim() || !draft?.body.trim()) return;
        setSaving(true);
        try {
            await deskAction("quick_reply_save", draft);
            setDraft(null);
        } catch {
            // deskAction already showed the error.
        } finally {
            setSaving(false);
        }
    };

    const remove = async (item) => {
        if (!window.confirm(`Delete the quick reply "${item.title}"?`)) return;
        try {
            await deskAction("quick_reply_delete", { id: item.id });
        } catch {
            // deskAction already showed the error.
        }
    };

    return (
        <div className="wd-quick" ref={boxRef} role="dialog" aria-label="Quick replies">
            <div className="wd-quick-head">
                <strong>Quick replies</strong>
                {isAdmin && (
                    <button type="button" className="wd-link" onClick={() => { setEditing((v) => !v); setDraft(null); }}>
                        {editing ? "Done" : "Edit"}
                    </button>
                )}
            </div>

            {draft ? (
                <div className="wd-quick-form">
                    <input
                        className="wd-input"
                        value={draft.title}
                        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                        placeholder="Short title, e.g. Price list"
                        maxLength={100}
                    />
                    <textarea
                        className="wd-input"
                        rows={4}
                        value={draft.body}
                        onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                        placeholder="Message. {name} becomes the customer's first name."
                    />
                    <div className="wd-row-end">
                        <button type="button" className="wd-btn is-ghost is-small" onClick={() => setDraft(null)}>Cancel</button>
                        <button type="button" className="wd-btn is-small" onClick={save} disabled={saving}>{saving ? "…" : "Save"}</button>
                    </div>
                </div>
            ) : (
                <ul className="wd-quick-list">
                    {items.map((item) => (
                        <li key={item.id}>
                            <button type="button" onClick={() => (editing ? setDraft({ ...item }) : onPick(item.body))}>
                                <strong>{item.title}</strong>
                                <span>{item.body}</span>
                            </button>
                            {editing && (
                                <button type="button" className="wd-link is-danger" onClick={() => remove(item)}>Delete</button>
                            )}
                        </li>
                    ))}
                    {!items.length && (
                        <li className="wd-muted">{isAdmin ? "No quick replies yet. Click Edit to add one." : "No quick replies yet. Ask an Admin to add some."}</li>
                    )}
                </ul>
            )}

            {editing && !draft && (
                <button type="button" className="wd-btn is-ghost is-small wd-quick-add" onClick={() => setDraft({ title: "", body: "", sort_order: items.length })}>
                    + Add quick reply
                </button>
            )}
        </div>
    );
}
