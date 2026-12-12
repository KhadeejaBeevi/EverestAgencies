import { useEffect, useRef } from "react";
import { signOut } from "firebase/auth";
import { auth } from "./firebase";

const IDLE_TIME = 40 * 60 * 1000; 

export default function IdleLogout() {
  const timer = useRef(null);

  const logout = async () => {
    // Already logged out by hand: nothing to do, and no alert.
    if (!auth.currentUser) return;

    try {
      await signOut(auth);

      alert("You have been logged out due to inactivity.");

      window.location.href = "/";
    } catch (error) {
      console.error("Logout Error:", error);
      
    }
  };

  const resetTimer = () => {
    clearTimeout(timer.current);
    if (!auth.currentUser) return;

    timer.current = setTimeout(logout, IDLE_TIME);
  };

  useEffect(() => {
    const events = [
      "mousemove",
      "mousedown",
      "keypress",
      "scroll",
      "touchstart",
      "click",
    ];

    events.forEach((event) =>
      window.addEventListener(event, resetTimer)
    );

    resetTimer();

    return () => {
      clearTimeout(timer.current);

      events.forEach((event) =>
        window.removeEventListener(event, resetTimer)
      );
    };
  }, []);

  return null;
}