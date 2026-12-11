// =====================================================
// INTERNAL CHAT - Firestore data layer
//
// Chats/{chatId}
//   type:         "direct" (default, id = "uidA_uidB") | "group" (random id)
//   participants: [uid, ...]
//   name, admins: [uid], createdBy, createdAt      (groups only)
//   lastMessage:  { id, kind, text, senderId, createdAt, edited, deleted }
//   updatedAt:    timestamp   (sorts the chat list)
//   unread:       { [uid]: number }
//   lastRead:     { [uid]: timestamp }
//
// Chats/{chatId}/Messages/{msgId}
//   kind:      "text" | "image" | "sticker" | "system"
//   senderId, text (message, image caption, or system line), createdAt
//   image:     { imageId, thumb, w, h }   small preview inside the message
//   sticker:   sticker id (see stickers.js)
//   replyTo:   { id, kind, text, senderId } | null
//   edited, editedAt, deleted, deletedAt, deletedFor: [uid]
//
// Chats/{chatId}/Images/{imageId}
//   data (full-size JPEG data URL, < 1 MB), senderId, createdAt
//   Loaded only when someone opens the photo.
// =====================================================

import { db } from "../../components/firebase";
import {
  collection,
  doc,
  getDoc,
  writeBatch,
  updateDoc,
  serverTimestamp,
  increment,
  arrayUnion,
  query,
  where,
  orderBy,
  limitToLast,
  onSnapshot,
} from "firebase/firestore";
import { stickerLabel } from "./stickers";

// Like WhatsApp: your own text messages can be edited for 15 minutes.
export const EDIT_WINDOW_MS = 15 * 60 * 1000;

const MESSAGE_LIMIT = 300;
export const MAX_GROUP_SIZE = 100;

export const chatIdFor = (a, b) => [a, b].sort().join("_");

export const isGroup = (chat) => chat?.type === "group";

export const otherParticipant = (chat, me) =>
  (chat.participants || []).find((p) => p !== me) || me;

export const toDate = (ts) => (ts && typeof ts.toDate === "function" ? ts.toDate() : null);

// One line describing a message, for the chat list, quotes and pop-ups
export const messagePreview = (m) => {
  if (!m) return "";
  if (m.deleted) return "🚫 This message was deleted";
  if (m.kind === "image") return `📷 ${m.text || "Photo"}`;
  if (m.kind === "sticker") return `${stickerLabel(m.sticker)} sticker`;
  return m.text || "";
};

// ---------- listeners ----------

// Every chat the user is part of, newest first (sorted in the browser,
// so no composite Firestore index is needed).
export function watchMyChats(uid, onChange, onError) {
  const q = query(collection(db, "Chats"), where("participants", "array-contains", uid));

  return onSnapshot(
    q,
    (snap) => {
      const chats = snap.docs.map((d) => ({
        id: d.id,
        ...d.data({ serverTimestamps: "estimate" }),
      }));
      chats.sort(
        (a, b) => (toDate(b.updatedAt)?.getTime() || 0) - (toDate(a.updatedAt)?.getTime() || 0)
      );
      onChange(chats);
    },
    onError
  );
}

export function watchMessages(chatId, onChange, onError) {
  const q = query(
    collection(db, "Chats", chatId, "Messages"),
    orderBy("createdAt"),
    limitToLast(MESSAGE_LIMIT)
  );

  return onSnapshot(
    q,
    { includeMetadataChanges: true },
    (snap) => {
      onChange(
        snap.docs.map((d) => ({
          id: d.id,
          ...d.data({ serverTimestamps: "estimate" }),
          pending: d.metadata.hasPendingWrites,
        }))
      );
    },
    onError
  );
}

export async function loadFullImage(chatId, imageId) {
  const snap = await getDoc(doc(db, "Chats", chatId, "Images", imageId));
  return snap.exists() ? snap.data().data : null;
}

// ---------- sending ----------

const lastMessageOf = (msgId, me, msg) => ({
  id: msgId,
  kind: msg.kind,
  text: msg.text || "",
  sticker: msg.sticker || null,
  senderId: me,
  createdAt: serverTimestamp(),
  edited: false,
  deleted: false,
});

// Adds the message + chat summary to a batch. chatExtra: other chat fields
// changed in the same step (so the chat document is written only once).
// target: { chatId, participants, direct: boolean }
function addMessage(batch, me, target, msg, chatExtra = {}) {
  const chatRef = doc(db, "Chats", target.chatId);
  const msgRef = doc(collection(chatRef, "Messages"));

  batch.set(msgRef, {
    kind: msg.kind || "text",
    senderId: me,
    text: msg.text || "",
    image: msg.image || null,
    sticker: msg.sticker || null,
    replyTo: msg.replyTo
      ? {
          id: msg.replyTo.id,
          kind: msg.replyTo.kind || "text",
          text: msg.replyTo.kind === "text" || !msg.replyTo.kind ? msg.replyTo.text || "" : messagePreview(msg.replyTo),
          senderId: msg.replyTo.senderId,
        }
      : null,
    edited: false,
    deleted: false,
    deletedFor: [],
    createdAt: serverTimestamp(),
  });

  const unread = {};
  target.participants.filter((p) => p !== me).forEach((p) => {
    unread[p] = increment(1);
  });

  const summary = {
    updatedAt: serverTimestamp(),
    lastMessage: lastMessageOf(msgRef.id, me, { kind: msg.kind || "text", ...msg }),
    unread,
    lastRead: { [me]: serverTimestamp() },
  };
  if (target.direct) summary.participants = [...target.participants].sort();

  // merge: true deep-merges the maps, so other people's counters stay.
  batch.set(chatRef, { ...summary, ...chatExtra }, { merge: true });
  return msgRef;
}

export async function sendMessage(me, target, msg) {
  const batch = writeBatch(db);
  addMessage(batch, me, target, msg);
  await batch.commit();
}

// image: { full, thumb, w, h } from imageUtils.prepareImage
export async function sendImage(me, target, image, caption, replyTo) {
  const batch = writeBatch(db);
  const imageRef = doc(collection(db, "Chats", target.chatId, "Images"));

  batch.set(imageRef, { data: image.full, senderId: me, createdAt: serverTimestamp() });
  addMessage(batch, me, target, {
    kind: "image",
    text: caption || "",
    image: { imageId: imageRef.id, thumb: image.thumb, w: image.w, h: image.h },
    replyTo,
  });

  await batch.commit();
}

// ---------- editing / deleting ----------

export async function editMessage({ chatId, msgId, text, isLast }) {
  const batch = writeBatch(db);

  batch.update(doc(db, "Chats", chatId, "Messages", msgId), {
    text,
    edited: true,
    editedAt: serverTimestamp(),
  });

  if (isLast) {
    batch.update(doc(db, "Chats", chatId), {
      "lastMessage.text": text,
      "lastMessage.edited": true,
    });
  }

  await batch.commit();
}

export async function deleteForEveryone({ chatId, message, isLast }) {
  const batch = writeBatch(db);

  batch.update(doc(db, "Chats", chatId, "Messages", message.id), {
    text: "",
    image: null,
    sticker: null,
    replyTo: null,
    deleted: true,
    deletedAt: serverTimestamp(),
  });

  if (message.image?.imageId) {
    batch.delete(doc(db, "Chats", chatId, "Images", message.image.imageId));
  }

  if (isLast) {
    batch.update(doc(db, "Chats", chatId), {
      "lastMessage.text": "",
      "lastMessage.deleted": true,
    });
  }

  await batch.commit();
}

export function deleteForMe({ chatId, msgId, me }) {
  return updateDoc(doc(db, "Chats", chatId, "Messages", msgId), {
    deletedFor: arrayUnion(me),
  });
}

export function markChatRead(chatId, me) {
  return updateDoc(doc(db, "Chats", chatId), {
    [`unread.${me}`]: 0,
    [`lastRead.${me}`]: serverTimestamp(),
  });
}

// ---------- groups ----------
// Every change also posts a small grey "system" line in the chat.

const listNames = (uids, users) => uids.map((u) => userName(users[u])).join(", ");

export async function createGroup({ me, name, members, users }) {
  const chatRef = doc(collection(db, "Chats"));
  const participants = [me, ...members.filter((m) => m !== me)];
  const batch = writeBatch(db);

  addMessage(
    batch,
    me,
    { chatId: chatRef.id, participants },
    {
      kind: "system",
      text: `${userName(users[me])} created the group "${name}" and added ${listNames(members, users)}`,
    },
    { type: "group", name, participants, admins: [me], createdBy: me, createdAt: serverTimestamp() }
  );

  await batch.commit();
  return chatRef.id;
}

export async function renameGroup({ me, chat, name, users }) {
  const batch = writeBatch(db);
  addMessage(
    batch,
    me,
    { chatId: chat.id, participants: chat.participants },
    { kind: "system", text: `${userName(users[me])} renamed the group to "${name}"` },
    { name }
  );
  await batch.commit();
}

export async function addGroupMembers({ me, chat, members, users }) {
  const participants = [...chat.participants, ...members.filter((m) => !chat.participants.includes(m))];
  const batch = writeBatch(db);
  addMessage(
    batch,
    me,
    { chatId: chat.id, participants },
    { kind: "system", text: `${userName(users[me])} added ${listNames(members, users)}` },
    { participants }
  );
  await batch.commit();
}

export async function removeGroupMember({ me, chat, member, users }) {
  const participants = chat.participants.filter((p) => p !== member);
  const batch = writeBatch(db);
  addMessage(
    batch,
    me,
    { chatId: chat.id, participants },
    { kind: "system", text: `${userName(users[me])} removed ${userName(users[member])}` },
    { participants, admins: (chat.admins || []).filter((a) => a !== member) }
  );
  await batch.commit();
}

export async function setGroupAdmin({ me, chat, member, makeAdmin, users }) {
  const admins = makeAdmin
    ? [...new Set([...(chat.admins || []), member])]
    : (chat.admins || []).filter((a) => a !== member);
  const batch = writeBatch(db);
  addMessage(
    batch,
    me,
    { chatId: chat.id, participants: chat.participants },
    {
      kind: "system",
      text: makeAdmin
        ? `${userName(users[me])} made ${userName(users[member])} a group admin`
        : `${userName(users[me])} removed ${userName(users[member])} as group admin`,
    },
    { admins }
  );
  await batch.commit();
}

export async function leaveGroup({ me, chat, users }) {
  const participants = chat.participants.filter((p) => p !== me);
  let admins = (chat.admins || []).filter((a) => a !== me);
  // Last admin leaving: the longest-standing member becomes admin
  if (admins.length === 0 && participants.length > 0) admins = [participants[0]];

  const batch = writeBatch(db);
  addMessage(
    batch,
    me,
    { chatId: chat.id, participants },
    { kind: "system", text: `${userName(users[me])} left` },
    { participants, admins }
  );
  await batch.commit();
}

// ---------- display helpers for Users/{uid} ----------

export const userName = (u) =>
  u ? `${u.firstName || ""} ${u.lastName || ""}`.trim() || u.email || "User" : "User";

export const initialsOf = (name) => {
  const parts = String(name || "").split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "?";
};

export const userInitials = (u) => initialsOf(userName(u));
