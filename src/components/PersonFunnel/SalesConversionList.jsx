import React from "react";
import { money, showDate } from "./personFunnel";

// Converted leads / quotations from Sales CRM, New Lead GEN, Solar and
// Quotation Wise Followup (person_funnel_report.php "conversions").
export default function SalesConversionList({ rows = [], showPerson = false, title = "Conversion List" }) {
  const total = rows.reduce((t, r) => t + (Number(r.billed_value) || 0), 0);
  return (
    <div className="w-full bg-white rounded-2xl border border-green-100 shadow-sm p-2 sm:p-3 mt-3">
      <h3 className="font-bold text-gray-800 mb-2">
        {title}{" "}
        <span className="text-sm font-normal text-gray-500">
          ({rows.length} · Total {money(total)})
        </span>
      </h3>
      {rows.length === 0 ? (
        <div className="text-sm text-gray-500 py-3">No conversions in this period.</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-green-600 text-white text-left">
                <th className="px-2 py-1 border border-green-500">#</th>
                {showPerson && <th className="px-2 py-1 border border-green-500">Person</th>}
                <th className="px-2 py-1 border border-green-500">Module</th>
                <th className="px-2 py-1 border border-green-500">Party / Lead</th>
                <th className="px-2 py-1 border border-green-500 whitespace-nowrap">First Call</th>
                <th className="px-2 py-1 border border-green-500 whitespace-nowrap">Quotation No / Date</th>
                <th className="px-2 py-1 border border-green-500 whitespace-nowrap">Invoice No / Date</th>
                <th className="px-2 py-1 border border-green-500 text-right">Value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.module}-${r.person}-${r.quotation_no}-${r.party}-${i}`} className="hover:bg-green-50">
                  <td className="border px-2 py-1 text-gray-500">{i + 1}</td>
                  {showPerson && <td className="border px-2 py-1 whitespace-nowrap">{r.person}</td>}
                  <td className="border px-2 py-1">{r.module}</td>
                  <td className="border px-2 py-1 font-medium">{r.party || "-"}</td>
                  <td className="border px-2 py-1 whitespace-nowrap">{showDate(r.first_call)}</td>
                  <td className="border px-2 py-1">
                    <div className="whitespace-nowrap">{r.quotation_no || "-"}</div>
                    {r.quotation_date && <div className="text-gray-500">{showDate(r.quotation_date)}</div>}
                  </td>
                  <td className="border px-2 py-1">
                    <div>{r.invoice_no || "-"}</div>
                    {r.invoice_date && <div className="text-gray-500">{showDate(r.invoice_date)}</div>}
                  </td>
                  <td className="border px-2 py-1 text-right whitespace-nowrap">
                    {r.billed_value ? money(r.billed_value) : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
            {/* Total of the list */}
            <tfoot>
              <tr className="bg-slate-100 font-bold">
                <td className="border px-2 py-1" colSpan={showPerson ? 7 : 6}>
                  Total ({rows.length})
                </td>
                <td className="border px-2 py-1 text-right whitespace-nowrap">{money(total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
