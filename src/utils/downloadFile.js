const API = "/serverphp";

/*
 * KSEB Enquiry files, served by kseb_enquiry.php with the ORIGINAL
 * file name (the name it had when it was uploaded), the same way the
 * Enquiry Capture page downloads through enquiry_report.php?download=1.
 *
 *   id      enquiry id
 *   file    index of an enquiry attachment; leave out for the quotation PDF
 *   inline  true -> open in the browser instead of saving
 */
export function ksebFileUrl(id, { file, inline = false } = {}) {
    const params = new URLSearchParams({ action: "download", id: String(id) });
    if (file !== undefined && file !== null) params.set("file", String(file));
    if (inline) params.set("inline", "1");
    return `${API}/kseb_enquiry.php?${params.toString()}`;
}

/* Saves the file: the server's Content-Disposition gives the original name. */
export function downloadKsebFile(id, options = {}) {
    const link = document.createElement("a");
    link.href = ksebFileUrl(id, options);
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}
