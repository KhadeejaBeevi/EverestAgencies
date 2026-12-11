// =====================================================
// CHAT ALERTS (mounted once in App.jsx, on every staff page)
// When a new chat message arrives:
//  - plays /notification.mp3
//  - shows a WhatsApp-style pop-up (bottom right) with the sender and
//    message; "Reply" opens the chat. Not shown when that chat is open.
//  - when the browser tab is in the background, also shows a system
//    notification (needs the user's permission, asked on first click)
// Also keeps the unread total for the header badge (useChatUnreadTotal).
// =====================================================

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { onAuthStateChanged } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { MessageCircle, Users, X } from "lucide-react";
import { auth, db } from "../../components/firebase";
import { isGroup, messagePreview, otherParticipant, userInitials, userName, watchMyChats } from "./chatApi";
import "./ChatMessageAlert.css";

// ---- tiny shared store for the unread total ----
let unreadTotal = 0;
const listeners = new Set();
const setUnreadTotal = (n) => {
  if (n === unreadTotal) return;
  unreadTotal = n;
  listeners.forEach((l) => l());
};
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const useChatUnreadTotal = () => useSyncExternalStore(subscribe, () => unreadTotal);

const POPUP_SECONDS = 8;
const MAX_POPUPS = 3;

// "group=<id>" or "with=<uid>" for the chat open in this location
const openKeyOf = (loc) => {
  const sp = new URLSearchParams(loc.search);
  if (sp.get("group")) return `group=${sp.get("group")}`;
  if (sp.get("with")) return `with=${sp.get("with")}`;
  return null;
};

const shorten = (text, n = 140) => (text.length > n ? `${text.slice(0, n)}…` : text);

// ---- alert component ----
export default function ChatMessageAlert() {
  const location = useLocation();
  const navigate = useNavigate();
  const locationRef = useRef(location);
  locationRef.current = location;
  // navigate changes on every page change; keep the listener running anyway
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // [{ chatId, from, user, text, count }]
  const [popups, setPopups] = useState([]);
  const timers = useRef({});

  const dismiss = (chatId) => {
    clearTimeout(timers.current[chatId]);
    delete timers.current[chatId];
    setPopups((list) => list.filter((p) => p.chatId !== chatId));
  };

  const openChat = (p) => {
    dismiss(p.chatId);
    navigate(p.link);
  };

  useEffect(() => {
    // ----- sound: browsers only allow it after the user has clicked the page once -----
    const audio = new Audio("/notification.mp3");
    audio.preload = "auto";

    const unlock = () => {
      audio.muted = true;
      audio
        .play()
        .then(() => {
          audio.pause();
          audio.currentTime = 0;
        })
        .catch(() => {})
        .finally(() => {
          audio.muted = false;
        });

      if ("Notification" in window && Notification.permission === "default") {
        Notification.requestPermission().catch(() => {});
      }

      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);

    const playSound = (volume = 1) => {
      try {
        audio.volume = volume;
        audio.currentTime = 0;
        audio.play().catch(() => {});
      } catch {
        // ignore
      }
    };

    // ----- sender names / photos -----
    const people = {};
    const personOf = async (uid) => {
      if (!people[uid]) {
        try {
          const snap = await getDoc(doc(db, "Users", uid));
          people[uid] = snap.exists() ? { id: uid, ...snap.data() } : { id: uid };
        } catch {
          people[uid] = { id: uid };
        }
      }
      return people[uid];
    };

    const systemNotify = (title, text, chatId, link) => {
      if (!("Notification" in window) || Notification.permission !== "granted") return;
      try {
        const n = new Notification(title, {
          body: shorten(text, 200),
          icon: "/everestlogo.png",
          tag: `everest-chat-${chatId}`,
        });
        n.onclick = () => {
          window.focus();
          navigateRef.current(link);
          n.close();
        };
      } catch {
        // Some mobile browsers only allow notifications from a service worker
      }
    };

    // popup: { chatId, link, key, title, user, group, text }
    const showPopup = (popup, added) => {
      const { chatId } = popup;
      setPopups((list) => {
        const existing = list.find((p) => p.chatId === chatId);
        const next = existing
          ? list.map((p) => (p.chatId === chatId ? { ...p, ...popup, count: p.count + added } : p))
          : [...list, { ...popup, count: added }];
        return next.slice(-MAX_POPUPS);
      });

      clearTimeout(timers.current[chatId]);
      timers.current[chatId] = setTimeout(() => {
        delete timers.current[chatId];
        setPopups((list) => list.filter((p) => p.chatId !== chatId));
      }, POPUP_SECONDS * 1000);
    };

    // ----- watch my chats -----
    let stopChats = null;

    const stopAuth = onAuthStateChanged(auth, (user) => {
      stopChats?.();
      stopChats = null;
      setUnreadTotal(0);
      setPopups([]);
      if (!user) return;

      const me = user.uid;
      let first = true;
      const prev = {};

      stopChats = watchMyChats(
        me,
        (chats) => {
          let total = 0;

          chats.forEach((chat) => {
            const unread = chat.unread?.[me] || 0;
            total += unread;

            const before = prev[chat.id] || 0;
            prev[chat.id] = unread;
            if (first || unread <= before) return;

            const lm = chat.lastMessage;
            if (!lm || lm.senderId === me) return;

            const group = isGroup(chat);
            const from = lm.senderId || otherParticipant(chat, me);
            const key = group ? `group=${chat.id}` : `with=${otherParticipant(chat, me)}`;
            const link = `/chat?${key}`;
            const loc = locationRef.current;
            const tabVisible = document.visibilityState === "visible";
            const chatOpen = loc.pathname === "/chat" && openKeyOf(loc) === key;

            // Chat already open on screen: just a soft sound, like WhatsApp
            if (chatOpen && tabVisible) {
              playSound(0.4);
              return;
            }

            playSound(1);
            personOf(from).then((person) => {
              const preview = lm.kind === "system" ? lm.text : messagePreview(lm);
              const text = group && lm.kind !== "system" ? `${userName(person)}: ${preview}` : preview;
              const title = group ? chat.name || "Group" : userName(person);
              showPopup({ chatId: chat.id, link, key, title, user: person, group, text }, unread - before);
              if (!tabVisible) systemNotify(title, text, chat.id, link);
            });
          });

          first = false;
          setUnreadTotal(total);
        },
        (err) => console.error("Chat alert listener failed", err)
      );
    });

    const timerMap = timers.current;
    return () => {
      stopAuth();
      stopChats?.();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      Object.values(timerMap).forEach(clearTimeout);
      audio.pause();
    };
  }, []);

  // Hide pop-ups for a chat as soon as the user opens it
  const openKey = location.pathname === "/chat" ? openKeyOf(location) : null;
  const shown = popups.filter((p) => p.key !== openKey);

  if (shown.length === 0) return null;

  return (
    <div className="ichat-popups" role="status" aria-live="polite">
      {shown.map((p) => (
        <div key={p.chatId} className="ichat-popup" onClick={() => openChat(p)}>
          <div className="ichat-popup-avatar">
            {p.group ? (
              <Users size={22} />
            ) : p.user?.photo ? (
              <img src={p.user.photo} alt="" />
            ) : (
              userInitials(p.user)
            )}
          </div>

          <div className="ichat-popup-body">
            <div className="ichat-popup-title">
              <MessageCircle size={14} />
              <span className="ichat-popup-name">{p.title}</span>
              {p.count > 1 && <span className="ichat-popup-count">{p.count} new</span>}
            </div>
            <div className="ichat-popup-text">{shorten(p.text)}</div>
            <button
              type="button"
              className="ichat-popup-reply"
              onClick={(e) => {
                e.stopPropagation();
                openChat(p);
              }}
            >
              Reply
            </button>
          </div>

          <button
            type="button"
            className="ichat-popup-close"
            aria-label="Dismiss"
            onClick={(e) => {
              e.stopPropagation();
              dismiss(p.chatId);
            }}
          >
            <X size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
