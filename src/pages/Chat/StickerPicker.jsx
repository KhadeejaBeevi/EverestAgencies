import React, { useState } from "react";
import { EMOJI_KEYBOARD, EMOJI_STICKERS, OFFICE_STICKERS, getSticker } from "./stickers";

// A sticker as shown in a message (or in the picker)
export function StickerView({ id, small = false }) {
  const s = getSticker(id);
  if (!s) return <span className="ichat-sticker-emoji">🏷️</span>;

  if (!s.label) {
    return <span className={`ichat-sticker-emoji ${small ? "ichat-sticker-small" : ""}`}>{s.emoji}</span>;
  }

  return (
    <span
      className={`ichat-sticker-badge ${small ? "ichat-sticker-small" : ""}`}
      style={{ background: `linear-gradient(135deg, ${s.from}, ${s.to})` }}
    >
      <span className="ichat-sticker-badge-emoji">{s.emoji}</span>
      <span className="ichat-sticker-badge-label">{s.label}</span>
    </span>
  );
}

// Emoji (inserted into the text) and stickers (sent straight away)
export default function StickerPicker({ onEmoji, onSticker }) {
  const [tab, setTab] = useState("emoji");

  return (
    <div className="ichat-picker">
      <div className="ichat-picker-tabs">
        <button
          type="button"
          className={tab === "emoji" ? "ichat-picker-tab-active" : ""}
          onClick={() => setTab("emoji")}
        >
          😀 Emoji
        </button>
        <button
          type="button"
          className={tab === "stickers" ? "ichat-picker-tab-active" : ""}
          onClick={() => setTab("stickers")}
        >
          🏷️ Stickers
        </button>
      </div>

      <div className="ichat-picker-body">
        {tab === "emoji" ? (
          <div className="ichat-emoji-grid">
            {EMOJI_KEYBOARD.map((e) => (
              <button type="button" key={e} onClick={() => onEmoji(e)}>
                {e}
              </button>
            ))}
          </div>
        ) : (
          <>
            <div className="ichat-picker-section">Office</div>
            <div className="ichat-sticker-grid">
              {OFFICE_STICKERS.map((s) => (
                <button type="button" key={s.id} onClick={() => onSticker(s.id)} title={s.label}>
                  <StickerView id={s.id} small />
                </button>
              ))}
            </div>
            <div className="ichat-picker-section">Emoji</div>
            <div className="ichat-sticker-grid ichat-sticker-grid-emoji">
              {EMOJI_STICKERS.map((s) => (
                <button type="button" key={s.id} onClick={() => onSticker(s.id)}>
                  <StickerView id={s.id} small />
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
