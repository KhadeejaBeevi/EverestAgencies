// Tracking links for each transporter.
//
// url:    the transporter's tracking page. Put {LR} where the LR number goes
//         and the Track button opens the result directly.
//         Without {LR}, the button opens the page and copies the LR number
//         so staff can paste it into the site's search box.
// post:   for sites whose search only works through their form (POST).
//         { field: "<input name for the LR number>", extra: { other fields } }
//         The Track button submits that form in a new tab, so the result
//         opens directly.
// match:  words that identify the transporter in the "Transporter" column
//         (lower case, matched anywhere in the name).
//
// To add a transporter or fix a link, edit this list only.

export const TRACKING_LINKS = [
    {
        name: "APS",
        match: ["aps"],
        // A plain link (track-details.php/<LR>) shows "No data submitted":
        // APS searches only through its "Track Consignment" form, whose
        // fields are bill=byWayBill and trackingNumber. If Track shows
        // "No data submitted", change this back to
        //   url: "https://www.apscargo.com/",  (and remove the post line)
        // so it opens the site and copies the number instead.
        url: "https://www.apscargo.com/track-details.php",
        post: { field: "trackingNumber", extra: { bill: "byWayBill" } },
    },
    {
        name: "Professional Courier",
        match: ["professional", "tpc"],
        // The old direct link (Tracking2014.aspx?id=...) now shows
        // "session expired", and TPC's search asks for a captcha, so no
        // link can open the result directly. Track opens the TPC site and
        // copies the C.Note / LR number: paste it, type the captcha, search.
        url: "https://www.tpcindia.com/",
    },
    {
        name: "DTDC",
        match: ["dtdc"],
        url: "https://www.dtdc.com/track-your-shipment/",
    },
    {
        name: "VRL",
        match: ["vrl"],
        url: "https://www.vrlgroup.in/",
    },
    {
        name: "Blue Dart",
        match: ["blue dart", "bluedart"],
        url: "https://www.bluedart.com/tracking",
    },
    {
        name: "Jeyem Express Cargo",
        match: ["jayem", "jeyem"],
        // Their "Track your order" form posts lrno to order.php.
        url: "https://www.jeyemexpresscargo.com/order.php",
        post: { field: "lrno", extra: { submit: "" } },
    },
    // Couriers used on the Sample Monitoring page. These open the
    // courier's website and copy the docket number to paste; replace
    // with the exact tracking page (with {LR}) once you know it.
    {
        name: "ST Courier",
        match: ["st courier", "stcourier"],
        url: "https://stcourier.com/",
    },
    {
        name: "Shree Maruti Courier",
        match: ["maruti"],
        url: "https://www.shreemaruti.com/",
    },
    {
        name: "India Post",
        match: ["india post", "speed post", "speedpost"],
        url: "https://www.indiapost.gov.in/",
    },
    {
        name: "Trackon",
        match: ["trackon"],
        url: "https://trackon.in/",
    },
    // TTC Cargo and Bullet Cargo: add their tracking page
    // here once you know it, e.g.
    // { name: "TTC Cargo", match: ["ttc"], url: "https://..." },
];

export function findTrackingLink(transporterName) {
    const name = (transporterName || "").toLowerCase().trim();

    if (!name) return null;

    return (
        TRACKING_LINKS.find((t) =>
            t.match.some((m) => name.includes(m))
        ) || null
    );
}

// Opens the transporter's tracking page for this LR (or docket) number.
// numberLabel is only used in the messages ("LR number", "docket number").
// Returns a message to show the user, or "" when nothing extra is needed.
export async function openTracking(transporterName, lrNumber, numberLabel = "LR number") {
    const lr = (lrNumber || "").trim();

    if (!lr) {
        return `Add the ${numberLabel} first.`;
    }

    const link = findTrackingLink(transporterName);

    if (!link) {
        return `No tracking site is set up for "${transporterName}". Add it in trackingLinks.js.`;
    }

    if (link.post) {
        // Submit the site's own search form in a new tab.
        const form = document.createElement("form");
        form.method = "POST";
        form.action = link.url;
        form.target = "_blank";
        form.style.display = "none";

        const fields = { ...(link.post.extra || {}), [link.post.field]: lr };

        Object.entries(fields).forEach(([name, value]) => {
            const input = document.createElement("input");
            input.type = "hidden";
            input.name = name;
            input.value = value;
            form.appendChild(input);
        });

        document.body.appendChild(form);
        // Called this way because a field named "submit" hides form.submit().
        HTMLFormElement.prototype.submit.call(form);
        // Removing the form at once can cancel the submit in some browsers.
        setTimeout(() => form.remove(), 1000);
        return "";
    }

    if (link.url.includes("{LR}")) {
        window.open(
            link.url.replace("{LR}", encodeURIComponent(lr)),
            "_blank",
            "noopener"
        );
        return "";
    }

    // The site has no direct link: open it and copy the number to paste.
    window.open(link.url, "_blank", "noopener");

    const label = numberLabel[0].toUpperCase() + numberLabel.slice(1);

    try {
        await navigator.clipboard.writeText(lr);
        return `${label} ${lr} copied. Paste it into the ${link.name} search box.`;
    } catch {
        return `Enter ${numberLabel} ${lr} in the ${link.name} search box.`;
    }
}
