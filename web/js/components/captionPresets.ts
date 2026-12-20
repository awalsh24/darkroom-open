// Caption styles saved locally to reuse on another film (CapCut-style presets), the same kind of convenience as
// RefPane's own open/closed flag: a browser-local list, not a film field, since a saved look belongs to the browser it was saved in, not
// to one project. Never touches the server; nothing here is lost by switching films, only by switching browsers.
import { CAPTION_STYLE_FIELDS, type CaptionStyle, type TextStyle } from "/shared/edit.js";

const KEY = "darkroom.captionPresets";

export interface CaptionPreset {
  id: string;
  name: string;
  style: CaptionStyle;
}

function readAll(): CaptionPreset[] {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return []; // a private window, or storage cleared: no saved presets, not an error
  }
}
function writeAll(list: CaptionPreset[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // can't be saved here; the style itself still applies to this caption
  }
}

export const listCaptionPresets = (): CaptionPreset[] => readAll();

// Only the look, never the words or which item it came from.
export const styleOf = (tx: Partial<TextStyle>): CaptionStyle =>
  Object.fromEntries(CAPTION_STYLE_FIELDS.map(k => [k, tx[k]])) as CaptionStyle;

export function saveCaptionPreset(name: string, style: CaptionStyle): CaptionPreset {
  const list = readAll(),
    clean = name.trim() || "Untitled style";
  const existing = list.find(p => p.name === clean);
  const preset: CaptionPreset = { id: existing?.id || `cp${Date.now()}`, name: clean, style };
  writeAll(existing ? list.map(p => (p.id === preset.id ? preset : p)) : [...list, preset]);
  return preset;
}
export function deleteCaptionPreset(id: string) {
  writeAll(readAll().filter(p => p.id !== id));
}
