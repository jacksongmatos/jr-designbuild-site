/* Text helpers shared by the 3D and the photo avatar (no heavy imports here). */

// Speakable text: no markdown, no URLs, no emoji noise.
export function speakable(text) {
  return String(text || "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_#`>]+/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function sentences(text) {
  const s = speakable(text);
  if (!s) return [];
  return (s.match(/[^.!?]+[.!?]+["')\]]?|[^.!?]+$/g) || [s]).map((x) => x.trim()).filter(Boolean);
}
