import React from "react";
import { Link } from "react-router-dom";
import { money, showDate } from "./personFunnel";

// Converted leads (PO Received / Impress Money) from KSEB call history.
// tone "amber": the PO received, not billed yet list.
export default function ConversionList({ rows = [], title = "Conversion List", tone = "green" }) {
  const head = tone === "amber" ? "bg-amber-500" : "bg-green-600";
  const cell = tone === "amber" ? "border-amber-400" : "border-green-500";
  // Lead name is often empty ("-"): the column is shown only when a row has one
  const showLead = rows.some((r) => r.name && r.name !== "-");
  // Not billed yet: the last column shows the expected value (PO amount, else quotation amount)
  const pending = tone === "amber";
  const valueKey = pending ? "expected_value" : "billed_value";
  const sum = (key) => rows.reduce((t, r) => t + (Number(r[key]) || 0), 0);
  const columns = showLead ? 10 : 9;
  return (
    <div className={`w-full bg-white rounded-2xl border ${tone === "amber" ? "border-amber-100" : "border-green-100"} shadow-sm p-2 sm:p-3 mt-3`}>
      <h3 className="font-bold text-gray-800 mb-2">
        {title}{" "}
        <span className="text-sm font-normal text-gray-500">
          ({rows.length} · Quotation {money(rows.reduce((t, r) => t + (Number(r.quotation_amount) || 0), 0))}
          {" "}· {pending ? "Expected" : "Billed"} {money(sum(valueKey))})
        </span>
      </h3>
      {rows.length === 0 ? (
        <div className="text-sm text-gray-500 py-3">{tone === "amber" ? "Nothing pending." : "No conversions in this period."}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className={`${head} text-white text-left`}>
                <th className={`px-2 py-1 border ${cell}`}>#</th>
                <th className={`px-2 py-1 border ${cell} whitespace-nowrap`}>Date</th>
                {showLead && <th className={`px-2 py-1 border ${cell}`}>Lead</th>}
                <th className={`px-2 py-1 border ${cell}`}>Place</th>
                <th className={`px-2 py-1 border ${cell}`}>Type</th>
                <th className={`px-2 py-1 border ${cell} whitespace-nowrap`}>PO No / Date</th>
                <th className={`px-2 py-1 border ${cell} whitespace-nowrap`}>Quotation No</th>
                <th className={`px-2 py-1 border ${cell} text-right whitespace-nowrap`}>Quotation Amt</th>
                <th className={`px-2 py-1 border ${cell}`}>Billed / Invoices</th>
                <th className={`px-2 py-1 border ${cell} text-right whitespace-nowrap`}>{pending ? "Expected Value" : "Billed Value"}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id ?? i} className="hover:bg-green-50">
                  <td className="border px-2 py-1 text-gray-500">{i + 1}</td>
                  <td className="border px-2 py-1 whitespace-nowrap">{showDate(r.date)}</td>
                  {showLead && <td className="border px-2 py-1 font-medium">{r.name}</td>}
                  <td className="border px-2 py-1">{r.place}</td>
                  <td className="border px-2 py-1 whitespace-nowrap">{r.type}</td>
                  <td className="border px-2 py-1">
                    {r.po_no ? (
                      <Link to={`/podetails?po=${encodeURIComponent(r.po_no)}`} className="text-blue-700 hover:underline">
                        {r.po_no}
                      </Link>
                    ) : "-"}
                    {r.po_date && <div className="text-gray-500 whitespace-nowrap">{showDate(r.po_date)}</div>}
                  </td>
                  <td className="border px-2 py-1 whitespace-nowrap">{r.quotation_no || "-"}</td>
                  <td className="border px-2 py-1 text-right whitespace-nowrap">
                    {r.quotation_amount ? money(r.quotation_amount) : "-"}
                  </td>
                  <td className="border px-2 py-1">
                    {r.is_billed ? (
                      <span className="inline-block whitespace-nowrap px-2 py-0.5 rounded-full bg-green-100 text-green-700 text-xs font-semibold">
                        Billed{r.invoice_date ? ` ${showDate(r.invoice_date)}` : ""}
                      </span>
                    ) : (
                      <span className="inline-block whitespace-nowrap px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-xs font-semibold">
                        {r.po_no ? "Not billed" : "No PO no"}
                      </span>
                    )}
                    {r.invoices.length > 0 && (
                      <div className="mt-0.5">
                        {r.invoices.map((inv, k) => (
                          <React.Fragment key={inv}>
                            {k > 0 && ", "}
                            <Link to={`/ksebinvoices?invoice=${encodeURIComponent(inv)}`} className="text-blue-700 hover:underline whitespace-nowrap">
                              {inv}
                            </Link>
                          </React.Fragment>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className={`border px-2 py-1 text-right whitespace-nowrap ${pending ? "text-amber-600 font-semibold" : ""}`}>
                    {r[valueKey] ? money(r[valueKey]) : "-"}
                  </td>
                </tr>
              ))}
            </tbody>
            {/* Total of the list */}
            <tfoot>
              <tr className="bg-slate-100 font-bold">
                <td className="border px-2 py-1" colSpan={columns - 3}>
                  Total ({rows.length})
                </td>
                <td className="border px-2 py-1 text-right whitespace-nowrap">{money(sum("quotation_amount"))}</td>
                <td className="border px-2 py-1"></td>
                <td className={`border px-2 py-1 text-right whitespace-nowrap ${pending ? "text-amber-600" : ""}`}>{money(sum(valueKey))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
