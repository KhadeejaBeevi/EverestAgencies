const API = "/serverphp";

/*
 * Link to an uploaded file that is served with its ORIGINAL name
 * (the name it had when it was uploaded), through
 * serverphp/download_attachment.php.
 *
 *   path      stored path, e.g. "uploads/kseb_enquiry/20261117_ab12.pdf"
 *   name      original file name, e.g. "Quotation Palakkad.pdf"
 *   download  true  -> browser saves the file
 *             false -> opens in the browser; saving from the PDF
 *                      viewer still uses the original name
 */
export function namedFileUrl(path, name, download = false) {
    const params = new URLSearchParams({ path: `${API}/${path}` });
    if (name) params.set("name", name);
    if (download) params.set("download", "1");
    return `${API}/download_attachment.php?${params.toString()}`;
}

/* Saves an uploaded file under its original name. */
export function downloadFile(path, name) {
    const a = document.createElement("a");
    a.href = namedFileUrl(path, name, true);
    a.download = name || "";
    document.body.appendChild(a);
    a.click();
    a.remove();
}
