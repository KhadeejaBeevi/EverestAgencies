import React, { useMemo, useState } from "react";
import { percent, showDate } from "./personFunnel";

// Unique calls: every lead called in the period, once, with how many times it
// was called and whether it was converted. Conversion rate = converted ÷ unique calls.
export default function UniqueCallsList({ rows = [], showPerson = false, title = "Unique Calls List", defaultOpen = true }) {
  const [onlyConverted, setOnlyConverted] = useState(false);
  const [open, setOpen] = useState(defaultOpen);

  const sorted = useMemo(
    () =>
      rows
        .slice()
        .sort(
          (a, b) =>
            Number(b.converted) - Number(a.converted) ||
            String(b.last_call || "").localeCompare(String(a.last_call || "")) ||
            String(a.party || "").localeCompare(String(b.party || ""))
        ),
    [rows]
  );
  const shown = onlyConverted ? sorted.filter((r) => r.converted) : sorted;
  const converted = rows.filter((r) => r.converted).length;
  const calls = rows.reduce((t, r) => t + (Number(r.calls) || 0), 0);
  const rate = percent(converted, rows.length);
  const columns = showPerson ? 9 : 8;

  return (
    <div className="w-full bg-white rounded-2xl border border-indigo-100 shadow-sm p-3 sm:p-4 mt-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" onClick={() => setOpen(!open)} className="font-bold text-gray-800 text-left">
          {open ? "▾" : "▸"} {title}{" "}
          <span className="text-sm font-normal text-gray-500">
            ({rows.length} unique · {converted} converted · conversion rate {rate}%)
          </span>
        </button>
        {open && rows.length > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-gray-700">
            <input type="checkbox" checked={onlyConverted} onChange={(e) => setOnlyConverted(e.target.checked)} />
            Only converted
          </label>
        )}
      </div>
      {open &&
        (rows.length === 0 ? (
          <div className="text-sm text-gray-500 py-3">No calls in this period.</div>
        ) : (
          <div className="overflow-x-auto mt-2">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-indigo-600 text-white text-left">
                  <th className="px-2 py-1 border border-indigo-500">#</th>
                  {showPerson && <th className="px-2 py-1 border border-indigo-500">Person</th>}
                  <th className="px-2 py-1 border border-indigo-500">Module</th>
                  <th className="px-2 py-1 border border-indigo-500">Party / Lead</th>
                  <th className="px-2 py-1 border border-indigo-500 text-right">Calls</th>
                  <th className="px-2 py-1 border border-indigo-500 whitespace-nowrap">First Call</th>
                  <th className="px-2 py-1 border border-indigo-500 whitespace-nowrap">Last Call</th>
                  <th className="px-2 py-1 border border-indigo-500 whitespace-nowrap">Last Status</th>
                  <th className="px-2 py-1 border border-indigo-500">Converted</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => (
                  <tr key={`${r.module}-${r.person}-${r.party}-${i}`} className={r.converted ? "bg-green-50" : "hover:bg-indigo-50"}>
                    <td className="border px-2 py-1 text-gray-500">{i + 1}</td>
                    {showPerson && <td className="border px-2 py-1 whitespace-nowrap">{r.person}</td>}
                    <td className="border px-2 py-1 whitespace-nowrap">{r.module}</td>
                    <td className="border px-2 py-1 font-medium">{r.party || "-"}</td>
                    <td className="border px-2 py-1 text-right">{r.calls}</td>
                    <td className="border px-2 py-1 whitespace-nowrap">{showDate(r.first_call)}</td>
                    <td className="border px-2 py-1 whitespace-nowrap">{showDate(r.last_call)}</td>
                    <td className="border px-2 py-1 whitespace-nowrap">{r.last_status || "-"}</td>
                    <td className="border px-2 py-1 whitespace-nowrap">
                      {r.converted ? (
                        <span className="px-2 py-0.5 rounded-full bg-green-100 text-green-700 font-semibold">Yes</span>
                      ) : (
                        <span className="text-gray-400">No</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 font-bold">
                  <td className="border px-2 py-1" colSpan={columns - 5}>
                    Total ({rows.length} unique)
                  </td>
                  <td className="border px-2 py-1 text-right">{calls}</td>
                  <td className="border px-2 py-1" colSpan={3}></td>
                  <td className="border px-2 py-1 whitespace-nowrap">
                    {converted} · {rate}%
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ))}
    </div>
  );
}
