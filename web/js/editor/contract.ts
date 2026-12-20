// The Edit redesign's data contract: fields and routes the server doesn't have
// yet, named exactly as agreed so they can be swapped for real shared/ types and server routes later with no
// call-site change. Every field here is optional on the shapes that carry it; every reader gives a sensible
// default. No fallback routes: a call made before the server branch merges just fails normally.
import { post } from "../api.js";
import type { EditItem } from "/shared/edit.js";
import type { Shot } from "/shared/types.js";

export type SoundRole = "voice" | "effect" | "room" | "music" | "foley";
export type SoundStatus = "draft" | "approved" | "rejected";

// Extra fields a library/timeline audio item may carry, beyond shared/edit.ts's EditItem and MediaEntry.
export interface SoundExtra {
  tie?: { to: string; offset: number } | null;
  orphan?: boolean;
  role?: SoundRole;
  status?: SoundStatus;
  flag?: string | null;
  prompt?: string;
}

// A timeline item with the extra fields above, until shared/edit.ts's EditItem carries them itself.
export type SoundItem = EditItem & SoundExtra;

export interface CastVoice {
  id: string;
  name: string;
  owner?: string;
}
// A cast member with the field above, until shared/types.ts's Character carries it itself. (Character already has
// an unused `voice?: unknown` — not this field; left alone rather than repurposed, since nothing reads it today.)
export interface CastX {
  ttsVoice?: CastVoice | null;
}

// voice: vo; effect/room: sfx (room only once something sets role explicitly, e.g. the sfx route below); music:
// song or an imported audio upload. Anything else falls back to effect rather than guessing music on it.
export function roleOf(item: { role?: SoundRole; origin?: string; type?: string }): SoundRole {
  if (item.role) return item.role;
  if (item.origin === "vo") return "voice";
  if (item.origin === "song") return "music";
  if (item.origin === "upload" && item.type === "audio") return "music";
  return "effect";
}

// A main-track clip whose shot has a newer approved take than the one placed here (the Inspector's new-take
// compare, and the timeline's small amber dot) — detected by comparing files, never by anything the item itself
// remembers, since a take doesn't record which frame or file it was placed from.
export function hasNewTake(it: EditItem, shot: Shot | undefined): boolean {
  return !!(
    it.type === "video" &&
    shot &&
    shot.clip.status === "approved" &&
    shot.clip.file &&
    shot.clip.file !== it.file
  );
}

export function setItemStatus(pid: string, itemId: string, status: SoundStatus, reason?: string) {
  return post(`/api/projects/${encodeURIComponent(pid)}/edit/items/${encodeURIComponent(itemId)}/status`, {
    status,
    reason,
  });
}

export function setCastVoice(pid: string, charId: string, voice: CastVoice) {
  return post(`/api/projects/${encodeURIComponent(pid)}/cast/${encodeURIComponent(charId)}/voice`, voice);
}

// A line may carry ElevenLabs direction in square brackets, e.g. "[quietly] Up you get." — kept exactly as typed
// in Shot.vo, stripped only for display (Frames' line row). One function, so it's a single swap-out
// once the server branch adds the shared version.
export const stripDirections = (text: string) =>
  text
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

// Mirrors shared/clips.ts's VO_LINE exactly (that regex isn't exported there), so editing one spoken line in place
// (Voices tab) never disturbs anything else in the shot's vo box: another line, a "(off)" mark, or a
// bare narration part with no speaker prefix at all. A small, flagged duplication — collapse into one function once
// a shared serializer exists.
const VO_LINE = /^\s*([A-Za-z][\w .'-]{0,40}?)\s*(\(off\))?\s*:\s*["“]?(.+?)["”]?\s*$/i;

// Replaces the text of the `index`-th spoken line in `vo` (0-based, in the same order shared/clips.ts's
// spokenLines parses them — skipping empty or "—"/"-" parts exactly as it does), leaving every other part, its
// speaker, its "(off)" mark and the whitespace around every separator untouched. `vo` unchanged if `index` is out
// of range.
export function setSpokenLine(vo: string, index: number, newText: string): string {
  const raw = String(vo || "").split(/\s+\/\s+/);
  let parsed = -1;
  const next = raw.map(part => {
    const m = VO_LINE.exec(part);
    const text = (m ? m[3] : part).trim();
    if (!text || text === "—" || text === "-") return part; // spokenLines skips this part entirely
    parsed++;
    if (parsed !== index) return part;
    return m ? `${m[1].trim()}${m[2] ? ` ${m[2]}` : ""}: "${newText}"` : newText;
  });
  return next.join(" / ");
}

export interface SfxRequest {
  text: string;
  kind: "effect" | "room";
  at: number;
  tieTo?: string;
}
// Returns the placed audio item (a LibItem-shaped object plus whatever EditItem fields the server sets).
export function requestSfx(pid: string, req: SfxRequest) {
  return post(`/api/projects/${encodeURIComponent(pid)}/edit/sfx`, req);
}

// Video-conditioned foley: a model watches the clip itself and times its sound to it. materialHint
// is optional - real, full-size materials only, never a motion description. Every returned sample lands muted;
// pick one with the item's own mute checkbox.
export interface FoleyRequest {
  clipId: string;
  materialHint?: string;
  numSamples?: number;
  model?: "mirelo" | "mmaudio";
}
export function requestFoley(pid: string, req: FoleyRequest) {
  return post(`/api/projects/${encodeURIComponent(pid)}/edit/foley`, req);
}
