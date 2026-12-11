import React, { useEffect, useState } from "react";
import ImageZoomViewer from "./ImageZoomViewer.jsx";

// App-wide image viewer, for code that is not inside a page component
// (for example helpers that fetch a document and then show it).
// Mounted once in App.jsx; open it with openImageViewer(src).

const EVENT = "everest:open-image";

export const openImageViewer = (src) => {
    if (src) window.dispatchEvent(new CustomEvent(EVENT, { detail: src }));
};

export default function GlobalImageViewer() {
    const [src, setSrc] = useState(null);

    useEffect(() => {
        const onOpen = (e) => setSrc(e.detail);
        window.addEventListener(EVENT, onOpen);
        return () => window.removeEventListener(EVENT, onOpen);
    }, []);

    if (!src) return null;

    return <ImageZoomViewer src={src} onClose={() => setSrc(null)} />;
}
