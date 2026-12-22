import React, { useEffect, useMemo, useState } from "react";
import { toast } from "react-toastify";
import { collection, getDocs } from "firebase/firestore";
import { db } from "../../components/firebase";
import { whatsappCenter } from "../../api/waCenterApi";
import { numberName } from "../../components/WhatsApp/NumberSwitcher.jsx";

/*
 * Numbers tab (Admin only): the business WhatsApp numbers, and which number
 * each user sends from. Users without a number use the default number.
 * Saved in serverphp/wa_center.php (number_save, number_assign).
 */

const GREEN = "#075e54";
const card = { background: "#fff", border: "1px solid #e3e3e3", borderRadius: "10px", padding: "16px" };
const input = { width: "100%", boxSizing: "border-box", padding: "8px 10px", border: "1px solid #ccc", borderRadius: "6px", fontSize: "14px", background: "#fff" };
const label = { display: "block", fontWeight: 700, fontSize: "13px", margin: "10px 0 4px" };
const btn = (primary = true, disabled = false) => ({
    padding: "8px 14px", borderRadius: "6px", fontWeight: 700, cursor: disabled ? "not-allowed" : "pointer",
    border: primary ? "none" : `1px solid ${GREEN}`, background: disabled ? "#aaa" : primary ? GREEN : "#fff",
    color: primary ? "#fff" : GREEN,
});
const th = { padding: "8px", background: GREEN, color: "#fff", textAlign: "left", fontSize: "12px", whiteSpace: "nowrap" };
const td = { padding: "7px 8px", borderBottom: "1px solid #eee", fontSize: "13px", verticalAlign: "middle" };

const EMPTY_FORM = { id: 0, label: "", phone_number_id: "", business_account_id: "", is_default: false, active: true };

const userName = (u) => `${u.firstName || ""} ${u.lastName || ""}`.trim() || u.email || u.id;

export default function NumbersTab({ numbersState }) {
    const { numbers, info, reload } = numbersState;
    const [form, setForm] = useState(null);
    const [saving, setSaving] = useState(false);
    const [users, setUsers] = useState([]);
    const [usersError, setUsersError] = useState("");
    const [search, setSearch] = useState("");
    const [busyUid, setBusyUid] = useState("");

    useEffect(() => {
        getDocs(collection(db, "Users"))
            .then((snapshot) => {
                const list = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
                list.sort((a, b) => userName(a).localeCompare(userName(b)));
                setUsers(list);
            })
            .catch((error) => setUsersError(error.message));
    }, []);

    const assignments = useMemo(
        () => Object.fromEntries((info?.assignments || []).map((a) => [a.uid, a])),
        [info]
    );
    const defaultNumber = numbers.find((n) => n.is_default);

    const save = async () => {
        setSaving(true);
        try {
            const result = await whatsappCenter("number_save", form);
            toast.success(`Saved: ${result.display_number || form.label}${result.verified_name ? ` (${result.verified_name})` : ""}`);
            setForm(null);
            await reload();
        } catch (error) {
            toast.error(error.message);
        } finally {
            setSaving(false);
        }
    };

    const assign = async (user, numberId) => {
        setBusyUid(user.id);
        try {
            await whatsappCenter("number_assign", {
                uid: user.id,
                user_name: userName(user),
                assign_number_id: Number(numberId) || 0,
            });
            await reload();
            toast.success(`${userName(user)}: ${numberId ? numberName(numbers.find((n) => String(n.id) === String(numberId))) : "default number"}`);
        } catch (error) {
            toast.error(error.message);
        } finally {
            setBusyUid("");
        }
    };

    const q = search.trim().toLowerCase();
    const visibleUsers = users.filter((u) =>
        !q || `${userName(u)} ${u.email || ""} ${u.designation || ""} ${u.role || ""}`.toLowerCase().includes(q)
    );
    const countFor = (id) => Object.values(assignments).filter((a) => a.number_id === id).length;

    return (
        <div style={{ display: "grid", gap: "14px" }}>
            <div style={card}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                    <div>
                        <h3 style={{ margin: 0, color: GREEN }}>Business WhatsApp numbers</h3>
                        <div style={{ fontSize: "12px", color: "#666", marginTop: "4px" }}>
                            Find the IDs in developers.facebook.com → your app → WhatsApp → API Setup (choose the number in "From").
                            All numbers use the access token in wa_center_config.php.
                        </div>
                    </div>
                    <button type="button" style={btn()} onClick={() => setForm({ ...EMPTY_FORM })}>+ Add number</button>
                </div>

                <div style={{ overflowX: "auto", marginTop: "12px" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                        <thead>
                            <tr>
                                <th style={th}>Name</th>
                                <th style={th}>Number</th>
                                <th style={th}>Verified name</th>
                                <th style={th}>Phone number ID</th>
                                <th style={th}>WhatsApp account ID</th>
                                <th style={th}>Users</th>
                                <th style={th}>Status</th>
                                <th style={th}></th>
                            </tr>
                        </thead>
                        <tbody>
                            {numbers.map((n) => (
                                <tr key={n.id}>
                                    <td style={td}><strong>{n.label}</strong>{n.is_default && <span style={{ marginLeft: "6px", fontSize: "11px", background: "#25D366", color: "#fff", borderRadius: "8px", padding: "1px 7px" }}>default</span>}</td>
                                    <td style={td}>{n.display_number || "—"}</td>
                                    <td style={td}>{n.verified_name || "—"}</td>
                                    <td style={{ ...td, fontFamily: "monospace", fontSize: "12px" }}>{n.phone_number_id}</td>
                                    <td style={{ ...td, fontFamily: "monospace", fontSize: "12px" }}>{n.business_account_id || "—"}</td>
                                    <td style={td}>{countFor(n.id)}{n.is_default ? " + unassigned" : ""}</td>
                                    <td style={td}>{n.active ? <span style={{ color: "#198754", fontWeight: 700 }}>On</span> : <span style={{ color: "#dc3545", fontWeight: 700 }}>Off</span>}</td>
                                    <td style={td}>
                                        <button type="button" style={btn(false)} onClick={() => setForm({
                                            id: n.id, label: n.label, phone_number_id: n.phone_number_id,
                                            business_account_id: n.business_account_id || "", is_default: n.is_default, active: n.active,
                                        })}>Edit</button>
                                    </td>
                                </tr>
                            ))}
                            {!numbers.length && (
                                <tr><td style={td} colSpan={8}>No numbers yet. Add your first number; it becomes the default.</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>

                {form && (
                    <div style={{ marginTop: "14px", padding: "14px", border: "1px solid #b7e0d8", borderRadius: "8px", background: "#f5fbfa" }}>
                        <strong>{form.id ? "Edit number" : "Add number"}</strong>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "0 12px" }}>
                            <div>
                                <label style={label}>Name (shown to staff)</label>
                                <input style={input} value={form.label} maxLength={100} placeholder="e.g. Solar Marketing" onChange={(e) => setForm({ ...form, label: e.target.value })} />
                            </div>
                            <div>
                                <label style={label}>Phone number ID</label>
                                <input style={input} value={form.phone_number_id} inputMode="numeric" placeholder="e.g. 1377646065431413" onChange={(e) => setForm({ ...form, phone_number_id: e.target.value.replace(/\D/g, "") })} />
                            </div>
                            <div>
                                <label style={label}>WhatsApp Business Account ID</label>
                                <input style={input} value={form.business_account_id} inputMode="numeric" placeholder="e.g. 1854394955566869" onChange={(e) => setForm({ ...form, business_account_id: e.target.value.replace(/\D/g, "") })} />
                            </div>
                        </div>
                        <div style={{ display: "flex", gap: "18px", flexWrap: "wrap", marginTop: "10px", fontSize: "13px" }}>
                            <label style={{ display: "inline-flex", gap: "6px", alignItems: "center" }}>
                                <input type="checkbox" checked={form.is_default} onChange={(e) => setForm({ ...form, is_default: e.target.checked })} />
                                Default number (password links, alerts, users without a number)
                            </label>
                            <label style={{ display: "inline-flex", gap: "6px", alignItems: "center" }}>
                                <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
                                On (can send)
                            </label>
                        </div>
                        <div style={{ display: "flex", gap: "8px", marginTop: "12px" }}>
                            <button type="button" style={btn(true, saving)} disabled={saving} onClick={save}>{saving ? "Checking with Meta..." : "Save"}</button>
                            <button type="button" style={btn(false)} onClick={() => setForm(null)}>Cancel</button>
                        </div>
                        <div style={{ fontSize: "12px", color: "#666", marginTop: "8px" }}>
                            After adding a number from another WhatsApp account, choose it at the top and press <strong>Check setup → Connect webhook</strong>, so its replies reach the Inbox.
                        </div>
                    </div>
                )}
            </div>

            <div style={card}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                    <div>
                        <h3 style={{ margin: 0, color: GREEN }}>Who sends from which number</h3>
                        <div style={{ fontSize: "12px", color: "#666", marginTop: "4px" }}>
                            A user sends from their number on every page (Solar, WhatsApp Center, Sales Desk) and sees only that number's
                            messages and inbox. Users without a number use {defaultNumber ? <strong>{numberName(defaultNumber)}</strong> : "the default number"}.
                            Page access still decides which pages they can open.
                        </div>
                    </div>
                    <input style={{ ...input, width: "260px" }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search user" />
                </div>

                {usersError && <div style={{ color: "#dc3545", marginTop: "10px", fontSize: "13px" }}>Could not load users: {usersError}</div>}

                <div style={{ overflowX: "auto", marginTop: "12px", maxHeight: "60vh", overflowY: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                        <thead>
                            <tr>
                                <th style={th}>User</th>
                                <th style={th}>Email</th>
                                <th style={th}>Role</th>
                                <th style={th}>WhatsApp number</th>
                            </tr>
                        </thead>
                        <tbody>
                            {visibleUsers.map((u) => {
                                const current = assignments[u.id];
                                return (
                                    <tr key={u.id}>
                                        <td style={td}><strong>{userName(u)}</strong>{u.designation ? <div style={{ fontSize: "11px", color: "#888" }}>{u.designation}</div> : null}</td>
                                        <td style={td}>{u.email || ""}</td>
                                        <td style={td}>{u.role || ""}</td>
                                        <td style={td}>
                                            <select
                                                value={current ? String(current.number_id) : ""}
                                                disabled={busyUid === u.id}
                                                onChange={(e) => assign(u, e.target.value)}
                                                style={{ ...input, width: "auto", minWidth: "220px", padding: "5px 8px" }}
                                            >
                                                <option value="">Default ({defaultNumber ? defaultNumber.label : "none"})</option>
                                                {numbers.filter((n) => n.active || String(n.id) === String(current?.number_id)).map((n) => (
                                                    <option key={n.id} value={String(n.id)}>{numberName(n)}</option>
                                                ))}
                                            </select>
                                        </td>
                                    </tr>
                                );
                            })}
                            {!visibleUsers.length && !usersError && (
                                <tr><td style={td} colSpan={4}>{users.length ? "No user matches." : "Loading users..."}</td></tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}
