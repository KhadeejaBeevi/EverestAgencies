import React, { useMemo, useState } from "react";
import { toast } from "react-toastify";
import { Check, LogOut, Pencil, Search, ShieldCheck, UserMinus, UserPlus, Users, X } from "lucide-react";
import {
  MAX_GROUP_SIZE,
  addGroupMembers,
  createGroup,
  leaveGroup,
  removeGroupMember,
  renameGroup,
  setGroupAdmin,
  userInitials,
  userName,
} from "./chatApi";

export function Avatar({ user, size = 40 }) {
  return (
    <div className="ichat-avatar" style={{ width: size, height: size, fontSize: size * 0.38 }}>
      {user?.photo ? <img src={user.photo} alt="" /> : userInitials(user)}
    </div>
  );
}

export function GroupAvatar({ size = 40 }) {
  return (
    <div className="ichat-avatar ichat-avatar-group" style={{ width: size, height: size }}>
      <Users size={size * 0.5} />
    </div>
  );
}

const matches = (u, q) =>
  !q ||
  userName(u).toLowerCase().includes(q) ||
  String(u.designation || "").toLowerCase().includes(q);

// Searchable staff list with checkboxes
function MemberPicker({ users, exclude = [], selected, setSelected }) {
  const [search, setSearch] = useState("");
  const q = search.trim().toLowerCase();

  const list = useMemo(
    () =>
      Object.values(users)
        .filter((u) => !exclude.includes(u.id) && matches(u, q))
        .sort((a, b) => userName(a).localeCompare(userName(b))),
    [users, exclude, q]
  );

  const toggle = (id) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <>
      {selected.length > 0 && (
        <div className="ichat-chips">
          {selected.map((id) => (
            <button type="button" key={id} className="ichat-chip" onClick={() => toggle(id)}>
              {userName(users[id])} <X size={12} />
            </button>
          ))}
        </div>
      )}

      <div className="ichat-search ichat-search-dialog">
        <Search size={16} />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search staff" />
      </div>

      <div className="ichat-pick-list">
        {list.map((u) => {
          const on = selected.includes(u.id);
          return (
            <button type="button" key={u.id} className="ichat-pick-row" onClick={() => toggle(u.id)}>
              <Avatar user={u} size={38} />
              <div className="ichat-pick-info">
                <span className="ichat-item-name">{userName(u)}</span>
                <span className="ichat-item-preview">{u.designation || u.email || ""}</span>
              </div>
              <span className={`ichat-check ${on ? "ichat-check-on" : ""}`}>{on && <Check size={14} />}</span>
            </button>
          );
        })}
        {list.length === 0 && <div className="ichat-empty">No staff found</div>}
      </div>
    </>
  );
}

// ---------- New group ----------
export function CreateGroupDialog({ me, users, onClose, onCreated }) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);

  const canCreate = name.trim() && selected.length > 0 && !busy;

  const create = async () => {
    if (!canCreate) return;
    if (selected.length + 1 > MAX_GROUP_SIZE) {
      toast.error(`A group can have at most ${MAX_GROUP_SIZE} members`);
      return;
    }
    setBusy(true);
    try {
      const id = await createGroup({ me, name: name.trim(), members: selected, users });
      onCreated(id);
    } catch (err) {
      console.error(err);
      toast.error(`Could not create the group: ${err.message}`);
      setBusy(false);
    }
  };

  return (
    <div className="ichat-modal-backdrop" onClick={onClose}>
      <div className="ichat-modal ichat-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="ichat-modal-head">
          <h4>New group</h4>
          <button type="button" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <input
          className="ichat-text-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Group name (e.g. Sales Team)"
          maxLength={60}
          autoFocus
        />

        <div className="ichat-modal-label">Add members ({selected.length} selected)</div>
        <MemberPicker users={users} exclude={[me]} selected={selected} setSelected={setSelected} />

        <div className="ichat-modal-footer">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="ichat-btn-primary" disabled={!canCreate} onClick={create}>
            {busy ? "Creating…" : "Create group"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- Group info ----------
export function GroupInfoDialog({ me, chat, users, onClose, onLeft }) {
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(chat.name || "");
  const [adding, setAdding] = useState(false);
  const [toAdd, setToAdd] = useState([]);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [busy, setBusy] = useState(false);

  const admins = chat.admins || [];
  const amAdmin = admins.includes(me);

  const run = async (fn, okMsg) => {
    setBusy(true);
    try {
      await fn();
      if (okMsg) toast.success(okMsg, { autoClose: 1500 });
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err.message || "Something went wrong");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const members = [...chat.participants].sort((a, b) => {
    if (a === me) return -1;
    if (b === me) return 1;
    const adminDiff = Number(admins.includes(b)) - Number(admins.includes(a));
    return adminDiff || userName(users[a]).localeCompare(userName(users[b]));
  });

  if (adding) {
    return (
      <div className="ichat-modal-backdrop" onClick={() => setAdding(false)}>
        <div className="ichat-modal ichat-modal-wide" onClick={(e) => e.stopPropagation()}>
          <div className="ichat-modal-head">
            <h4>Add members</h4>
            <button type="button" onClick={() => setAdding(false)} aria-label="Close">
              <X size={18} />
            </button>
          </div>
          <MemberPicker users={users} exclude={chat.participants} selected={toAdd} setSelected={setToAdd} />
          <div className="ichat-modal-footer">
            <button type="button" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="ichat-btn-primary"
              disabled={!toAdd.length || busy}
              onClick={async () => {
                if (chat.participants.length + toAdd.length > MAX_GROUP_SIZE) {
                  toast.error(`A group can have at most ${MAX_GROUP_SIZE} members`);
                  return;
                }
                if (await run(() => addGroupMembers({ me, chat, members: toAdd, users }), "Members added")) {
                  setToAdd([]);
                  setAdding(false);
                }
              }}
            >
              Add {toAdd.length || ""}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="ichat-modal-backdrop" onClick={onClose}>
      <div className="ichat-modal ichat-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="ichat-modal-head">
          <h4>Group info</h4>
          <button type="button" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="ichat-group-top">
          <GroupAvatar size={72} />
          {renaming ? (
            <div className="ichat-rename">
              <input
                className="ichat-text-input"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                maxLength={60}
                autoFocus
              />
              <button
                type="button"
                className="ichat-btn-primary"
                disabled={!newName.trim() || busy}
                onClick={async () => {
                  const n = newName.trim();
                  if (n === chat.name) return setRenaming(false);
                  if (await run(() => renameGroup({ me, chat, name: n, users }))) setRenaming(false);
                }}
              >
                Save
              </button>
            </div>
          ) : (
            <div className="ichat-group-name">
              <span>{chat.name}</span>
              {amAdmin && (
                <button type="button" onClick={() => setRenaming(true)} aria-label="Rename group">
                  <Pencil size={16} />
                </button>
              )}
            </div>
          )}
          <span className="ichat-head-sub">Group · {chat.participants.length} members</span>
        </div>

        {amAdmin && (
          <button type="button" className="ichat-group-action" onClick={() => setAdding(true)}>
            <UserPlus size={18} /> Add members
          </button>
        )}

        <div className="ichat-pick-list ichat-member-list">
          {members.map((uid) => {
            const u = users[uid];
            const isAdmin = admins.includes(uid);
            return (
              <div key={uid} className="ichat-pick-row">
                <Avatar user={u} size={38} />
                <div className="ichat-pick-info">
                  <span className="ichat-item-name">{uid === me ? "You" : userName(u)}</span>
                  <span className="ichat-item-preview">{u?.designation || ""}</span>
                </div>
                {isAdmin && <span className="ichat-admin-tag">Group admin</span>}
                {amAdmin && uid !== me && (
                  <div className="ichat-member-actions">
                    <button
                      type="button"
                      title={isAdmin ? "Dismiss as admin" : "Make group admin"}
                      disabled={busy}
                      onClick={() => run(() => setGroupAdmin({ me, chat, member: uid, makeAdmin: !isAdmin, users }))}
                    >
                      <ShieldCheck size={16} />
                    </button>
                    <button
                      type="button"
                      title="Remove from group"
                      className="ichat-danger-icon"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Remove ${userName(u)} from "${chat.name}"?`)) {
                          run(() => removeGroupMember({ me, chat, member: uid, users }));
                        }
                      }}
                    >
                      <UserMinus size={16} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {confirmLeave ? (
          <div className="ichat-leave-confirm">
            <span>Leave "{chat.name}"? You will no longer see this group.</span>
            <div>
              <button type="button" onClick={() => setConfirmLeave(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="ichat-btn-danger"
                disabled={busy}
                onClick={async () => {
                  if (await run(() => leaveGroup({ me, chat, users }))) onLeft();
                }}
              >
                Leave
              </button>
            </div>
          </div>
        ) : (
          <button type="button" className="ichat-group-action ichat-group-leave" onClick={() => setConfirmLeave(true)}>
            <LogOut size={18} /> Leave group
          </button>
        )}
      </div>
    </div>
  );
}
