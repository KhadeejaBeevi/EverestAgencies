import React, { useRef, useState } from "react";
import { toast } from "react-toastify";
import { ArrowDown, ArrowUp, Columns2, Copy, GripVertical, Heading, Image, Minus, MousePointerClick, MoveVertical, Trash2, Type } from "lucide-react";
import { uploadAttachment } from "./emailApi";

const escape = (text) =>
  String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const lines = (text) => escape(text).replace(/\n/g, "<br>");
const safeUrl = (url) => (/^(https?:\/\/|mailto:|tel:)/i.test(url.trim()) ? escape(url.trim()) : "");

const TYPES = {
  heading: { label: "Heading", icon: Heading, make: { text: "Heading", align: "left" } },
  text: { label: "Text", icon: Type, make: { text: "Write your text here.", align: "left" } },
  image: { label: "Image", icon: Image, make: { url: "", alt: "", link: "" } },
  button: { label: "Button", icon: MousePointerClick, make: { text: "Contact us", link: "https://", align: "center" } },
  columns: { label: "Two columns", icon: Columns2, make: { left: "Left text", right: "Right text" } },
  divider: { label: "Line", icon: Minus, make: {} },
  spacer: { label: "Space", icon: MoveVertical, make: { height: 24 } },
};

let counter = 0;
const newBlock = (type, values) => ({ id: `b${Date.now()}_${counter++}`, type, ...TYPES[type].make, ...values });

export const newDesign = () => ({
  color: "#1d4ed8",
  blocks: [
    newBlock("heading", { text: "Your headline", align: "center" }),
    newBlock("text", { text: "Dear {{name}},\n\nWrite your message for {{company}} here." }),
    newBlock("button"),
    newBlock("text", { text: "Regards,\nEverest Agencies" }),
  ],
});

const blockHtml = (b, color) => {
  switch (b.type) {
    case "heading":
      return `<h1 style="margin:0;font-size:26px;line-height:1.3;color:${color};text-align:${b.align}">${lines(b.text)}</h1>`;
    case "text":
      return `<p style="margin:0;font-size:15px;line-height:1.6;text-align:${b.align}">${lines(b.text)}</p>`;
    case "image": {
      const src = safeUrl(b.url);
      if (!src) return "";
      const img = `<img src="${src}" alt="${escape(b.alt)}" style="display:block;width:100%;max-width:560px;height:auto;border:0">`;
      return safeUrl(b.link) ? `<a href="${safeUrl(b.link)}">${img}</a>` : img;
    }
    case "button":
      return `<div style="text-align:${b.align}"><a href="${safeUrl(b.link) || "#"}" style="display:inline-block;padding:12px 28px;background:${color};color:#ffffff;font-weight:bold;text-decoration:none;border-radius:6px">${lines(b.text)}</a></div>`;
    case "columns":
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>` +
        [b.left, b.right].map((t) => `<td width="50%" valign="top" style="padding:0 8px;font-size:15px;line-height:1.6">${lines(t)}</td>`).join("") + `</tr></table>`;
    case "divider":
      return `<div style="border-top:1px solid #d5dce5"></div>`;
    default:
      return `<div style="height:${Number(b.height) || 0}px"></div>`;
  }
};

// Tables with inline styles: the only layout every mail app shows correctly.
export const designHtml = ({ blocks, color }) =>
  `<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;font-family:Arial,sans-serif;color:#1e293b">` +
  blocks.map((b) => `<tr><td style="padding:${b.type === "spacer" ? 0 : "10px 20px"}">${blockHtml(b, /^#[0-9a-f]{6}$/i.test(color) ? color : "#1d4ed8")}</td></tr>`).join("") +
  `</table>`;

function BlockFields({ block, change }) {
  const [busy, setBusy] = useState(false);
  const input = (key, label, props = {}) => (
    <label>{label}<input value={block[key]} onChange={(e) => change({ [key]: e.target.value })} {...props} /></label>
  );
  const area = (key, label) => (
    <label>{label}<textarea rows={4} value={block[key]} onChange={(e) => change({ [key]: e.target.value })} /></label>
  );
  const align = (
    <label>Position
      <select value={block.align} onChange={(e) => change({ align: e.target.value })}>
        <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
      </select>
    </label>
  );
  const upload = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      if (!/\.(png|jpe?g)$/i.test(file.name)) throw new Error("Choose a JPG or PNG image.");
      change({ url: (await uploadAttachment(file)).url });
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  switch (block.type) {
    case "heading": return <>{input("text", "Heading")}{align}</>;
    case "text": return <>{area("text", "Text")}{align}</>;
    case "button": return <>{input("text", "Button text")}{input("link", "Opens this link")}{align}</>;
    case "columns": return <>{area("left", "Left")}{area("right", "Right")}</>;
    case "spacer": return input("height", "Height", { type: "number", min: 4, max: 200 });
    case "image": return (
      <>
        <label className="em-btn">{busy ? "Uploading..." : "Upload image"}
          <input type="file" hidden accept=".jpg,.jpeg,.png" disabled={busy} onChange={(e) => { upload(e.target.files[0]); e.target.value = ""; }} />
        </label>
        {input("url", "Or web address of the image")}
        {input("alt", "Description")}
        {input("link", "Opens this link (optional)")}
      </>
    );
    default: return null;
  }
}

export default function BlockBuilder({ design, onChange }) {
  const { blocks } = design;
  const [selected, setSelected] = useState(null);
  const [over, setOver] = useState(null); // position where a dragged block would land
  const dragging = useRef(null); // { type } from the palette, or { from } index

  const setBlocks = (next) => onChange({ ...design, blocks: next });
  const add = (type, at = blocks.length) => {
    const block = newBlock(type);
    setBlocks([...blocks.slice(0, at), block, ...blocks.slice(at)]);
    setSelected(block.id);
  };
  const move = (from, to) => {
    const next = [...blocks];
    const [block] = next.splice(from, 1);
    next.splice(to > from ? to - 1 : to, 0, block);
    setBlocks(next);
  };
  const drop = (at) => {
    const drag = dragging.current;
    dragging.current = null;
    setOver(null);
    if (drag?.type) add(drag.type, at);
    else if (drag) move(drag.from, at);
  };
  const startDrag = (event, value) => {
    dragging.current = value;
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData("text/plain", "block"); // Firefox needs data to start a drag
  };
  // Upper half of a block: land before it. Lower half: after it.
  const position = (event, i) => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2 ? i + 1 : i;
  };

  return (
    <div className="em-builder">
      <div>
        <div className="em-palette" aria-label="Add a block">
          {Object.entries(TYPES).map(([type, { label, icon }]) => (
            <button type="button" key={type} draggable onDragStart={(e) => startDrag(e, { type })}
              onDragEnd={() => setOver(null)} onClick={() => add(type)}>
              {React.createElement(icon, { size: 16 })} {label}
            </button>
          ))}
          <label className="em-color">Colour
            <input type="color" value={design.color} onChange={(e) => onChange({ ...design, color: e.target.value })} />
          </label>
        </div>
        <p className="em-muted">Drag a block into the list, or click it. Drag blocks to change their order.</p>

        <ol className="em-blocks" onDragOver={(e) => { if (dragging.current) { e.preventDefault(); if (!blocks.length) setOver(0); } }}
          onDrop={(e) => { e.preventDefault(); drop(over ?? blocks.length); }}>
          {blocks.length === 0 && <li className="em-empty">Drop the first block here.</li>}
          {blocks.map((b, i) => (
            <li key={b.id} className={`${over === i ? "em-over" : ""} ${over === i + 1 && i === blocks.length - 1 ? "em-over-end" : ""}`}
              onDragOver={(e) => { if (dragging.current) setOver(position(e, i)); }}>
              <div className="em-block-head" draggable onDragStart={(e) => startDrag(e, { from: i })} onDragEnd={() => setOver(null)}>
                <GripVertical size={16} />
                <button type="button" className="em-block-name" aria-expanded={selected === b.id}
                  onClick={() => setSelected(selected === b.id ? null : b.id)}>
                  <strong>{TYPES[b.type].label}</strong> <span>{b.text || b.left || b.alt || ""}</span>
                </button>
                <button type="button" className="em-icon" aria-label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp size={15} /></button>
                <button type="button" className="em-icon" aria-label="Move down" disabled={i === blocks.length - 1} onClick={() => move(i, i + 2)}><ArrowDown size={15} /></button>
                <button type="button" className="em-icon" aria-label="Duplicate" onClick={() =>
                  setBlocks([...blocks.slice(0, i + 1), { ...b, id: newBlock(b.type).id }, ...blocks.slice(i + 1)])}><Copy size={15} /></button>
                <button type="button" className="em-icon" aria-label="Remove" onClick={() => setBlocks(blocks.filter((x) => x !== b))}><Trash2 size={15} /></button>
              </div>
              {selected === b.id && (
                <div className="em-block-fields">
                  <BlockFields block={b} change={(values) => setBlocks(blocks.map((x) => (x.id === b.id ? { ...x, ...values } : x)))} />
                </div>
              )}
            </li>
          ))}
        </ol>
      </div>
      <iframe title="Email preview" sandbox="" srcDoc={designHtml(design)} />
    </div>
  );
}
