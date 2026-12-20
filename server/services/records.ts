// The outcome and prompt-edit records written alongside film changes. Generation records are made
// by recordGeneration in projects.ts (the one way to spend). Each helper queues its row on the film being changed, so
// it is saved in the same transaction as the change itself.
import { MOCK } from "../config.js";
import crypto from "node:crypto";
import { insertOutcome, insertPromptEdit, insertUploadGeneration, type OutcomeKind } from "../store/records.js";
import { HttpError } from "../lib/http.js";
import type { RejectReasonSaved } from "../../shared/types.js";
import { saveWith } from "./save-with.js";
import type { Film } from "../../shared/types.js";

// kind of item for the records: a location's still is a "still".
export const recordKind = (kind: string) => (kind === "loc" ? "still" : kind);

export function noteOutcome(
  p: Film,
  itemKind: string,
  itemId: string | number,
  file: string | null,
  kind: OutcomeKind,
  extra: { reason?: string; note?: string } = {},
) {
  saveWith(p, () =>
    insertOutcome({
      film: p.id,
      itemKind: recordKind(itemKind),
      itemId: String(itemId),
      file,
      kind,
      mock: MOCK,
      ...extra,
    }),
  );
}

// A picture uploaded onto a card (never a crop made in the app): saved with the film. If that card's
// prompt was copied in the last 24 h it is a Gemini-app picture; otherwise a plain upload (store/records.ts).
export function noteUpload(p: Film, itemKind: string, itemId: string | number, file: string, buffer: Buffer) {
  saveWith(p, () =>
    insertUploadGeneration({
      film: p.id,
      kind: recordKind(itemKind),
      itemId: String(itemId),
      planVersion: p.planVersion || null,
      style: p.style || null,
      outputFile: file,
      outputSha256: crypto.createHash("sha256").update(buffer).digest("hex"),
      mock: MOCK,
    }),
  );
}

// ---------- prompts ----------
export interface PromptSlot {
  itemKind: string;
  itemId: string;
  field: string;
  text: string;
  hasResult: boolean;
}

// Every prompt a film holds, with whether its item already has a generated or uploaded result.
export function promptSlots(p: Film): PromptSlot[] {
  const out: PromptSlot[] = [];
  const add = (itemKind: string, itemId: string, field: string, text: unknown, hasResult: boolean) =>
    out.push({ itemKind, itemId, field, text: typeof text === "string" ? text : "", hasResult });
  for (const l of p.locations || []) add("loc", l.id, "prompt", l.prompt, !!l.still?.file);
  for (const s of p.shots || []) {
    add("kf", String(s.id), "prompt", s.prompt, !!s.frame?.file);
    add("end", String(s.id), "endPrompt", s.endPrompt, !!s.end?.file);
    add("clip", String(s.id), "motion", s.motion, !!s.clip?.file);
  }
  const people = [{ ...p.character, id: "main" }, ...(p.cast || [])];
  for (const c of people) add("sheet", String(c.id), "sheetPrompt", c.sheetPrompt, !!c.sheet);
  for (const x of p.props || []) add("prop", String(x.id), "sheetPrompt", x.sheetPrompt, !!x.sheet);
  return out;
}

// Prompts that differ between two versions of a film (a new item isn't an edit).
export function changedPrompts(before: Film, after: Film): (PromptSlot & { before: string })[] {
  const was = new Map(promptSlots(before).map(s => [`${s.itemKind}:${s.itemId}:${s.field}`, s]));
  const changed: (PromptSlot & { before: string })[] = [];
  for (const s of promptSlots(after)) {
    const old = was.get(`${s.itemKind}:${s.itemId}:${s.field}`);
    if (old && old.text !== s.text) changed.push({ ...s, hasResult: old.hasResult, before: old.text });
  }
  return changed;
}

export function notePromptEdits(next: Film, cur: Film, by: "human" | "plan", planVersion: string | null = null) {
  for (const c of changedPrompts(cur, next))
    saveWith(next, () =>
      insertPromptEdit({
        film: next.id,
        itemKind: recordKind(c.itemKind),
        itemId: c.itemId,
        field: c.field,
        before: c.before,
        after: c.text,
        by,
        hadResult: c.hasResult,
        planVersion,
        mock: MOCK,
      }),
    );
}

type Rejectable = { file: string | null; rejected?: string | null; rejectReason?: RejectReasonSaved | null };

// Reject, with its reason, as one write (December): the caller has already checked there's a file to reject, so
// this only has to say no to an empty reason - never a rejection with nothing on record about why. Kept on the
// picture or clip itself (so a refresh still shows it) and on the outcome row, both in the same transaction.
export function applyReject(
  p: Film,
  target: Rejectable,
  file: string,
  itemKind: string,
  itemId: string | number,
  reason: string | undefined,
) {
  const text = (reason || "").trim();
  if (!text) throw new HttpError(400, "A rejection needs a reason.");
  target.rejected = file;
  target.rejectReason = { reason: text };
  noteOutcome(p, itemKind, itemId, file, "rejected", { reason: text });
}

// Undo reject: the picture or clip is just unmarked again, and the outcome log says so.
export function undoReject(
  p: Film,
  target: Rejectable,
  itemKind: string,
  itemId: string | number,
  noun: "picture" | "clip",
) {
  if (!target.file || target.rejected !== target.file) throw new HttpError(409, `This ${noun} isn't rejected.`);
  target.rejected = null;
  target.rejectReason = null;
  noteOutcome(p, itemKind, itemId, target.file, "unrejected");
}
