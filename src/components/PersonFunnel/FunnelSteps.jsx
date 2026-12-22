import React from "react";
import { PhoneCall, Users, FileQuestion, FileText, BadgeCheck, ChevronRight } from "lucide-react";
import { money, percent } from "./personFunnel";

// Calls -> Enquiry -> Quotation -> Converted, with the step-to-step %.
export default function FunnelSteps({ funnel, compact = false }) {
  const steps = [
    {
      label: "Total Calls",
      value: funnel.calls,
      // Repeated calls = calls to a lead already called (calls − unique calls)
      sub: `${Math.max(0, (funnel.calls || 0) - (funnel.leads_called || 0))} repeated calls`,
      icon: PhoneCall,
      color: "bg-slate-600",
      ring: "border-slate-200",
    },
    {
      label: "Unique Calls",
      value: funnel.leads_called,
      sub: "each lead counted once",
      icon: Users,
      color: "bg-indigo-600",
      ring: "border-indigo-200",
    },
    {
      label: "Enquiry",
      value: funnel.enquiries,
      sub:
        funnel.enquiries == null
          ? "not recorded here"
          : `${percent(funnel.enquiries, funnel.leads_called)}% of unique calls`,
      icon: FileQuestion,
      color: "bg-amber-500",
      ring: "border-amber-200",
    },
    {
      label: "Quotation",
      value: funnel.quoted,
      sub: funnel.enquiries
        ? `${percent(funnel.quoted, funnel.enquiries)}% of enquiries`
        : `${percent(funnel.quoted, funnel.leads_called)}% of unique calls`,
      icon: FileText,
      color: "bg-blue-600",
      ring: "border-blue-200",
    },
    {
      label: "Converted",
      value: funnel.billed,
      sub:
        // Conversion rate = converted ÷ quotation
        `Conversion rate ${percent(funnel.billed, funnel.quoted)}%` +
        (funnel.billed_value == null ? "" : ` · ${money(funnel.billed_value)}`),
      icon: BadgeCheck,
      color: "bg-green-600",
      ring: "border-green-200",
    },
  ];

  return (
    <div className="w-full grid grid-cols-2 lg:flex lg:items-stretch gap-2">
      {steps.map((s, i) => {
        const Icon = s.icon;
        return (
          <React.Fragment key={s.label}>
            <div
              className={`flex-1 min-w-0 bg-white rounded-2xl border ${s.ring} shadow-sm ${
                compact ? "p-3" : "p-4"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className={`${s.color} text-white rounded-lg p-1.5 shrink-0`}>
                  <Icon size={compact ? 14 : 16} />
                </span>
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-500 leading-tight">
                  {s.label}
                </span>
              </div>
              <div className={`font-bold text-gray-900 mt-2 ${compact ? "text-2xl" : "text-3xl"}`}>
                {s.value == null ? "—" : Number(s.value || 0).toLocaleString("en-IN")}
              </div>
              <div className="text-xs text-gray-500 mt-1">{s.sub}</div>
            </div>
            {i < steps.length - 1 && (
              <div className="hidden lg:flex items-center text-gray-400 shrink-0">
                <ChevronRight size={20} />
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
