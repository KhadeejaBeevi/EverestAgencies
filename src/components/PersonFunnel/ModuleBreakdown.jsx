import React from "react";
import { money, percent, showDate } from "./personFunnel";

const n = (v) => (v == null ? "—" : Number(v || 0).toLocaleString("en-IN"));

// One row per module: Calls -> Enquiry -> Quotation -> Converted.
export default function ModuleBreakdown({ rows = [], total }) {
  return (
    <div className="w-full bg-white rounded-2xl border border-blue-100 shadow-sm p-2 sm:p-3 mt-3">
      <h3 className="font-bold text-gray-800 mb-2">Module-wise</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-blue-700 text-white">
              <th className="px-2 py-1 border border-blue-600 text-left">Module</th>
              <th className="px-2 py-1 border border-blue-600 text-right">Calls</th>
              <th className="px-2 py-1 border border-blue-600 text-right whitespace-nowrap">Unique Calls</th>
              <th className="px-2 py-1 border border-blue-600 text-right">Enquiry</th>
              <th className="px-2 py-1 border border-blue-600 text-right">Quotation</th>
              <th className="px-2 py-1 border border-blue-600 text-right">Converted</th>
              <th className="px-2 py-1 border border-blue-600 text-right whitespace-nowrap">Billed Value</th>
              <th className="px-2 py-1 border border-blue-600 text-right whitespace-nowrap" title="Converted ÷ quotation">Conversion Rate</th>
              <th className="px-2 py-1 border border-blue-600 text-left whitespace-nowrap">Last Call</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="hover:bg-blue-50">
                <td className="border px-2 py-1 font-medium whitespace-nowrap">{r.label}</td>
                <td className="border px-2 py-1 text-right">
                  {n(r.calls)}
                  {r.calls > r.leads_called && r.leads_called > 0 && (
                  <div className="text-purple-600 font-semibold" title="Repeated calls: calls to a lead already called (calls − unique calls)">
                    {r.calls - r.leads_called} repeated
                  </div>
                )}
                </td>
                <td className="border px-2 py-1 text-right">{n(r.leads_called)}</td>
                <td className="border px-2 py-1 text-right">{n(r.enquiries)}</td>
                <td className="border px-2 py-1 text-right">{n(r.quoted)}</td>
                <td className="border px-2 py-1 text-right font-semibold text-green-700">{n(r.billed)}</td>
                <td className="border px-2 py-1 text-right whitespace-nowrap">
                  {money(r.billed_value)}
                  {r.expected_value > 0 && (
                    <div className="text-amber-600 font-semibold" title="Expected: PO received, not billed yet">
                      +{money(r.expected_value)} due to bill
                    </div>
                  )}
                </td>
                <td className="border px-2 py-1 text-right">{r.quoted ? `${percent(r.billed, r.quoted)}%` : "—"}</td>
                <td className="border px-2 py-1 whitespace-nowrap">{showDate(r.last_call)}</td>
              </tr>
            ))}
            {total && (
              <tr className="bg-slate-100 font-bold">
                <td className="border px-2 py-1">Total</td>
                <td className="border px-2 py-1 text-right">
                  {n(total.calls)}
                  {total.calls > total.leads_called && total.leads_called > 0 && (
                  <div className="text-purple-600" title="Repeated calls: calls to a lead already called (calls − unique calls)">
                    {total.calls - total.leads_called} repeated
                  </div>
                )}
                </td>
                <td className="border px-2 py-1 text-right">{n(total.leads_called)}</td>
                <td className="border px-2 py-1 text-right">{n(total.enquiries)}</td>
                <td className="border px-2 py-1 text-right">{n(total.quoted)}</td>
                <td className="border px-2 py-1 text-right text-green-700">{n(total.billed)}</td>
                <td className="border px-2 py-1 text-right whitespace-nowrap">
                  {money(total.billed_value)}
                  {total.expected_value > 0 && (
                    <div className="text-amber-600" title="Expected: PO received, not billed yet">
                      +{money(total.expected_value)} due to bill
                    </div>
                  )}
                </td>
                <td className="border px-2 py-1 text-right">{total.quoted ? `${percent(total.billed, total.quoted)}%` : "—"}</td>
                <td className="border px-2 py-1 whitespace-nowrap">{showDate(total.last_call)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500 mt-2">
        Unique Calls = leads called, each lead once however many times it was called. Conversion
        Rate = converted ÷ quotation. Quotation Wise Followup starts from a
        quotation, so it has no enquiry step. KSEB Enquiry Page = enquiries the person added on the
        KSEB Enquiry page (no calls saved there); quotation = PDF attached, converted = PO billed.
      </p>
    </div>
  );
}
