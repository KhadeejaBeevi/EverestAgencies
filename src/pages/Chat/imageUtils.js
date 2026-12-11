// Shrinks a photo in the browser so it fits in a Firestore document
// (1 MB limit), plus a small preview for the chat bubble.

const MAX_FULL_CHARS = 900 * 1024; // data URL length, safely under 1 MB
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;

const loadImage = (file) =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This file is not a picture the browser can open"));
    };
    img.src = url;
  });

const render = (img, maxSide, quality) => {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff"; // transparent PNGs get a white background
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { data: canvas.toDataURL("image/jpeg", quality), w, h };
};

export async function prepareImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("Only pictures can be sent");
  if (file.size > MAX_SOURCE_BYTES) throw new Error("Picture is too large (max 25 MB)");

  const img = await loadImage(file);

  let side = 1600;
  let quality = 0.82;
  let full = render(img, side, quality);
  while (full.data.length > MAX_FULL_CHARS && side > 400) {
    if (quality > 0.55) quality -= 0.1;
    else side = Math.round(side * 0.8);
    full = render(img, side, quality);
  }
  if (full.data.length > MAX_FULL_CHARS) throw new Error("Could not make the picture small enough");

  const thumb = render(img, 360, 0.6);

  return { full: full.data, thumb: thumb.data, w: full.w, h: full.h };
}
