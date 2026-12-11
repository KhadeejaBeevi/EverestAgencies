// =====================================================
// INTERNAL CHAT PAGE - /chat  (open to every logged-in user)
// WhatsApp style: one-to-one and group chats, photos, stickers and
// emoji, reply, edit (15 min), delete for me / for everyone, seen ticks.
// Open a chat directly with /chat?with=<uid> or /chat?group=<chatId>
// =====================================================

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { onAuthStateChanged } from "firebase/auth";
import { collection, getDocs } from "firebase/firestore";
import { toast } from "react-toastify";
import {
  ArrowLeft,
  Ban,
  Check,
  CheckCheck,
  ChevronDown,
  Clock,
  Copy,
  CornerUpLeft,
  Download,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Pencil,
  Search,
  SendHorizontal,
  Smile,
  Trash2,
  Users,
  X,
} from "lucide-react";
import Banner from "../../components/Banner/Banner.jsx";
import ImageZoomViewer from "../../components/ImageZoomViewer/ImageZoomViewer.jsx";
import { auth, db } from "../../components/firebase";
import {
  EDIT_WINDOW_MS,
  chatIdFor,
  deleteForEveryone,
  deleteForMe,
  editMessage,
  isGroup,
  loadFullImage,
  markChatRead,
  messagePreview,
  otherParticipant,
  sendImage,
  sendMessage,
  toDate,
  userName,
  watchMessages,
  watchMyChats,
} from "./chatApi";
import { prepareImage } from "./imageUtils";
import StickerPicker, { StickerView } from "./StickerPicker.jsx";
import { Avatar, CreateGroupDialog, GroupAvatar, GroupInfoDialog } from "./GroupDialogs.jsx";
import "./Chat.css";

// ---------- formatting ----------

const sameDay = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const timeLabel = (d) => (d ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");

const dayLabel = (d) => {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (sameDay(d, today)) return "Today";
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
};

const listTimeLabel = (d) => {
  if (!d) return "";
  const label = dayLabel(d);
  return label === "Today" ? timeLabel(d) : label;
};

// Firebase error -> short reason for the toast
const reason = (err) =>
  err?.code === "permission-denied"
    ? "Firebase rules are blocking chat. Add the Chats rules in the Firebase console."
    : err?.code === "unavailable"
      ? "No internet connection"
      : err?.message || "Unknown error";

// Same colour for the same person's name in groups
const NAME_COLORS = ["#c2410c", "#7c3aed", "#0369a1", "#be185d", "#15803d", "#a16207", "#0f766e", "#b91c1c"];
const nameColor = (uid) => {
  let h = 0;
  for (const c of String(uid)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return NAME_COLORS[Math.abs(h) % NAME_COLORS.length];
};

const URL_RE = /(https?:\/\/[^\s]+)/g;

function Linkified({ text }) {
  return String(text)
    .split(URL_RE)
    .map((part, i) =>
      i % 2 === 1 ? (
        <a key={i} href={part} target="_blank" rel="noopener noreferrer">
          {part}
        </a>
      ) : (
        <React.Fragment key={i}>{part}</React.Fragment>
      )
    );
}

// ---------- page ----------

export default function Chat() {
  const [me, setMe] = useState(null);
  const [users, setUsers] = useState({});
  const [usersLoaded, setUsersLoaded] = useState(false);
  const [chats, setChats] = useState([]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  const [messages, setMessages] = useState([]);
  const [search, setSearch] = useState("");
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const [menuFor, setMenuFor] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [highlightId, setHighlightId] = useState(null);
  const [visible, setVisible] = useState(document.visibilityState === "visible");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pendingImages, setPendingImages] = useState([]); // [{ file, url }]
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [viewer, setViewer] = useState(null); // full image data URL
  const [loadingImage, setLoadingImage] = useState(null); // message id
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [showGroupInfo, setShowGroupInfo] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  const withParam = searchParams.get("with");
  const groupParam = searchParams.get("group");
  const activeKey = groupParam ? `g:${groupParam}` : withParam ? `u:${withParam}` : null;
  const activeChatId = groupParam || (me && withParam ? chatIdFor(me, withParam) : null);
  const activeChat = chats.find((c) => c.id === activeChatId) || null;
  const activeIsGroup = Boolean(groupParam);
  const activeUser = withParam ? users[withParam] : null;
  const chatExists = Boolean(activeChat);
  const notMember = activeIsGroup && chatsLoaded && !activeChat;

  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const fileRef = useRef(null);
  const stickToBottom = useRef(true);
  const lastChatId = useRef(null);
  const imageCache = useRef({});

  // ----- who am I -----
  useEffect(() => onAuthStateChanged(auth, (u) => setMe(u ? u.uid : null)), []);

  // ----- staff list -----
  useEffect(() => {
    if (!me) return;
    getDocs(collection(db, "Users"))
      .then((snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          map[d.id] = { id: d.id, ...d.data() };
        });
        setUsers(map);
      })
      .catch((err) => {
        console.error("Chat: users load failed", err);
        toast.error("Could not load users");
      })
      .finally(() => setUsersLoaded(true));
  }, [me]);

  // ----- my conversations (live) -----
  useEffect(() => {
    if (!me) return;
    return watchMyChats(
      me,
      (list) => {
        setChats(list);
        setChatsLoaded(true);
      },
      (err) => {
        console.error("Chat: chats listener failed", err);
        toast.error(`Could not load chats: ${reason(err)}`);
        setChatsLoaded(true);
      }
    );
  }, [me]);

  // ----- messages of the open conversation (live) -----
  useEffect(() => {
    setMessages([]);
    if (!activeChatId || !chatExists) return;
    return watchMessages(activeChatId, setMessages, (err) => {
      console.error("Chat: messages listener failed", err);
      toast.error(`Could not load messages: ${reason(err)}`);
    });
  }, [activeChatId, chatExists]);

  // ----- reset the composer when switching chats -----
  useEffect(() => {
    setReplyTo(null);
    setEditing(null);
    setMenuFor(null);
    setPickerOpen(false);
    setShowGroupInfo(false);
    setText("");
    setPendingImages((list) => {
      list.forEach((p) => URL.revokeObjectURL(p.url));
      return [];
    });
    stickToBottom.current = true;
  }, [activeKey]);

  // ----- seen / unread -----
  useEffect(() => {
    const onVis = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const myUnreadHere = activeChat?.unread?.[me] || 0;
  useEffect(() => {
    if (!activeChatId || !chatExists || !visible || myUnreadHere === 0) return;
    markChatRead(activeChatId, me).catch((err) => console.error("Chat: mark read failed", err));
  }, [activeChatId, chatExists, visible, myUnreadHere, me]);

  // ----- close menus on outside click -----
  useEffect(() => {
    if (!menuFor && !pickerOpen) return;
    const close = (e) => {
      if (menuFor && !e.target.closest(".ichat-menu, .ichat-menu-btn")) setMenuFor(null);
      if (pickerOpen && !e.target.closest(".ichat-picker, .ichat-picker-btn")) setPickerOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
    };
  }, [menuFor, pickerOpen]);

  // ----- visible messages -----
  const visibleMessages = useMemo(
    () => messages.filter((m) => !(m.deletedFor || []).includes(me)),
    [messages, me]
  );
  const messagesById = useMemo(() => {
    const map = {};
    messages.forEach((m) => {
      map[m.id] = m;
    });
    return map;
  }, [messages]);

  // ----- auto scroll -----
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const switched = lastChatId.current !== activeChatId;
    lastChatId.current = activeChatId;
    const last = visibleMessages[visibleMessages.length - 1];
    if (switched || stickToBottom.current || (last && last.senderId === me && last.pending)) {
      el.scrollTop = el.scrollHeight;
    }
  }, [visibleMessages, activeChatId, me]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  // ----- sidebar lists -----
  const q = search.trim().toLowerCase();
  const userMatches = (u) =>
    !q ||
    userName(u).toLowerCase().includes(q) ||
    String(u?.designation || "").toLowerCase().includes(q) ||
    String(u?.email || "").toLowerCase().includes(q);

  const chatRows = chats
    .map((c) => {
      if (isGroup(c)) return { chat: c, group: true, title: c.name || "Group", key: `g:${c.id}` };
      const user = users[otherParticipant(c, me)];
      return user && user.id !== me ? { chat: c, user, title: userName(user), key: `u:${user.id}` } : null;
    })
    .filter(Boolean)
    .filter((r) => (r.group ? !q || r.title.toLowerCase().includes(q) : userMatches(r.user)));

  const withChat = new Set(chats.filter((c) => !isGroup(c)).map((c) => otherParticipant(c, me)));
  const contactRows = Object.values(users)
    .filter((u) => u.id !== me && !withChat.has(u.id) && userMatches(u))
    .sort((a, b) => userName(a).localeCompare(userName(b)));

  const openUser = (uid) => setSearchParams({ with: uid });
  const openGroup = (id) => setSearchParams({ group: id });
  const closeChat = () => setSearchParams({});

  // Where a new message goes
  const target = () =>
    activeIsGroup
      ? { chatId: activeChatId, participants: activeChat.participants }
      : { chatId: activeChatId, participants: [me, withParam], direct: true };

  // ----- actions -----
  const canEdit = (m) =>
    m.senderId === me &&
    !m.deleted &&
    (m.kind || "text") === "text" &&
    Date.now() - (toDate(m.createdAt)?.getTime() || Date.now()) < EDIT_WINDOW_MS;

  const isLastMessage = (m) => activeChat?.lastMessage?.id === m.id;

  const startReply = (m) => {
    setEditing(null);
    setReplyTo(m);
    setMenuFor(null);
    inputRef.current?.focus();
  };

  const startEdit = (m) => {
    setReplyTo(null);
    setEditing(m);
    setText(m.text);
    setMenuFor(null);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const cancelCompose = () => {
    if (editing) setText("");
    setEditing(null);
    setReplyTo(null);
  };

  const copyText = async (m) => {
    setMenuFor(null);
    try {
      await navigator.clipboard.writeText(m.text);
      toast.success("Copied", { autoClose: 1200 });
    } catch {
      toast.error("Could not copy");
    }
  };

  // ----- photos -----
  const addImages = (files) => {
    const images = Array.from(files || []).filter((f) => f.type.startsWith("image/"));
    if (!images.length) {
      if (files?.length) toast.error("Only pictures can be sent");
      return;
    }
    setEditing(null);
    setPendingImages((list) => [...list, ...images.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, 10));
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const removePending = (idx) =>
    setPendingImages((list) => {
      URL.revokeObjectURL(list[idx].url);
      return list.filter((_, i) => i !== idx);
    });

  const openImage = async (m) => {
    const id = m.image?.imageId;
    if (!id) return;
    if (imageCache.current[id]) {
      setViewer(imageCache.current[id]);
      return;
    }
    setLoadingImage(m.id);
    try {
      const data = await loadFullImage(activeChatId, id);
      if (!data) throw new Error("Photo not found");
      imageCache.current[id] = data;
      setViewer(data);
    } catch (err) {
      console.error(err);
      toast.error(`Could not open the photo: ${reason(err)}`);
    } finally {
      setLoadingImage(null);
    }
  };

  const downloadImage = async (m) => {
    setMenuFor(null);
    const id = m.image?.imageId;
    try {
      const data = imageCache.current[id] || (await loadFullImage(activeChatId, id));
      if (!data) throw new Error("Photo not found");
      imageCache.current[id] = data;
      const a = document.createElement("a");
      a.href = data;
      a.download = `everest-chat-${id}.jpg`;
      a.click();
    } catch (err) {
      toast.error(`Could not download: ${reason(err)}`);
    }
  };

  // ----- send -----
  const submit = async () => {
    const body = text.trim();
    if (!me || !activeChatId || sending) return;
    if (activeIsGroup && !activeChat) return;

    if (editing) {
      const editTarget = editing;
      if (!body) return;
      if (body === editTarget.text) {
        cancelCompose();
        return;
      }
      if (!canEdit(editTarget)) {
        toast.error("Messages can only be edited within 15 minutes");
        cancelCompose();
        return;
      }
      setEditing(null);
      setText("");
      try {
        await editMessage({ chatId: activeChatId, msgId: editTarget.id, text: body, isLast: isLastMessage(editTarget) });
      } catch (err) {
        console.error(err);
        toast.error(`Could not edit the message: ${reason(err)}`);
      }
      return;
    }

    // Photos (the typed text becomes the caption of the last photo)
    if (pendingImages.length) {
      const images = pendingImages;
      const quoted = replyTo;
      setSending(true);
      try {
        for (let i = 0; i < images.length; i++) {
          const prepared = await prepareImage(images[i].file);
          const isLastImage = i === images.length - 1;
          await sendImage(me, target(), prepared, isLastImage ? body : "", i === 0 ? quoted : null);
        }
        images.forEach((p) => URL.revokeObjectURL(p.url));
        setPendingImages([]);
        setText("");
        setReplyTo(null);
        stickToBottom.current = true;
      } catch (err) {
        console.error(err);
        toast.error(`Photo not sent: ${reason(err)}`);
      } finally {
        setSending(false);
      }
      return;
    }

    if (!body) return;
    const quoted = replyTo;
    setReplyTo(null);
    setText("");
    stickToBottom.current = true;
    try {
      await sendMessage(me, target(), { kind: "text", text: body, replyTo: quoted });
    } catch (err) {
      console.error(err);
      toast.error(`Message not sent: ${reason(err)}`);
      setText(body);
      setReplyTo(quoted);
    }
  };

  const sendSticker = async (id) => {
    setPickerOpen(false);
    if (!me || !activeChatId || (activeIsGroup && !activeChat)) return;
    const quoted = replyTo;
    setReplyTo(null);
    stickToBottom.current = true;
    try {
      await sendMessage(me, target(), { kind: "sticker", sticker: id, replyTo: quoted });
    } catch (err) {
      console.error(err);
      toast.error(`Sticker not sent: ${reason(err)}`);
    }
  };

  const insertEmoji = (emoji) => {
    const el = inputRef.current;
    const start = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    setText(next);
    setTimeout(() => {
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = start + emoji.length;
    }, 0);
  };

  const onKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === "Escape") {
      setPickerOpen(false);
      cancelCompose();
    }
  };

  const onPaste = (e) => {
    const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith("image/"));
    if (files.length) {
      e.preventDefault();
      addImages(files);
    }
  };

  const confirmDelete = async (forEveryone) => {
    const m = deleteTarget;
    setDeleteTarget(null);
    if (!m) return;
    try {
      if (forEveryone) {
        await deleteForEveryone({ chatId: activeChatId, message: m, isLast: isLastMessage(m) });
      } else {
        await deleteForMe({ chatId: activeChatId, msgId: m.id, me });
      }
      if (replyTo?.id === m.id) setReplyTo(null);
      if (editing?.id === m.id) cancelCompose();
    } catch (err) {
      console.error(err);
      toast.error(`Could not delete the message: ${reason(err)}`);
    }
  };

  const jumpTo = (id) => {
    const el = document.getElementById(`ichat-msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightId(id);
    setTimeout(() => setHighlightId((h) => (h === id ? null : h)), 1500);
  };

  // Auto-grow the textarea
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [text, activeKey]);

  // ----- render helpers -----
  const nameOf = (uid) => (uid === me ? "You" : userName(users[uid]));

  // Seen = every other member opened the chat after the message was sent
  const renderTicks = (m) => {
    if (m.pending) return <Clock size={13} className="ichat-tick" />;
    const sent = toDate(m.createdAt);
    const others = (activeChat?.participants || []).filter((p) => p !== me);
    const seen =
      sent &&
      others.length > 0 &&
      others.every((p) => {
        const r = toDate(activeChat?.lastRead?.[p]);
        return r && sent <= r;
      });
    return seen ? (
      <CheckCheck size={15} className="ichat-tick ichat-tick-seen" />
    ) : (
      <Check size={15} className="ichat-tick" />
    );
  };

  const quoteFor = (m) => {
    if (!m.replyTo) return null;
    const live = messagesById[m.replyTo.id];
    const source = live || m.replyTo;
    const thumb = live && !live.deleted && live.kind === "image" ? live.image?.thumb : null;
    return (
      <button type="button" className="ichat-quote" onClick={() => jumpTo(m.replyTo.id)}>
        <span className="ichat-quote-main">
          <span className="ichat-quote-name" style={{ color: nameColor(m.replyTo.senderId) }}>
            {nameOf(m.replyTo.senderId)}
          </span>
          <span className="ichat-quote-text">
            {live?.deleted ? "This message was deleted" : messagePreview(source)}
          </span>
        </span>
        {thumb && <img className="ichat-quote-thumb" src={thumb} alt="" />}
      </button>
    );
  };

  const renderBody = (m) => {
    const mine = m.senderId === me;
    if (m.deleted) {
      return (
        <span className="ichat-deleted-text">
          <Ban size={14} />
          {mine ? "You deleted this message" : "This message was deleted"}
        </span>
      );
    }
    if (m.kind === "sticker") {
      return (
        <>
          {quoteFor(m)}
          <StickerView id={m.sticker} />
        </>
      );
    }
    if (m.kind === "image") {
      const w = Math.min(280, m.image?.w || 280);
      const ratio = m.image?.w && m.image?.h ? m.image.h / m.image.w : 0.75;
      return (
        <>
          {quoteFor(m)}
          <button
            type="button"
            className="ichat-photo"
            style={{ width: w, height: Math.min(Math.round(w * ratio), 360) }}
            onClick={() => openImage(m)}
            aria-label="Open photo"
          >
            <img src={m.image?.thumb} alt="" />
            {loadingImage === m.id && (
              <span className="ichat-photo-loading">
                <Loader2 size={28} className="ichat-spin" />
              </span>
            )}
          </button>
          {m.text && (
            <span className="ichat-text ichat-caption">
              <Linkified text={m.text} />
            </span>
          )}
        </>
      );
    }
    return (
      <>
        {quoteFor(m)}
        <span className="ichat-text">
          <Linkified text={m.text} />
        </span>
      </>
    );
  };

  const renderMessages = () => {
    const out = [];
    let prevDay = null;
    let prevSender = null;

    visibleMessages.forEach((m) => {
      const d = toDate(m.createdAt) || new Date();
      if (!prevDay || !sameDay(prevDay, d)) {
        out.push(
          <div key={`day-${m.id}`} className="ichat-day">
            <span>{dayLabel(d)}</span>
          </div>
        );
        prevSender = null;
      }
      prevDay = d;

      if (m.kind === "system") {
        out.push(
          <div key={m.id} id={`ichat-msg-${m.id}`} className="ichat-system">
            <span>{m.text}</span>
          </div>
        );
        prevSender = null;
        return;
      }

      const mine = m.senderId === me;
      const showName = activeIsGroup && !mine && prevSender !== m.senderId;
      prevSender = m.senderId;
      const sticker = m.kind === "sticker" && !m.deleted;
      const photo = m.kind === "image" && !m.deleted;

      out.push(
        <div
          key={m.id}
          id={`ichat-msg-${m.id}`}
          className={`ichat-row ${mine ? "ichat-row-mine" : ""} ${highlightId === m.id ? "ichat-row-flash" : ""} ${showName ? "ichat-row-first" : ""}`}
          onDoubleClick={() => !m.deleted && startReply(m)}
        >
          {activeIsGroup && !mine && (
            <div className="ichat-row-avatar">{showName && <Avatar user={users[m.senderId]} size={28} />}</div>
          )}

          <div
            className={`ichat-bubble ${mine ? "ichat-bubble-mine" : ""} ${m.deleted ? "ichat-bubble-deleted" : ""} ${sticker ? "ichat-bubble-sticker" : ""} ${photo ? "ichat-bubble-photo" : ""}`}
          >
            {!m.deleted && (
              <button
                type="button"
                className="ichat-menu-btn"
                aria-label="Message options"
                onClick={() => setMenuFor(menuFor === m.id ? null : m.id)}
              >
                <ChevronDown size={16} />
              </button>
            )}

            {showName && (
              <span className="ichat-sender" style={{ color: nameColor(m.senderId) }}>
                {userName(users[m.senderId])}
              </span>
            )}

            {renderBody(m)}

            <span className="ichat-meta">
              {m.edited && !m.deleted && <span className="ichat-edited">edited</span>}
              {timeLabel(d)}
              {mine && !m.deleted && renderTicks(m)}
            </span>

            {menuFor === m.id && (
              <div className={`ichat-menu ${mine ? "ichat-menu-mine" : ""}`}>
                <button type="button" onClick={() => startReply(m)}>
                  <CornerUpLeft size={15} /> Reply
                </button>
                {m.text && (m.kind || "text") === "text" && (
                  <button type="button" onClick={() => copyText(m)}>
                    <Copy size={15} /> Copy
                  </button>
                )}
                {m.kind === "image" && (
                  <button type="button" onClick={() => downloadImage(m)}>
                    <Download size={15} /> Download
                  </button>
                )}
                {canEdit(m) && (
                  <button type="button" onClick={() => startEdit(m)}>
                    <Pencil size={15} /> Edit
                  </button>
                )}
                <button
                  type="button"
                  className="ichat-menu-danger"
                  onClick={() => {
                    setMenuFor(null);
                    setDeleteTarget(m);
                  }}
                >
                  <Trash2 size={15} /> Delete
                </button>
              </div>
            )}
          </div>
        </div>
      );
    });

    return out;
  };

  const previewFor = (chat) => {
    const lm = chat.lastMessage;
    if (!lm) return "";
    if (lm.kind === "system") return lm.text;
    let prefix = "";
    if (lm.senderId === me) prefix = "You: ";
    else if (isGroup(chat)) prefix = `${userName(users[lm.senderId]).split(" ")[0]}: `;
    return prefix + messagePreview(lm);
  };

  const listTicks = (chat) => {
    const lm = chat.lastMessage;
    if (!lm || lm.senderId !== me || lm.deleted || lm.kind === "system") return null;
    const sent = toDate(lm.createdAt);
    const others = (chat.participants || []).filter((p) => p !== me);
    const seen =
      sent &&
      others.length > 0 &&
      others.every((p) => {
        const r = toDate(chat.lastRead?.[p]);
        return r && r >= sent;
      });
    return seen ? <CheckCheck size={14} className="ichat-tick-seen" /> : <Check size={14} />;
  };

  const groupMemberLine = (chat) => {
    const names = chat.participants
      .filter((p) => p !== me)
      .map((p) => userName(users[p]).split(" ")[0]);
    return ["You", ...names].join(", ");
  };

  const canSend = (text.trim() || pendingImages.length) && !sending;

  // ----- render -----
  return (
    <div className="ichat-page">
      <Banner />

      <div className={`ichat-shell ${activeKey ? "ichat-shell-open" : ""}`}>
        {/* ===== SIDEBAR ===== */}
        <div className="ichat-sidebar">
          <div className="ichat-sidebar-head">
            <h2>
              <MessageCircle size={20} /> Chats
            </h2>
            <button type="button" className="ichat-new-group" onClick={() => setShowNewGroup(true)}>
              <Users size={16} /> New group
            </button>
          </div>

          <div className="ichat-search">
            <Search size={16} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, group or designation"
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} aria-label="Clear search">
                <X size={15} />
              </button>
            )}
          </div>

          <div className="ichat-list">
            {!usersLoaded && <div className="ichat-empty">Loading…</div>}

            {chatRows.map(({ chat, user, group, title, key }) => {
              const unread = chat.unread?.[me] || 0;
              return (
                <button
                  type="button"
                  key={chat.id}
                  className={`ichat-item ${activeKey === key ? "ichat-item-active" : ""}`}
                  onClick={() => (group ? openGroup(chat.id) : openUser(user.id))}
                >
                  {group ? <GroupAvatar size={46} /> : <Avatar user={user} size={46} />}
                  <div className="ichat-item-body">
                    <div className="ichat-item-top">
                      <span className="ichat-item-name">{title}</span>
                      <span className={`ichat-item-time ${unread ? "ichat-item-time-unread" : ""}`}>
                        {listTimeLabel(toDate(chat.updatedAt))}
                      </span>
                    </div>
                    <div className="ichat-item-bottom">
                      <span className="ichat-item-preview">
                        {listTicks(chat)}
                        {previewFor(chat)}
                      </span>
                      {unread > 0 && <span className="ichat-badge">{unread > 99 ? "99+" : unread}</span>}
                    </div>
                  </div>
                </button>
              );
            })}

            {usersLoaded && contactRows.length > 0 && (
              <div className="ichat-section">{chatRows.length ? "Start a new chat" : "Staff"}</div>
            )}

            {contactRows.map((u) => (
              <button
                type="button"
                key={u.id}
                className={`ichat-item ${activeKey === `u:${u.id}` ? "ichat-item-active" : ""}`}
                onClick={() => openUser(u.id)}
              >
                <Avatar user={u} size={46} />
                <div className="ichat-item-body">
                  <span className="ichat-item-name">{userName(u)}</span>
                  <span className="ichat-item-preview">{u.designation || u.email || ""}</span>
                </div>
              </button>
            ))}

            {usersLoaded && chatRows.length === 0 && contactRows.length === 0 && (
              <div className="ichat-empty">Nothing found</div>
            )}
          </div>
        </div>

        {/* ===== CONVERSATION ===== */}
        <div
          className={`ichat-main ${dragOver ? "ichat-main-drag" : ""}`}
          onDragOver={(e) => {
            if (!activeKey || notMember) return;
            if (Array.from(e.dataTransfer?.types || []).includes("Files")) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false);
          }}
          onDrop={(e) => {
            if (!activeKey || notMember) return;
            e.preventDefault();
            setDragOver(false);
            addImages(e.dataTransfer?.files);
          }}
        >
          {!activeKey ? (
            <div className="ichat-placeholder">
              <MessageCircle size={56} />
              <h3>Everest Chat</h3>
              <p>Pick a colleague or group on the left, or create a new group.</p>
            </div>
          ) : notMember ? (
            <div className="ichat-placeholder">
              <Users size={56} />
              <h3>Not available</h3>
              <p>You are not a member of this group.</p>
              <button type="button" className="ichat-btn-primary" onClick={closeChat}>
                Back to chats
              </button>
            </div>
          ) : (
            <>
              <div className="ichat-head">
                <button type="button" className="ichat-back" onClick={closeChat} aria-label="Back">
                  <ArrowLeft size={20} />
                </button>
                {activeIsGroup ? (
                  <button type="button" className="ichat-head-btn" onClick={() => activeChat && setShowGroupInfo(true)}>
                    <GroupAvatar size={40} />
                    <div className="ichat-head-info">
                      <span className="ichat-head-name">{activeChat?.name || "Group"}</span>
                      <span className="ichat-head-sub">
                        {activeChat ? groupMemberLine(activeChat) : "…"} · tap for group info
                      </span>
                    </div>
                  </button>
                ) : (
                  <div className="ichat-head-btn">
                    <Avatar user={activeUser} size={40} />
                    <div className="ichat-head-info">
                      <span className="ichat-head-name">{usersLoaded ? userName(activeUser) : "…"}</span>
                      {activeUser?.designation && <span className="ichat-head-sub">{activeUser.designation}</span>}
                    </div>
                  </div>
                )}
              </div>

              <div className="ichat-messages" ref={scrollRef} onScroll={onScroll}>
                {visibleMessages.length === 0 && (
                  <div className="ichat-empty-chat">
                    {chatExists ? "No messages" : `Say hello to ${userName(activeUser)} 👋`}
                  </div>
                )}
                {renderMessages()}
              </div>

              {dragOver && <div className="ichat-drop-hint">Drop pictures to send</div>}

              <div className="ichat-composer">
                {pickerOpen && <StickerPicker onEmoji={insertEmoji} onSticker={sendSticker} />}

                {(replyTo || editing) && (
                  <div className="ichat-compose-bar">
                    {editing ? <Pencil size={16} /> : <CornerUpLeft size={16} />}
                    <div className="ichat-compose-bar-body">
                      <span className="ichat-quote-name">
                        {editing ? "Edit message" : `Replying to ${replyTo.senderId === me ? "yourself" : nameOf(replyTo.senderId)}`}
                      </span>
                      <span className="ichat-quote-text">{editing ? editing.text : messagePreview(replyTo)}</span>
                    </div>
                    <button type="button" onClick={cancelCompose} aria-label="Cancel">
                      <X size={18} />
                    </button>
                  </div>
                )}

                {pendingImages.length > 0 && (
                  <div className="ichat-pending">
                    {pendingImages.map((p, i) => (
                      <div key={p.url} className="ichat-pending-item">
                        <img src={p.url} alt="" />
                        {!sending && (
                          <button type="button" onClick={() => removePending(i)} aria-label="Remove picture">
                            <X size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                    <span className="ichat-pending-note">
                      {sending ? "Sending…" : `${pendingImages.length} picture${pendingImages.length > 1 ? "s" : ""} · type a caption or press send`}
                    </span>
                  </div>
                )}

                <div className="ichat-input-row">
                  <button
                    type="button"
                    className="ichat-icon-btn ichat-picker-btn"
                    onClick={() => setPickerOpen((o) => !o)}
                    aria-label="Emoji and stickers"
                    disabled={Boolean(editing)}
                  >
                    <Smile size={22} />
                  </button>
                  <button
                    type="button"
                    className="ichat-icon-btn"
                    onClick={() => fileRef.current?.click()}
                    aria-label="Send pictures"
                    disabled={Boolean(editing) || sending}
                  >
                    <ImageIcon size={22} />
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      addImages(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={onKeyDown}
                    onPaste={onPaste}
                    placeholder={pendingImages.length ? "Add a caption" : "Type a message"}
                    maxLength={4000}
                  />
                  <button
                    type="button"
                    className="ichat-send"
                    onClick={submit}
                    disabled={!canSend}
                    aria-label={editing ? "Save" : "Send"}
                  >
                    {sending ? (
                      <Loader2 size={20} className="ichat-spin" />
                    ) : editing ? (
                      <Check size={20} />
                    ) : (
                      <SendHorizontal size={20} />
                    )}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* ===== DELETE DIALOG ===== */}
      {deleteTarget && (
        <div className="ichat-modal-backdrop" onClick={() => setDeleteTarget(null)}>
          <div className="ichat-modal" onClick={(e) => e.stopPropagation()}>
            <h4>Delete message?</h4>
            <div className="ichat-modal-actions">
              {deleteTarget.senderId === me && (
                <button type="button" className="ichat-modal-danger" onClick={() => confirmDelete(true)}>
                  Delete for everyone
                </button>
              )}
              <button type="button" className="ichat-modal-danger" onClick={() => confirmDelete(false)}>
                Delete for me
              </button>
              <button type="button" onClick={() => setDeleteTarget(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showNewGroup && (
        <CreateGroupDialog
          me={me}
          users={users}
          onClose={() => setShowNewGroup(false)}
          onCreated={(id) => {
            setShowNewGroup(false);
            openGroup(id);
          }}
        />
      )}

      {showGroupInfo && activeChat && (
        <GroupInfoDialog
          me={me}
          chat={activeChat}
          users={users}
          onClose={() => setShowGroupInfo(false)}
          onLeft={() => {
            setShowGroupInfo(false);
            closeChat();
          }}
        />
      )}

      {viewer && <ImageZoomViewer src={viewer} alt="Photo" onClose={() => setViewer(null)} />}
    </div>
  );
}
