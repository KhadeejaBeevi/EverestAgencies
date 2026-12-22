import React, { useEffect, useMemo, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";
import { auth, db } from "../firebase";
import FunnelSteps from "./FunnelSteps";
import ConversionList from "./ConversionList";
import ModuleBreakdown from "./ModuleBreakdown";
import SalesConversionList from "./SalesConversionList";
import {
  EMPTY_FUNNEL,
  QUICK_RANGES,
  fetchModuleReport,
  personView,
  showDate,
  toInputDate,
} from "./personFunnel";
import { fetchKsebCalls, fetchPoInvoices, ksebFunnelFor } from "./ksebFunnel";

// "My Calls -> Enquiry -> Quotation -> Converted" card for a user's own
// dashboard.
//
// source "lead": Sales CRM, New Lead GEN, Solar New Leads and Quotation
//                Wise Followup (person_funnel_report.php), with a
//                module-wise table and the conversion list.
// source "kseb": the user's KSEB call history (get_all_calls.php), matched
//                by "First Last" name, with the list of converted leads.
//
// firstName / lastName: optional, read from Firestore when missing.
export default function MyFunnelCard({
  firstName: givenFirst,
  lastName: givenLast,
  source = "lead",
  title = "My Sales Funnel",
}) {
  const ranges = useMemo(() => QUICK_RANGES(), []);
  const [rangeKey, setRangeKey] = useState("month");
  const [person, setPerson] = useState({ first: givenFirst || "", last: givenLast || "" });
  const [funnel, setFunnel] = useState({ ...EMPTY_FUNNEL, conversions: [] });
  const [ksebData, setKsebData] = useState(null); // { calls, invoices }
  const [modules, setModules] = useState([]);
  const [salesConversions, setSalesConversions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (givenFirst) {
      setPerson({ first: givenFirst, last: givenLast || "" });
      return undefined;
    }
    return onAuthStateChanged(auth, async (user) => {
      if (!user) return;
      try {
        const snap = await getDoc(doc(db, "Users", user.uid));
        if (snap.exists()) {
          const d = snap.data();
          setPerson({ first: (d.firstName || "").trim(), last: (d.lastName || "").trim() });
        }
      } catch (err) {
        console.error(err);
      }
    });
  }, [givenFirst, givenLast]);

  const range = ranges.find((r) => r.key === rangeKey) || ranges[2];
  const from = toInputDate(range.from);
  const to = toInputDate(range.to);
  const fullName = `${person.first} ${person.last}`.trim();

  // KSEB: load the call history once; ranges are worked out here.
  useEffect(() => {
    if (source !== "kseb" || !person.first) return undefined;
    let cancelled = false;
    setLoading(true);
    setError("");
    Promise.all([fetchKsebCalls(), fetchPoInvoices()])
      .then(([calls, invoices]) => !cancelled && setKsebData({ calls, invoices }))
      .catch((err) => !cancelled && setError(err.message || "Failed to load"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [source, person.first]);

  useEffect(() => {
    if (source === "kseb") {
      if (ksebData) setFunnel(ksebFunnelFor(ksebData.calls, fullName, from, to, ksebData.invoices));
      return undefined;
    }
    if (!person.first) return undefined;
    let cancelled = false;
    setLoading(true);
    setError("");
    fetchModuleReport({ from, to, names: [person.first, fullName] })
      .then((report) => {
        if (cancelled) return;
        const view = personView(report, person.first, person.last);
        setFunnel(view.total);
        setModules(view.byModule);
        setSalesConversions(view.conversions);
      })
      .catch((err) => !cancelled && setError(err.message || "Failed to load"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [source, ksebData, person.first, person.last, fullName, from, to]);

  return (
    <div className="w-full bg-gradient-to-br from-slate-50 to-blue-50 rounded-3xl p-4 sm:p-6 shadow border border-blue-100 my-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-4">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-gray-800">{title}</h2>
          <p className="text-sm text-gray-500">
            Calls → Enquiry → Quotation → Converted · {showDate(from)} to {showDate(to)}
            {funnel.last_call ? ` · Last call ${showDate(funnel.last_call)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {ranges.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setRangeKey(r.key)}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition ${
                r.key === rangeKey
                  ? "bg-blue-700 text-white border-blue-700"
                  : "bg-white text-gray-700 border-gray-200 hover:bg-blue-50"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="bg-red-50 text-red-700 text-sm rounded-xl p-3">{error}</div>
      ) : (
        <div className={loading ? "opacity-50 transition" : "transition"}>
          <FunnelSteps funnel={funnel} />
          {source === "kseb" ? (
            <>
              <ConversionList rows={funnel.conversions || []} />
              {(funnel.poPending || []).length > 0 && (
                <ConversionList
                  rows={funnel.poPending}
                  title="PO Received – Not Billed Yet"
                  tone="amber"
                />
              )}
            </>
          ) : (
            <>
              <ModuleBreakdown rows={modules} total={funnel} />
              <SalesConversionList rows={salesConversions} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
