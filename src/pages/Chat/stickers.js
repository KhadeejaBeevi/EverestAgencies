// =====================================================
// CHAT STICKERS - our own set, no images needed.
// "office" stickers are drawn as colourful badges (see Chat.css
// .ichat-sticker-badge); "emoji" stickers are a large emoji.
// A message stores only the sticker id.
// =====================================================

export const OFFICE_STICKERS = [
  { id: "thank-you", emoji: "🙏", label: "Thank you", from: "#22c55e", to: "#15803d" },
  { id: "noted", emoji: "📝", label: "Noted", from: "#38bdf8", to: "#0369a1" },
  { id: "done", emoji: "✅", label: "Done", from: "#34d399", to: "#047857" },
  { id: "approved", emoji: "👍", label: "Approved", from: "#60a5fa", to: "#1d4ed8" },
  { id: "urgent", emoji: "⚠️", label: "Urgent", from: "#f87171", to: "#b91c1c" },
  { id: "on-my-way", emoji: "🚗", label: "On my way", from: "#fbbf24", to: "#b45309" },
  { id: "call-me", emoji: "📞", label: "Call me", from: "#a78bfa", to: "#6d28d9" },
  { id: "checking", emoji: "🔍", label: "Checking", from: "#94a3b8", to: "#334155" },
  { id: "meeting", emoji: "🗓️", label: "Meeting now", from: "#f472b6", to: "#be185d" },
  { id: "lunch", emoji: "🍱", label: "Lunch break", from: "#fb923c", to: "#c2410c" },
  { id: "good-morning", emoji: "☀️", label: "Good morning", from: "#fde047", to: "#ca8a04" },
  { id: "good-night", emoji: "🌙", label: "Good night", from: "#818cf8", to: "#3730a3" },
  { id: "well-done", emoji: "🏆", label: "Well done", from: "#facc15", to: "#a16207" },
  { id: "congrats", emoji: "🎉", label: "Congratulations", from: "#e879f9", to: "#a21caf" },
  { id: "welcome", emoji: "👋", label: "Welcome", from: "#2dd4bf", to: "#0f766e" },
  { id: "sorry", emoji: "😔", label: "Sorry", from: "#cbd5e1", to: "#475569" },
  { id: "payment-done", emoji: "💰", label: "Payment done", from: "#4ade80", to: "#166534" },
  { id: "dispatched", emoji: "🚚", label: "Dispatched", from: "#f59e0b", to: "#92400e" },
];

export const EMOJI_STICKERS = [
  "😀", "😂", "🤣", "😊", "😍", "🥰", "😎", "🤩", "🤔", "😮", "😴", "😢",
  "😭", "😡", "🤯", "🥳", "👍", "👏", "🙌", "💪", "🤝", "🙏", "👌", "✌️",
  "❤️", "🔥", "💯", "⭐", "🎉", "🎂", "☕", "🌹",
].map((e) => ({ id: `e:${e}`, emoji: e }));

const BY_ID = Object.fromEntries([...OFFICE_STICKERS, ...EMOJI_STICKERS].map((s) => [s.id, s]));

export const getSticker = (id) => BY_ID[id] || null;

export const stickerLabel = (id) => {
  const s = getSticker(id);
  if (!s) return "🏷️";
  return s.label ? `${s.emoji} ${s.label}` : s.emoji;
};

// Emoji the user can insert into a text message
export const EMOJI_KEYBOARD = [
  "😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "😉", "😊", "😇",
  "🥰", "😍", "🤩", "😘", "😋", "😛", "😜", "🤪", "🤗", "🤭", "🤫", "🤔",
  "😐", "😑", "😶", "🙄", "😏", "😬", "😌", "😔", "😪", "😴", "😷", "🤒",
  "🥵", "🥶", "😵", "🤯", "🥳", "😎", "🤓", "😕", "😟", "🙁", "😮", "😲",
  "😳", "🥺", "😦", "😧", "😨", "😰", "😥", "😢", "😭", "😱", "😖", "😣",
  "😞", "😓", "😩", "😫", "😤", "😡", "😠", "🤬", "👍", "👎", "👌", "✌️",
  "🤞", "🤝", "🙏", "👏", "🙌", "💪", "👋", "👉", "👈", "👆", "👇", "✋",
  "❤️", "🧡", "💛", "💚", "💙", "💜", "🖤", "💔", "💯", "🔥", "⭐", "✨",
  "🎉", "🎊", "🎂", "🎁", "☕", "🍵", "🍱", "🍕", "🌹", "🌸", "☀️", "🌙",
  "✅", "❌", "⚠️", "❓", "❗", "📌", "📎", "📝", "📞", "📷", "💰", "🚚",
];
