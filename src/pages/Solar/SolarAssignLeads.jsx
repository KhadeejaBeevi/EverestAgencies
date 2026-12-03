// Admin popup: split Solar leads between members.
//
// 1. Contacted leads can all be given to one member (the person who already
//    called them).
// 2. The rest are split between the chosen members by:
//    equal count, district, A–Z range or custom numbers.
// Or, in "Move a person's leads" mode (someone left the job):
//    every lead of one person goes to another member, or is shared
//    equally between several members.
// Or, in "Give leads to a new person" mode: some leads are taken from the
//    people who have them now and given to a new member (Balance makes
//    everyone end up with about the same number).
// Nothing is saved until Admin checks the preview and presses Apply.

import React, { useEffect, useMemo, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import { db } from "../../components/firebase";
import { apiFetch } from "../../api/apiClient";

const API_BASE = "/serverphp/";

const MODAL_OVERLAY =
  "fixed inset-0 bg-black/50 z-[100000] flex justify-center items-center p-4";

// "#" holds names that do not start with a letter (numbers, symbols).
const LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")];

const isContactedLead = (lead) =>
  String(lead?.lead_type || "").startsWith("Contacted");

// Lead Type "New Lead": a new lead nobody has called yet (not Old Lead).
const isNewLead = (lead) => String(lead?.lead_type || "") === "New Lead";

const letterOf = (lead) => {
  const c = String(lead.company_name || "").trim().charAt(0).toUpperCase();
  return c >= "A" && c <= "Z" ? c : "#";
};

const byName = (a, b) =>
  String(a.company_name || "").localeCompare(String(b.company_name || ""));

const userName = (u) =>
  [u.firstName, u.lastName].filter(Boolean).join(" ").trim() ||
  u.name ||
  u.email ||
  u.id;

const METHODS = [
  { key: "equal", label: "Equal count" },
  { key: "district", label: "By district" },
  { key: "az", label: "By A–Z range" },
  { key: "custom", label: "Custom numbers" },
];

const TRANSFER_WHICH = [
  { key: "all", label: "All their leads" },
  { key: "not_contacted", label: "Only not contacted" },
  { key: "contacted", label: "Only contacted" },
];

const SolarAssignLeads = ({ leads, shownLeads, getDistrict, onClose, onSaved }) => {
  // "split" = share leads between members, "transfer" = move one person's leads
  const [mode, setMode] = useState("split");
  const [fromUid, setFromUid] = useState("");
  const [transferWhich, setTransferWhich] = useState("all");
  // "share" mode: new person + the people leads are taken from + how many each
  const [shareTo, setShareTo] = useState("");
  const [shareFrom, setShareFrom] = useState([]);
  const [shareWhich, setShareWhich] = useState("not_contacted");
  const [shareCounts, setShareCounts] = useState({});
  const [users, setUsers] = useState([]);
  const [usersError, setUsersError] = useState("");
  const [memberIds, setMemberIds] = useState([]);
  const [contactedTo, setContactedTo] = useState("");
  const [scope, setScope] = useState("unassigned_new");
  const [method, setMethod] = useState("equal");
  const [districtOwner, setDistrictOwner] = useState({});
  const [azEnds, setAzEnds] = useState([]); // last letter index for each member but the last
  const [customCounts, setCustomCounts] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getDocs(collection(db, "Users"))
      .then((snap) =>
        setUsers(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .map((u) => ({ ...u, displayName: userName(u) }))
            .sort((a, b) => a.displayName.localeCompare(b.displayName))
        )
      )
      .catch((error) => {
        console.error("Could not load users:", error);
        setUsersError("Could not load the user list.");
      });
  }, []);

  const nameOf = (uid) => users.find((u) => u.id === uid)?.displayName || "";

  // Chosen members, in the order shown in the list.
  const members = users.filter((u) => memberIds.includes(u.id));

  const contactedLeads = leads.filter(isContactedLead);

  // ---------- move a person's leads ----------

  // People who have leads now (also people no longer in the user list): [uid, name, count]
  const owners = useMemo(() => {
    const map = {};
    leads.forEach((l) => {
      if (!l.assigned_uid) return;
      const row = (map[l.assigned_uid] ||= { uid: l.assigned_uid, name: "", count: 0 });
      row.count++;
      row.name ||= l.assigned_name || "";
    });
    return Object.values(map)
      .map((o) => ({ ...o, name: nameOf(o.uid) || o.name || o.uid, left: !users.some((u) => u.id === o.uid) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leads, users]);

  const transferLeads = useMemo(() => {
    if (!fromUid) return [];
    return leads
      .filter((l) => l.assigned_uid === fromUid)
      .filter((l) =>
        transferWhich === "all" ? true : transferWhich === "contacted" ? isContactedLead(l) : !isContactedLead(l)
      )
      .sort(byName);
  }, [leads, fromUid, transferWhich]);

  // Members who receive them (never the person they come from)
  const transferTargets = members.filter((m) => m.id !== fromUid);

  // ---------- give leads to a new person ----------

  const leadsOf = (uid) => leads.filter((l) => l.assigned_uid === uid);

  // Leads of a person that may be given away, A–Z
  const shareable = (uid) =>
    leadsOf(uid)
      .filter((l) =>
        shareWhich === "all" ? true : shareWhich === "contacted" ? isContactedLead(l) : !isContactedLead(l)
      )
      .sort(byName);

  // Picks n leads spread over the whole A–Z list (not just the first names)
  const spreadPick = (list, n) => {
    if (n <= 0) return [];
    if (n >= list.length) return list;
    const step = list.length / n;
    return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
  };

  const shareSources = owners.filter((o) => o.uid !== shareTo);

  // Balance: everyone (new person included) ends with about the same total
  const balanceShare = () => {
    const from = shareFrom.filter((uid) => uid !== shareTo);
    if (!shareTo || from.length === 0) return setShareCounts({});
    const total = from.reduce((sum, uid) => sum + leadsOf(uid).length, 0) + leadsOf(shareTo).length;
    const target = Math.floor(total / (from.length + 1));
    setShareCounts(
      Object.fromEntries(
        from.map((uid) => [uid, Math.max(0, Math.min(shareable(uid).length, leadsOf(uid).length - target))])
      )
    );
  };

  useEffect(() => {
    if (mode === "share") balanceShare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, shareTo, shareFrom.join(","), shareWhich]);

  const shareTotal = shareFrom
    .filter((uid) => uid !== shareTo)
    .reduce((sum, uid) => sum + (parseInt(shareCounts[uid], 10) || 0), 0);

  // Leads to split.
  const scopes = useMemo(() => {
    const notContacted = leads.filter((l) => !isContactedLead(l));
    const newLeads = leads.filter(isNewLead);
    return {
      unassigned_new: {
        label: "Not contacted & not assigned yet",
        list: notContacted.filter((l) => !l.assigned_uid),
      },
      // Lead Type "New Lead" only (no Old Leads, no contacted leads).
      new_unassigned: {
        label: "New leads only – not assigned yet",
        list: newLeads.filter((l) => !l.assigned_uid),
      },
      new_all: {
        label: "New leads only – all (re-split everyone's)",
        list: newLeads,
      },
      not_contacted: {
        label: "All not contacted (re-split everyone's)",
        list: notContacted,
      },
      unassigned: {
        label: "All not assigned yet (contacted too)",
        list: leads.filter((l) => !l.assigned_uid),
      },
      shown: {
        label: "Leads shown in the list now (current filters)",
        list: shownLeads,
      },
    };
  }, [leads, shownLeads]);

  const pool = useMemo(() => {
    let list = scopes[scope].list;
    // Contacted leads given to one person are not split again.
    if (contactedTo) list = list.filter((l) => !isContactedLead(l));
    return [...list].sort(byName);
  }, [scopes, scope, contactedTo]);

  // ---------- per-method helpers ----------

  const districtCounts = useMemo(() => {
    const counts = {};
    pool.forEach((l) => {
      const d = getDistrict(l.address) || "Others";
      counts[d] = (counts[d] || 0) + 1;
    });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]);
  }, [pool, getDistrict]);

  const letterCounts = useMemo(() => {
    const counts = Object.fromEntries(LETTERS.map((l) => [l, 0]));
    pool.forEach((l) => counts[letterOf(l)]++);
    return counts;
  }, [pool]);

  // Biggest district first, each to the member with the fewest leads so far.
  const autoDistricts = () => {
    const load = Object.fromEntries(members.map((m) => [m.id, 0]));
    const owner = {};
    districtCounts.forEach(([district, count]) => {
      const next = members.reduce((a, b) => (load[b.id] < load[a.id] ? b : a));
      owner[district] = next.id;
      load[next.id] += count;
    });
    setDistrictOwner(owner);
  };

  // Cut A–Z where each member gets about the same number of leads.
  const autoAz = () => {
    const k = members.length;
    if (k < 2) return setAzEnds([]);
    const target = pool.length / k;
    const ends = [];
    let running = 0;
    LETTERS.forEach((letter, i) => {
      running += letterCounts[letter];
      if (ends.length < k - 1 && running >= target * (ends.length + 1)) {
        ends.push(i);
      }
    });
    while (ends.length < k - 1) ends.push(LETTERS.length - 1);
    setAzEnds(ends);
  };

  const fillEqual = () => {
    const k = members.length || 1;
    const base = Math.floor(pool.length / k);
    const extra = pool.length % k;
    setCustomCounts(
      Object.fromEntries(members.map((m, i) => [m.id, base + (i < extra ? 1 : 0)]))
    );
  };

  // Fresh defaults whenever the members or the leads change.
  useEffect(() => {
    autoAz();
    fillEqual();
    setDistrictOwner({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberIds.join(","), pool.length]);

  // Member index that owns letter i for the A–Z method.
  const azOwnerIndex = (i) => {
    const idx = azEnds.findIndex((end) => i <= end);
    return idx === -1 ? members.length - 1 : idx;
  };

  const customTotal = members.reduce(
    (sum, m) => sum + (parseInt(customCounts[m.id], 10) || 0),
    0
  );

  // ---------- the plan: lead id -> member ----------

  const plan = (() => {
    const result = new Map();

    if (mode === "share") {
      if (shareTo) {
        shareFrom
          .filter((uid) => uid !== shareTo)
          .forEach((uid) => {
            const list = shareable(uid);
            const n = Math.min(list.length, Math.max(0, parseInt(shareCounts[uid], 10) || 0));
            spreadPick(list, n).forEach((l) => result.set(String(l.id), shareTo));
          });
      }
      return result;
    }

    if (mode === "transfer") {
      if (transferTargets.length > 0) {
        transferLeads.forEach((l, i) =>
          result.set(String(l.id), transferTargets[i % transferTargets.length].id)
        );
      }
      return result;
    }

    if (contactedTo) {
      contactedLeads.forEach((l) => result.set(String(l.id), contactedTo));
    }

    if (members.length > 0) {
      if (method === "equal") {
        pool.forEach((l, i) => result.set(String(l.id), members[i % members.length].id));
      } else if (method === "district") {
        pool.forEach((l) => {
          const uid = districtOwner[getDistrict(l.address) || "Others"];
          if (uid) result.set(String(l.id), uid);
        });
      } else if (method === "az") {
        pool.forEach((l) => {
          const m = members[azOwnerIndex(LETTERS.indexOf(letterOf(l)))];
          if (m) result.set(String(l.id), m.id);
        });
      } else if (method === "custom" && customTotal <= pool.length) {
        // Mixed order: each lead goes to the member furthest behind their number.
        const targets = members.map((m) => parseInt(customCounts[m.id], 10) || 0);
        const given = members.map(() => 0);
        for (const l of pool) {
          let best = -1;
          targets.forEach((t, i) => {
            if (given[i] >= t) return;
            if (best === -1 || given[i] / t < given[best] / targets[best]) best = i;
          });
          if (best === -1) break;
          given[best]++;
          result.set(String(l.id), members[best].id);
        }
      }
    }

    return result;
  })();

  // Only rows whose member actually changes are sent.
  const changes = leads.filter((l) => {
    const uid = plan.get(String(l.id));
    return uid !== undefined && uid !== (l.assigned_uid || "");
  });

  // Totals per member after Apply.
  const preview = (() => {
    const after = {};
    let unassigned = 0;
    leads.forEach((l) => {
      const uid = plan.get(String(l.id)) ?? (l.assigned_uid || "");
      if (uid) after[uid] = (after[uid] || 0) + 1;
      else unassigned++;
    });
    const gained = {};
    changes.forEach((l) => {
      const uid = plan.get(String(l.id));
      gained[uid] = (gained[uid] || 0) + 1;
    });
    const uids = [
      ...new Set(
        [...Object.keys(after), ...memberIds, mode === "split" ? contactedTo : "", mode === "transfer" ? fromUid : "", mode === "share" ? shareTo : ""].filter(Boolean)
      ),
    ];
    return {
      rows: uids
        .map((uid) => ({
          uid,
          name:
            nameOf(uid) ||
            leads.find((l) => l.assigned_uid === uid)?.assigned_name ||
            uid,
          total: after[uid] || 0,
          gained: gained[uid] || 0,
        }))
        .sort((a, b) => b.total - a.total),
      unassigned,
    };
  })();

  const apply = async () => {
    if (changes.length === 0) return;
    if (!window.confirm(`Change the assigned member of ${changes.length} leads?`)) return;

    setSaving(true);
    const assignments = changes.map((l) => {
      const uid = plan.get(String(l.id));
      return { id: l.id, uid, name: nameOf(uid) };
    });
    const fromName = owners.find((o) => o.uid === fromUid)?.name || "";

    try {
      const res = await apiFetch(`${API_BASE}solar_lead_assign.php`, {
        method: "POST",
        body: JSON.stringify({ assignments }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.message || "Save failed");

      onSaved(assignments);
      alert(
        mode === "transfer"
          ? `${assignments.length} leads moved from ${fromName}.`
          : mode === "share"
          ? `${assignments.length} leads given to ${nameOf(shareTo)}.`
          : `${assignments.length} leads assigned.`
      );
      onClose();
    } catch (error) {
      alert(`Could not assign leads: ${error.message}`);
    } finally {
      setSaving(false);
    }
  };

  const toggleMember = (uid) =>
    setMemberIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );

  const memberSelect = (value, onChange, emptyLabel) => (
    <select
      value={value || ""}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 border border-gray-300 rounded-lg px-2 text-sm w-full"
    >
      <option value="">{emptyLabel}</option>
      {members.map((m) => (
        <option key={m.id} value={m.id}>
          {m.displayName}
        </option>
      ))}
    </select>
  );

  const box = "bg-gray-50 border border-gray-200 rounded-2xl p-4 mb-4";
  const stepTitle = "font-bold text-gray-800 mb-2";

  return (
    <div className={MODAL_OVERLAY}>
      <div className="bg-white w-full h-full sm:h-auto sm:max-h-[calc(100vh-2rem)] sm:max-w-4xl rounded-none sm:rounded-3xl shadow-2xl p-4 sm:p-6 overflow-y-auto">
        <div className="sticky -top-4 sm:-top-6 z-10 bg-white -mt-4 sm:-mt-6 pt-4 sm:pt-6 pb-3 mb-2 flex justify-between items-center">
          <h2 className="text-2xl font-bold text-teal-700">👥 Assign Leads</h2>
          <button onClick={onClose} className="text-red-500 text-3xl font-bold">
            ×
          </button>
        </div>

        {/* What to do */}
        <div className="flex flex-wrap gap-2 mb-4">
          {[
            ["split", "Split leads between members"],
            ["transfer", "Move a person's leads (left the job)"],
            ["share", "Give leads to a new person"],
          ].map(([key, label]) => (
            <button
              key={key}
              onClick={() => setMode(key)}
              className={`px-4 py-2 rounded-xl text-sm font-semibold border ${
                mode === key
                  ? "bg-teal-600 text-white border-teal-600"
                  : "bg-white text-gray-700 border-gray-300 hover:bg-gray-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "transfer" && (
          <div className={box}>
            <p className={stepTitle}>1. Move leads from</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <select
                value={fromUid}
                onChange={(e) => {
                  setFromUid(e.target.value);
                  setMemberIds((prev) => prev.filter((id) => id !== e.target.value));
                }}
                className="h-9 border border-gray-300 rounded-lg px-2 text-sm w-full"
              >
                <option value="">Choose the person…</option>
                {owners.map((o) => (
                  <option key={o.uid} value={o.uid}>
                    {o.name} ({o.count} leads){o.left ? " – not in user list" : ""}
                  </option>
                ))}
              </select>
              <select
                value={transferWhich}
                onChange={(e) => setTransferWhich(e.target.value)}
                className="h-9 border border-gray-300 rounded-lg px-2 text-sm w-full"
              >
                {TRANSFER_WHICH.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            {fromUid && (
              <p className="text-sm mt-2">
                <strong>{transferLeads.length}</strong> leads to move
                {transferTargets.length > 1 && (
                  <> — shared equally between <strong>{transferTargets.length}</strong> members</>
                )}
                .
              </p>
            )}
            <p className="text-xs text-gray-500 mt-2">
              Call notes and lead details stay with the lead; only the person it is assigned to changes.
            </p>
          </div>
        )}

        {mode === "share" && (
          <>
            <div className={box}>
              <p className={stepTitle}>1. New person who gets leads</p>
              <div className="sm:w-1/2">
                <select
                  value={shareTo}
                  onChange={(e) => {
                    setShareTo(e.target.value);
                    setShareFrom((prev) => prev.filter((uid) => uid !== e.target.value));
                  }}
                  className="h-9 border border-gray-300 rounded-lg px-2 text-sm w-full"
                >
                  <option value="">Choose the person…</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.displayName} ({leadsOf(u.id).length} leads now)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className={box}>
              <div className="flex justify-between items-center mb-2 gap-2 flex-wrap">
                <p className={stepTitle + " mb-0"}>2. Take leads from</p>
                <button
                  onClick={() => setShareFrom(shareSources.map((o) => o.uid))}
                  className="px-3 py-1.5 rounded-lg bg-teal-100 text-teal-800 text-xs font-semibold hover:bg-teal-200"
                >
                  Select everyone
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {shareSources.map((o) => {
                  const on = shareFrom.includes(o.uid);
                  return (
                    <label
                      key={o.uid}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm cursor-pointer ${
                        on ? "bg-teal-600 text-white border-teal-600" : "bg-white border-gray-300"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="hidden"
                        checked={on}
                        onChange={() =>
                          setShareFrom((prev) =>
                            on ? prev.filter((id) => id !== o.uid) : [...prev, o.uid]
                          )
                        }
                      />
                      {o.name}
                      <span className="opacity-70">({o.count})</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className={box}>
              <div className="flex justify-between items-center mb-2 gap-2 flex-wrap">
                <p className={stepTitle + " mb-0"}>3. How many from each person</p>
                <div className="flex gap-2 items-center">
                  <select
                    value={shareWhich}
                    onChange={(e) => setShareWhich(e.target.value)}
                    className="h-8 border border-gray-300 rounded-lg px-2 text-sm"
                  >
                    <option value="not_contacted">Only not contacted leads</option>
                    <option value="all">Any lead</option>
                    <option value="contacted">Only contacted leads</option>
                  </select>
                  <button
                    onClick={balanceShare}
                    className="px-3 py-1.5 rounded-lg bg-teal-100 text-teal-800 text-xs font-semibold hover:bg-teal-200"
                  >
                    Balance
                  </button>
                </div>
              </div>

              {!shareTo || shareFrom.length === 0 ? (
                <p className="text-sm text-gray-500">Choose the new person and who to take leads from.</p>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {shareFrom
                      .filter((uid) => uid !== shareTo)
                      .map((uid) => {
                        const o = owners.find((x) => x.uid === uid);
                        const max = shareable(uid).length;
                        return (
                          <label key={uid} className="text-sm">
                            <span className="block font-semibold mb-1">
                              {o?.name || nameOf(uid)}{" "}
                              <span className="font-normal text-gray-500">
                                (has {leadsOf(uid).length}, can give {max})
                              </span>
                            </span>
                            <input
                              type="number"
                              min="0"
                              max={max}
                              value={shareCounts[uid] ?? ""}
                              onChange={(e) =>
                                setShareCounts((prev) => ({ ...prev, [uid]: e.target.value }))
                              }
                              className="h-9 border border-gray-300 rounded-lg px-3 w-full"
                            />
                          </label>
                        );
                      })}
                  </div>
                  <p className="text-sm mt-2 text-gray-600">
                    <strong>{nameOf(shareTo)}</strong> gets <strong>{changes.length}</strong> leads
                    {shareTotal > changes.length ? ` (asked ${shareTotal}, some people have fewer leads to give)` : ""}.
                    Leads are picked across A–Z, so the new person gets a mix of names.
                  </p>
                </>
              )}
            </div>
          </>
        )}

        {/* Members */}
        {mode !== "share" && (
        <div className={box}>
          <p className={stepTitle}>
            {mode === "transfer" ? "2. Give them to (choose one, or several to share)" : "1. Members who get leads"}
          </p>
          {usersError && <p className="text-red-600 text-sm">{usersError}</p>}
          <div className="flex flex-wrap gap-2">
            {users.filter((u) => mode !== "transfer" || u.id !== fromUid).map((u) => (
              <label
                key={u.id}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm cursor-pointer ${
                  memberIds.includes(u.id)
                    ? "bg-teal-600 text-white border-teal-600"
                    : "bg-white border-gray-300"
                }`}
              >
                <input
                  type="checkbox"
                  className="hidden"
                  checked={memberIds.includes(u.id)}
                  onChange={() => toggleMember(u.id)}
                />
                {u.displayName}
                <span className="opacity-70">
                  ({leads.filter((l) => l.assigned_uid === u.id).length})
                </span>
              </label>
            ))}
          </div>
          <p className="text-xs text-gray-500 mt-2">
            The number is how many leads the person has now.
          </p>
        </div>
        )}

        {mode === "split" && (<>
        {/* 2. Contacted leads */}
        <div className={box}>
          <p className={stepTitle}>
            2. Contacted leads ({contactedLeads.length})
          </p>
          <div className="sm:w-1/2">
            {memberSelect(contactedTo, setContactedTo, "Leave as they are")}
          </div>
          <p className="text-xs text-gray-500 mt-2">
            Give every lead that already has a call note to the person who
            called them. They are then left out of the split below.
          </p>
        </div>

        {/* 3. Split */}
        <div className={box}>
          <p className={stepTitle}>3. Split the rest</p>

          <label className="block text-xs font-semibold text-gray-600 mb-1">
            Which leads
          </label>
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="h-9 border border-gray-300 rounded-lg px-2 text-sm w-full sm:w-auto mb-3"
          >
            {Object.entries(scopes).map(([key, s]) => (
              <option key={key} value={key}>
                {s.label} ({s.list.length})
              </option>
            ))}
          </select>
          {(scope === "new_unassigned" || scope === "new_all") && (
            <p className="text-xs text-gray-500 -mt-2 mb-3">
              Only leads with Lead Type &quot;New Lead&quot; (never called). Old
              leads and contacted leads are left as they are.
            </p>
          )}
          <p className="text-sm mb-3">
            <strong>{pool.length}</strong> leads to split
            {members.length > 0 && <> between <strong>{members.length}</strong> members</>}.
          </p>

          <div className="flex flex-wrap gap-2 mb-4">
            {METHODS.map((m) => (
              <button
                key={m.key}
                onClick={() => setMethod(m.key)}
                className={`px-3 py-1.5 rounded-lg text-sm font-semibold border ${
                  method === m.key
                    ? "bg-teal-600 text-white border-teal-600"
                    : "bg-white text-gray-700 border-gray-300 hover:bg-gray-100"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {members.length === 0 ? (
            <p className="text-sm text-gray-500">Choose the members in step 1.</p>
          ) : method === "equal" ? (
            <p className="text-sm text-gray-600">
              Leads are dealt out one by one (in A–Z order), so each member gets
              about {Math.floor(pool.length / members.length)} leads with a mix
              of names and districts.
            </p>
          ) : method === "district" ? (
            <>
              <div className="flex justify-between items-center mb-2">
                <p className="text-sm text-gray-600">Choose a member for each district.</p>
                <button
                  onClick={autoDistricts}
                  className="px-3 py-1.5 rounded-lg bg-teal-100 text-teal-800 text-xs font-semibold hover:bg-teal-200"
                >
                  Auto balance
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {districtCounts.map(([district, count]) => (
                  <div key={district} className="flex items-center gap-2">
                    <span className="text-sm w-44 shrink-0">
                      {district} <span className="text-gray-500">({count})</span>
                    </span>
                    {memberSelect(
                      districtOwner[district],
                      (uid) => setDistrictOwner((prev) => ({ ...prev, [district]: uid })),
                      "Not now"
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : method === "az" ? (
            <>
              <div className="flex justify-between items-center mb-2">
                <p className="text-sm text-gray-600">
                  By the first letter of the company name. Names starting with a
                  number (#) go to the first member.
                </p>
                <button
                  onClick={autoAz}
                  className="px-3 py-1.5 rounded-lg bg-teal-100 text-teal-800 text-xs font-semibold hover:bg-teal-200 shrink-0"
                >
                  Auto balance
                </button>
              </div>
              <div className="space-y-2">
                {members.map((m, idx) => {
                  const start = idx === 0 ? 0 : (azEnds[idx - 1] ?? 26) + 1;
                  const end = idx === members.length - 1 ? 26 : azEnds[idx] ?? 26;
                  const count = LETTERS.slice(start, end + 1).reduce(
                    (s, l) => s + letterCounts[l],
                    0
                  );
                  return (
                    <div key={m.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="w-40 font-semibold">{m.displayName}</span>
                      <span>
                        {start > 26 ? "—" : `${LETTERS[start]} to`}
                      </span>
                      {idx === members.length - 1 ? (
                        <span>Z</span>
                      ) : (
                        <select
                          value={end}
                          onChange={(e) => {
                            const value = Number(e.target.value);
                            setAzEnds((prev) => {
                              const next = [...prev];
                              next[idx] = value;
                              // Later cuts can't come before this one.
                              for (let j = idx + 1; j < next.length; j++) {
                                if (next[j] < value) next[j] = value;
                              }
                              return next;
                            });
                          }}
                          className="h-8 border border-gray-300 rounded-lg px-2"
                        >
                          {LETTERS.map((l, i) =>
                            i >= Math.min(start, 26) ? (
                              <option key={l} value={i}>
                                {l}
                              </option>
                            ) : null
                          )}
                        </select>
                      )}
                      <span className="text-gray-500">({count} leads)</span>
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div className="flex justify-between items-center mb-2">
                <p className="text-sm text-gray-600">How many leads each member gets.</p>
                <button
                  onClick={fillEqual}
                  className="px-3 py-1.5 rounded-lg bg-teal-100 text-teal-800 text-xs font-semibold hover:bg-teal-200"
                >
                  Fill equally
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {members.map((m) => (
                  <label key={m.id} className="text-sm">
                    <span className="block font-semibold mb-1">{m.displayName}</span>
                    <input
                      type="number"
                      min="0"
                      value={customCounts[m.id] ?? ""}
                      onChange={(e) =>
                        setCustomCounts((prev) => ({ ...prev, [m.id]: e.target.value }))
                      }
                      className="h-9 border border-gray-300 rounded-lg px-3 w-full"
                    />
                  </label>
                ))}
              </div>
              <p
                className={`text-sm mt-2 ${
                  customTotal > pool.length ? "text-red-600 font-semibold" : "text-gray-600"
                }`}
              >
                Total {customTotal} of {pool.length}
                {customTotal > pool.length
                  ? " — more than the leads available."
                  : customTotal < pool.length
                  ? ` — ${pool.length - customTotal} leads stay as they are.`
                  : ""}
              </p>
            </>
          )}
        </div>

        </>)}

        {/* Preview */}
        <div className="border-2 border-teal-200 rounded-2xl p-4">
          <p className={stepTitle}>Preview after Apply</p>
          {preview.rows.length === 0 ? (
            <p className="text-sm text-gray-500">Nothing assigned yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500">
                  <th className="py-1">Member</th>
                  <th className="py-1">Getting now</th>
                  <th className="py-1">Total leads</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.uid} className="border-t">
                    <td className="py-1 font-semibold">{r.name}</td>
                    <td className="py-1 text-teal-700">{r.gained ? `+${r.gained}` : "-"}</td>
                    <td className="py-1">{r.total}</td>
                  </tr>
                ))}
                <tr className="border-t text-gray-500">
                  <td className="py-1">Not assigned</td>
                  <td />
                  <td className="py-1">{preview.unassigned}</td>
                </tr>
              </tbody>
            </table>
          )}

          <div className="flex justify-end gap-3 mt-4">
            <button
              onClick={onClose}
              className="bg-gray-200 hover:bg-gray-300 px-5 py-2 rounded-xl font-semibold"
            >
              Cancel
            </button>
            <button
              onClick={apply}
              disabled={saving || changes.length === 0}
              className="bg-teal-600 hover:bg-teal-700 disabled:bg-gray-300 text-white px-5 py-2 rounded-xl font-semibold"
            >
              {saving ? "Saving..." : `Apply (${changes.length} changes)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SolarAssignLeads;
