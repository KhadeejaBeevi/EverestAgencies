import { useEffect, useRef } from "react";

// Makes the phone's Back button (and the browser Back button) close a
// popup such as an image viewer, instead of leaving the page.
//
// While `open` is true an extra history entry is added. Pressing Back
// removes that entry and calls onClose. Closing the popup any other way
// (X button, Escape) removes the entry again, so history stays clean.
export default function useBackToClose(open, onClose) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const idRef = useRef(null);
  const mounted = useRef(0);

  useEffect(() => {
    if (!open) return;

    mounted.current += 1;

    // Reuse our entry if it is still there (React dev mode runs effects twice)
    if (!idRef.current || window.history.state?.overlay !== idRef.current) {
      idRef.current = `overlay-${Date.now()}-${Math.random()}`;
      window.history.pushState(
        { ...(window.history.state || {}), overlay: idRef.current },
        ""
      );
    }

    const id = idRef.current;

    const onPop = () => {
      // Back from a popup opened on top of this one lands on our entry: stay open
      if (window.history.state?.overlay === id) return;
      if (idRef.current !== id) return;
      idRef.current = null;
      closeRef.current?.();
    };

    window.addEventListener("popstate", onPop);

    return () => {
      mounted.current -= 1;
      window.removeEventListener("popstate", onPop);

      setTimeout(() => {
        // Still open (effect re-ran) or already closed by Back: nothing to undo
        if (mounted.current > 0 || idRef.current !== id) return;
        idRef.current = null;
        if (window.history.state?.overlay === id) window.history.back();
      }, 0);
    };
  }, [open]);
}
