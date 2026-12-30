// Side panel: the KSEB "family" of an office.
//
// Division     -> all its sub divisions and their sections
// Sub division -> all its sections
// Section      -> sister sections (same sub division), the other sections
//                 of the division, and offices nearby by distance
//
// Offices close to each other in the KSEB tree often buy the same items,
// so when one section orders, its neighbours are the next ones to call.
// Each office shows when it was last called; a click opens its card.
//
// The tree comes from hierarchyMap (built from display_order in
// KsebDirectory.jsx); distance from the saved latitude / longitude.

import React, { useEffect, useMemo, useRef } from "react";

const normalize = (text) => (text || "").toLowerCase().replace(/[\s-]/g, "");

export const officeType = (item) => {
    const area = normalize(item?.AREA);
    if (area === "circle" || (area.includes("circle") && !area.includes("division"))) return "circle";
    if (area.includes("subdivision")) return "subdivision";
    if (area.includes("division")) return "division";
    if (area.includes("section")) return "section";
    return "other";
};

const TYPE_LABEL = {
    circle: "Circle",
    division: "Division",
    subdivision: "Sub Division",
    section: "Section",
    other: "Office",
};

const NEARBY_KM = 25;
const NEARBY_MAX = 12;

const distanceKm = (a, b) => {
    const lat1 = parseFloat(a?.latitude);
    const lon1 = parseFloat(a?.longitude);
    const lat2 = parseFloat(b?.latitude);
    const lon2 = parseFloat(b?.longitude);

    if ([lat1, lon1, lat2, lon2].some((v) => !Number.isFinite(v) || v === 0)) return null;

    const toRad = (v) => (v * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;

    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

const formatDate = (iso) => {
    if (!iso) return "";
    const [y, m, d] = iso.slice(0, 10).split("-");
    return `${d}-${m}-${y}`;
};

export default function KsebFamilyPanel({
    item,
    data,
    hierarchyMap,
    callHistory,
    onShowCard,
    onClose,
}) {
    const panelRef = useRef(null);

    // Close on a click outside the panel.
    useEffect(() => {
        const handle = (event) => {
            if (panelRef.current && !panelRef.current.contains(event.target)) onClose();
        };
        document.addEventListener("mousedown", handle);
        return () => document.removeEventListener("mousedown", handle);
    }, [onClose]);

    // Latest call date per office.
    const lastCall = useMemo(() => {
        const map = {};
        (callHistory || []).forEach((call) => {
            const date = call.call_date || "";
            if (date && (!map[call.kseb_id] || date > map[call.kseb_id])) map[call.kseb_id] = date;
        });
        return map;
    }, [callHistory]);

    const family = useMemo(() => {
        const h = hierarchyMap[item.id] || {};
        const type = officeType(item);
        const same = (a, b) => normalize(a) === normalize(b);

        const inDivision = (x) => {
            const hx = hierarchyMap[x.id] || {};
            return (
                x.id !== item.id &&
                same(hx.region, h.region) &&
                same(hx.circle, h.circle) &&
                h.division &&
                same(hx.division, h.division)
            );
        };

        // Offices of the division grouped by sub division (in directory order).
        const groupBySubdivision = (offices) => {
            const groups = [];
            const byName = {};

            offices.forEach((x) => {
                const hx = hierarchyMap[x.id] || {};
                const key = normalize(hx.subdivision) || "_direct";

                if (!byName[key]) {
                    byName[key] = { name: hx.subdivision || "", head: null, offices: [] };
                    groups.push(byName[key]);
                }

                if (officeType(x) === "subdivision" && same(x.PLACE, hx.subdivision)) byName[key].head = x;
                else byName[key].offices.push(x);
            });

            return groups;
        };

        // Parent offices: circle, division, sub division rows.
        const findRow = (wanted, name) =>
            name
                ? data.find((x) => {
                    const hx = hierarchyMap[x.id] || {};
                    return (
                        officeType(x) === wanted &&
                        same(x.PLACE, name) &&
                        same(hx.region, h.region) &&
                        same(hx.circle, h.circle) &&
                        (wanted === "circle" || same(hx.division, h.division))
                    );
                })
                : null;

        const parents = [];
        const circleRow = findRow("circle", h.circle);
        if (circleRow && circleRow.id !== item.id) parents.push(circleRow);
        if (type === "subdivision" || type === "section") {
            const divRow = findRow("division", h.division);
            if (divRow) parents.push(divRow);
        }
        if (type === "section") {
            const subRow = findRow("subdivision", h.subdivision);
            if (subRow) parents.push(subRow);
        }

        let groups = [];
        let sisters = [];

        if (type === "division") {
            groups = groupBySubdivision(data.filter(inDivision));
        } else if (type === "subdivision") {
            sisters = data.filter((x) => inDivision(x) && same((hierarchyMap[x.id] || {}).subdivision, item.PLACE));
        } else if (type === "section") {
            const division = data.filter(inDivision);
            sisters = division.filter(
                (x) => officeType(x) === "section" && h.subdivision && same((hierarchyMap[x.id] || {}).subdivision, h.subdivision)
            );
            const sisterIds = new Set(sisters.map((x) => x.id));
            groups = groupBySubdivision(
                division.filter((x) => !sisterIds.has(x.id) && !parents.some((p) => p.id === x.id))
            );
        }

        // Nearby by distance (any division), for sections and sub divisions.
        let nearby = [];
        let hasLocation = distanceKm(item, item) !== null;

        if (hasLocation && (type === "section" || type === "subdivision")) {
            nearby = data
                .filter((x) => x.id !== item.id && ["section", "subdivision"].includes(officeType(x)))
                .map((x) => ({ office: x, km: distanceKm(item, x) }))
                .filter((x) => x.km !== null && x.km <= NEARBY_KM)
                .sort((a, b) => a.km - b.km)
                .slice(0, NEARBY_MAX);
        }

        return { type, h, parents, sisters, groups, nearby, hasLocation };
    }, [item, data, hierarchyMap]);

    // One line, styled like the circle panel (tree-division /
    // tree-subdivision / tree-section). A click opens its card.
    const Office = ({ office, km }) => {
        const t = officeType(office);
        const called = lastCall[office.id];
        const hx = hierarchyMap[office.id] || {};
        const otherDivision =
            km !== undefined && hx.division && normalize(hx.division) !== normalize(family.h.division);
        const css = t === "circle" ? "tree-pmu" : t === "other" ? "tree-section" : `tree-${t}`;

        return (
            <div
                className={`${css} family-line`}
                onClick={(e) => {
                    e.stopPropagation();
                    onShowCard(office);
                }}
            >
                <span>{office.PLACE}</span>
                <span className="family-note">
                    {km !== undefined && `${km.toFixed(1)} km`}
                    {otherDivision && ` · ${hx.division} Dn`}
                    {(km !== undefined || otherDivision) && " · "}
                    {called ? `called ${formatDate(called)}` : "not called"}
                </span>
            </div>
        );
    };

    const Group = ({ g }) => (
        <div>
            <div className="tree-heading">Subdivision</div>
            {g.head ? (
                <Office office={g.head} />
            ) : (
                <div className="tree-subdivision">{g.name || "Directly under the division"}</div>
            )}
            {g.offices.length > 0 && <div className="tree-heading section-head">Section</div>}
            {g.offices.map((x) => (
                <Office key={x.id} office={x} />
            ))}
        </div>
    );

    const { type, parents, sisters, groups, nearby, hasLocation } = family;

    return (
        <div
            ref={panelRef}
            className="side-panel open family-panel"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
        >
            <div className="panel-header">
                <h3>
                    {item.PLACE} ({TYPE_LABEL[type]})
                </h3>
                <button type="button" onClick={onClose}>
                    ✕
                </button>
            </div>

            <div className="panel-content">
                {parents.length > 0 && (
                    <>
                        <div className="tree-heading">Comes under</div>
                        {parents.map((p) => (
                            <Office key={p.id} office={p} />
                        ))}
                    </>
                )}

                {type === "section" && (
                    <>
                        <div className="tree-heading section-head">Sister sections</div>
                        {sisters.length ? (
                            sisters.map((x) => <Office key={x.id} office={x} />)
                        ) : (
                            <div className="empty-msg">None</div>
                        )}
                    </>
                )}

                {type === "subdivision" && (
                    <>
                        <div className="tree-heading section-head">Section</div>
                        {sisters.length ? (
                            sisters.map((x) => <Office key={x.id} office={x} />)
                        ) : (
                            <div className="empty-msg">No sections found</div>
                        )}
                    </>
                )}

                {type === "section" && groups.length > 0 && (
                    <div className="tree-heading division-head">Other sub divisions in this division</div>
                )}

                {groups.map((g) => (
                    <Group key={g.name || "_direct"} g={g} />
                ))}

                {type === "division" && groups.length === 0 && <div className="empty-msg">No offices found</div>}

                {(type === "section" || type === "subdivision") && (
                    <>
                        <div className="tree-heading">Nearby (within {NEARBY_KM} km)</div>
                        {!hasLocation ? (
                            <div className="empty-msg">No map location saved for this office.</div>
                        ) : nearby.length ? (
                            nearby.map((n) => <Office key={n.office.id} office={n.office} km={n.km} />)
                        ) : (
                            <div className="empty-msg">No offices within {NEARBY_KM} km.</div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
