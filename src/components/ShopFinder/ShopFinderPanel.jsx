import React, { useEffect, useRef, useState } from "react";
import { apiFetch } from "../../api/apiClient";
import { shopKey, bestPhone } from "./shopFinderUtils";

/*
  Shop Finder panel - runs serverphp/run_webscraper.php (the web scraper)
  and lists the shops it finds. Each shop has an "Add as Lead" button that
  hands the shop to the page (onAddLead), which opens its own lead form.

  Props:
    onAddLead(shop)   - required. Called with the shop object.
    onAddAll(shops, onProgress) - optional. Saves many shops at once.
                        Must return { added: [shop...], failed: [{ shop, message }] }.
                        Shows the "Add all as leads" button when given.
    isExisting(shop)  - optional. Return true if the shop is already a lead.
    defaultQuery      - optional. Text shown in the search box at start.
    onClose()         - optional. Shows a close button.
*/

export default function ShopFinderPanel({
  onAddLead,
  onAddAll,
  isExisting,
  defaultQuery = "",
  onClose,
}) {
  const [query, setQuery] = useState(defaultQuery);
  const [phoneOnly, setPhoneOnly] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [errorDetails, setErrorDetails] = useState("");
  const [progress, setProgress] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const cancelledRef = useRef(false);

  // Stop checking a running search when the panel is closed / page left.
  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);
  const [result, setResult] = useState(null);
  const [shops, setShops] = useState([]);
  const [opened, setOpened] = useState({});
  const [filter, setFilter] = useState("");
  const [added, setAdded] = useState({});
  const [skipNoPhone, setSkipNoPhone] = useState(true);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState("");
  const [bulkSummary, setBulkSummary] = useState(null);

  const runSearch = async ({ nextBatch = false } = {}) => {
    let text = query.trim();
    if (!text) {
      setError("Type what to find and where, e.g. 'electric shops in Kochi'.");
      return;
    }
    if (phoneOnly && !/\bwith (a )?(phone|number|contact)/i.test(text)) {
      text += " with phone";
    }

    setLoading(true);
    setError("");
    setErrorDetails("");
    setProgress("Starting search...");
    setElapsed(0);

    try {
      const call = async (body) => {
        const res = await apiFetch("/serverphp/run_webscraper.php", {
          method: "POST",
          body: JSON.stringify(body),
        });
        return res.json();
      };

      // The search runs in the background on the server; ask every 3 s
      // until it is done (no single request is long, so hosting cannot time it out).
      let data = await call({ query: text, fresh: nextBatch ? false : fresh });
      const startedAt = Date.now();
      while (data.success && data.status === "running" && data.job) {
        if (cancelledRef.current) return;
        if (Date.now() - startedAt > 16 * 60 * 1000) {
          data = { success: false, message: "The search is taking too long. Please try again later." };
          break;
        }
        setProgress(data.progress || "Searching...");
        setElapsed(Math.round((Date.now() - startedAt) / 1000));
        await new Promise((resolve) => setTimeout(resolve, 3000));
        try {
          data = await call({ job: data.job });
        } catch (err) {
          // A single failed check (e.g. a short network hiccup) - keep waiting.
          console.warn("Shop Finder status check failed, retrying:", err);
          data = { success: true, status: "running", job: data.job, progress: "Waiting for the server..." };
        }
      }

      if (!data.success) {
        setError(data.message || "Search failed.");
        setErrorDetails(data.details || "");
        return;
      }

      setResult(data);
      // Next batch adds to the list; a new search replaces it.
      setShops((prev) => {
        if (!nextBatch) return data.shops || [];
        const have = new Set(prev.map(shopKey));
        return [...prev, ...(data.shops || []).filter((s) => !have.has(shopKey(s)))];
      });
      if (!nextBatch) {
        setOpened({});
        setAdded({});
      }
      setBulkSummary(null);
      setFresh(false);
    } catch (err) {
      setError(err.message || "Could not reach the server.");
    } finally {
      setLoading(false);
    }
  };

  const handleAdd = (shop) => {
    setOpened((prev) => ({ ...prev, [shopKey(shop)]: true }));
    onAddLead(shop);
  };

  // Shops the "Add all" button will save: shown in the list, not already
  // a lead, not added in this session, and (optionally) with a phone number.
  const bulkCandidates = () =>
    visibleShops.filter(
      (s) =>
        !added[shopKey(s)] &&
        !(isExisting && isExisting(s)) &&
        (!skipNoPhone || bestPhone(s))
    );

  const handleAddAll = async () => {
    const list = bulkCandidates();
    if (!list.length) {
      setBulkSummary({ text: "Nothing to add - every shop in the list is already a lead or has no phone." });
      return;
    }
    if (!window.confirm(`Add ${list.length} shop${list.length === 1 ? "" : "s"} as new leads?`)) {
      return;
    }

    setBulkBusy(true);
    setBulkSummary(null);
    setBulkProgress(`Adding 0 of ${list.length}...`);

    try {
      const result = await onAddAll(list, (done, total) =>
        setBulkProgress(`Adding ${done} of ${total}...`)
      );
      const addedNow = result?.added || [];
      const failed = result?.failed || [];
      const skipped = result?.skipped || [];

      setAdded((prev) => {
        const next = { ...prev };
        addedNow.forEach((s) => {
          next[shopKey(s)] = true;
        });
        return next;
      });

      setBulkSummary({
        text:
          `✓ ${addedNow.length} lead${addedNow.length === 1 ? "" : "s"} added` +
          (skipped.length ? `, ${skipped.length} skipped (already a lead)` : "") +
          (failed.length ? `, ${failed.length} failed` : "") +
          ".",
        failed,
      });
    } catch (err) {
      setBulkSummary({ text: err.message || "Adding leads failed." });
    } finally {
      setBulkBusy(false);
      setBulkProgress("");
    }
  };

  const visibleShops = shops.filter((s) => {
    if (!filter.trim()) return true;
    const f = filter.toLowerCase();
    return [s.name, s.address, s.phone, s.email]
      .some((v) => String(v || "").toLowerCase().includes(f));
  });

  return (
    <div className="bg-white rounded-2xl shadow-lg border border-blue-100 p-3 sm:p-5 mb-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-2 mb-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-blue-800">
            🔎 Shop Finder
          </h2>
          <p className="text-xs sm:text-sm text-gray-500">
            Find shops with phone numbers and emails, then add them as leads.
          </p>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-800 text-xl leading-none px-2"
            aria-label="Close shop finder"
          >
            ×
          </button>
        )}
      </div>

      {/* Search */}
      {/* Not a <form>/submit button: the site has a global
          button[type="submit"] style (CreateUser.css) that would restyle it. */}
      <div className="flex flex-col sm:flex-row gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="e.g. electric shops in Kochi"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !loading) runSearch();
          }}
          maxLength={150}
          disabled={loading}
          className="flex-1 border rounded-lg p-2.5 text-sm sm:text-base focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
        />
        <button
          type="button"
          onClick={() => runSearch()}
          disabled={loading}
          className="sm:w-auto shrink-0 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white font-semibold px-5 py-2.5 rounded-lg text-sm sm:text-base"
        >
          {loading ? "Searching..." : "▶ Run"}
        </button>
      </div>

      <div className="flex flex-wrap gap-4 mt-2 text-xs sm:text-sm text-gray-700">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            checked={phoneOnly}
            onChange={(e) => setPhoneOnly(e.target.checked)}
            disabled={loading}
          />
          Only shops with phone
        </label>
        <label
          className="flex items-center gap-1.5 cursor-pointer"
          title="Normally a repeated search returns only NEW shops. Tick to search again from zero."
        >
          <input
            type="checkbox"
            checked={fresh}
            onChange={(e) => setFresh(e.target.checked)}
            disabled={loading}
          />
          Start fresh (include shops found before)
        </label>
      </div>

      {loading && (
        <div className="mt-3 text-sm text-blue-700 bg-blue-50 rounded-lg p-3">
          ⏳ Searching and checking shop websites... this can take 1–3 minutes.
          Please keep this page open.
          {progress && (
            <div className="mt-1 text-xs text-blue-900">
              {progress}
              {elapsed > 0 && ` · ${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="mt-3 text-sm text-red-700 bg-red-50 rounded-lg p-3">
          {error}
          {errorDetails && (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs">Technical details</summary>
              <pre className="mt-1 text-xs whitespace-pre-wrap break-all text-gray-700">
                {errorDetails}
              </pre>
            </details>
          )}
        </div>
      )}

      {/* Summary */}
      {result && !loading && (
        <div className="mt-3 text-xs sm:text-sm bg-gray-50 rounded-lg p-3 space-y-1">
          <div>
            <b>{result.label}</b> in <b>{result.place || result.city}</b> —{" "}
            {result.count} new shop{result.count === 1 ? "" : "s"}
            {result.batch ? ` (batch ${result.batch})` : ""}
            <span className="text-gray-500">
              {" "}· source: {result.source === "google" ? "Google" : "OpenStreetMap"}
            </span>
          </div>
          {result.warning && <div className="text-amber-700">{result.warning}</div>}
          {result.message && <div className="text-gray-700">{result.message}</div>}
          {result.more_available && (
            <button
              onClick={() => runSearch({ nextBatch: true })}
              className="mt-1 bg-amber-500 hover:bg-amber-600 text-white px-3 py-1.5 rounded-lg font-semibold"
            >
              ➕ Next batch (more shops in this area)
            </button>
          )}
        </div>
      )}

      {/* Results */}
      {shops.length > 0 && (
        <div className="mt-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
            <span className="text-sm font-semibold text-gray-700">
              {visibleShops.length} of {shops.length} shops
            </span>
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter results..."
              className="border rounded-lg p-2 text-sm w-full sm:w-64"
            />
          </div>

          {onAddAll && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-2 bg-green-50 border border-green-200 rounded-lg p-2">
              <button
                type="button"
                onClick={handleAddAll}
                disabled={bulkBusy || loading}
                className="bg-green-700 hover:bg-green-800 disabled:bg-green-300 text-white font-semibold px-4 py-2 rounded-lg text-sm whitespace-nowrap"
              >
                {bulkBusy ? bulkProgress : `➕ Add all as leads (${bulkCandidates().length})`}
              </button>
              <label className="flex items-center gap-1.5 text-xs sm:text-sm text-gray-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={skipNoPhone}
                  onChange={(e) => setSkipNoPhone(e.target.checked)}
                  disabled={bulkBusy}
                />
                Skip shops without phone
              </label>
              <span className="text-xs text-gray-500">
                Shops already in leads are skipped. Uses the filter above.
              </span>
            </div>
          )}

          {bulkSummary && (
            <div className="mb-2 text-sm bg-white border rounded-lg p-2">
              {bulkSummary.text}
              {bulkSummary.failed?.length > 0 && (
                <ul className="mt-1 text-xs text-red-700 list-disc pl-5">
                  {bulkSummary.failed.map((f) => (
                    <li key={shopKey(f.shop)}>
                      {f.shop.name}: {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="max-h-[60vh] overflow-y-auto divide-y border rounded-lg">
            {visibleShops.map((shop) => {
              const key = shopKey(shop);
              const exists = isExisting ? isExisting(shop) : false;
              return (
                <div
                  key={key}
                  className="p-3 flex flex-col md:flex-row md:items-center gap-2 hover:bg-blue-50/40"
                >
                  <div className="flex-1 min-w-0 text-sm">
                    <div className="font-semibold text-gray-900 break-words">
                      {shop.name}
                      {shop.type && (
                        <span className="ml-2 text-xs font-normal text-gray-500">
                          [{shop.type}]
                        </span>
                      )}
                    </div>
                    {shop.address && (
                      <div className="text-gray-600 break-words">{shop.address}</div>
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-gray-800 mt-0.5">
                      {shop.mobile && <span>📱 {shop.mobile}</span>}
                      {shop.landline && <span>☎️ {shop.landline}</span>}
                      {shop.other_numbers && <span>📞 {shop.other_numbers}</span>}
                      {shop.email && <span className="break-all">✉️ {shop.email}</span>}
                      {!shop.phone && !shop.email && (
                        <span className="text-gray-400">No phone / email found</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-3 text-xs mt-0.5">
                      {shop.website && (
                        <a href={shop.website} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                          Website
                        </a>
                      )}
                      {shop.map_link && (
                        <a href={shop.map_link} target="_blank" rel="noreferrer" className="text-blue-600 underline">
                          Map
                        </a>
                      )}
                      {shop.rating !== undefined && shop.rating !== "" && (
                        <span className="text-gray-500">
                          ⭐ {shop.rating}
                          {shop.reviews ? ` (${shop.reviews})` : ""}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 md:flex-col md:items-end">
                    {exists && !added[key] && (
                      <span className="text-xs bg-yellow-100 text-yellow-800 px-2 py-0.5 rounded">
                        Already in leads
                      </span>
                    )}
                    {added[key] ? (
                      <span className="px-3 py-1.5 rounded-lg text-sm font-semibold bg-green-100 text-green-800 whitespace-nowrap">
                        ✓ Added
                      </span>
                    ) : (
                    <button
                      onClick={() => handleAdd(shop)}
                      className={`px-3 py-1.5 rounded-lg text-sm font-semibold text-white whitespace-nowrap ${
                        opened[key] ? "bg-gray-400 hover:bg-gray-500" : "bg-green-600 hover:bg-green-700"
                      }`}
                    >
                      {opened[key] ? "✓ Opened" : "➕ Add as Lead"}
                    </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
