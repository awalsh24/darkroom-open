// Shared between the Voices tab (Voice.tsx — the cast list, the script) and the Inspector (the voice picker and a
// selected line's controls, both in the right panel now, extending the "right panel follows the selection" pattern
// to casting): the cast + legacy-speaker rows, and who has a voice already. Pure, so both sides compute the same
// thing from the same film at render time rather than one holding state the other has to stay in sync with.
import { castOf, nameOf } from "/shared/cast.js";
import type { Character, Film } from "../../../shared/types.js";
import type { Line } from "./model.js";
import type { CastX, CastVoice } from "./contract.js";
import { money } from "../util.js";

export const DELIVERY: [number, string][] = [
  [0, "Expressive"],
  [0.5, "Natural"],
  [1, "Steady"],
];

// Starter is 30,000 characters a month for $5: a sixth of a cent a character, shown so a take's size is clear.
const STARTER_PER_CHAR = 5 / 30000;
export const priceOfChars = (chars: number) =>
  chars * STARTER_PER_CHAR < 0.01 ? "under 1¢" : money(chars * STARTER_PER_CHAR);

export interface CastRow {
  key: string;
  label: string;
  charId: string | null; // null for a legacy row — a speaker the lines couldn't match to anyone in the cast
}
// Who speaks a line: the character's id when the line names one, else the name as written.
export const speakerKey = (l: Pick<Line, "charId" | "speaker">) => l.charId || `name:${l.speaker}`;

// Every real character, plus a row for any speaker name the lines couldn't match to one of them.
export function castRows(film: Film, lines: Line[]): CastRow[] {
  const cast = castOf(film);
  const matched = new Set(cast.map(c => c.id));
  const legacyKeys = [...new Map(lines.filter(l => !l.charId).map(l => [speakerKey(l), l.speaker])).entries()];
  return [
    ...cast.map(c => ({ key: c.id!, label: nameOf(c), charId: c.id! })),
    ...legacyKeys.filter(([k]) => !matched.has(k)).map(([key, label]) => ({ key, label, charId: null })),
  ];
}
const castVoice = (film: Film, charId: string): CastVoice | null | undefined =>
  (castOf(film).find(x => x.id === charId) as (Character & CastX) | undefined)?.ttsVoice;

export function voiceNameOf(film: Film, legacyVoices: Record<string, CastVoice>, row: CastRow): string | null {
  if (row.charId) return castVoice(film, row.charId)?.name ?? legacyVoices[row.charId]?.name ?? null;
  return legacyVoices[row.key]?.name ?? null;
}
export function voiceIdOf(film: Film, legacyVoices: Record<string, CastVoice>, row: CastRow): string | null {
  if (row.charId) return castVoice(film, row.charId)?.id ?? legacyVoices[row.charId]?.id ?? null;
  return legacyVoices[row.key]?.id ?? null;
}
