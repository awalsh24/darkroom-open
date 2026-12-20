// What each API route accepts. Anything else is refused at the door with a plain message, so services can trust their
// input. These are checks on shape only: rules about a film (budget, approvals) stay in the services.
import { z } from "zod";
import { EVENT_LIMITS, EVENT_NAMES } from "../shared/events.js";

const text = z.string();
const file = text.min(1);
const dataUrl = text.startsWith("data:", "That isn't a file.");
const charId = text.nullish();
const itemId = z.union([text, z.number()]);

export const FrameKind = z.enum(["loc", "kf", "end", "mid0", "mid1", "mid2", "sheet", "prop"]);
export const AddMidFrame = z.object({ at: z.coerce.number().int().min(0) });
export const UseFollowingAsEnd = z.object({ following: itemId });
// The Edit step. The timeline itself is checked by shared/edit.ts's rules when it's saved.
// label: what this save shows as in the Edit page's history — "Edit" for a normal autosave, "Undo"
// or "Redo" when the page is walking that history itself, through the same save path.
export const EditSave = z.object({
  timeline: z.looseObject({ tracks: z.array(z.looseObject({})), items: z.array(z.looseObject({})) }),
  label: text.min(1).max(60).optional(),
});
export const EditVoice = z.object({
  text: text.min(1),
  voice: file,
  model: text.optional(),
  stability: z.number().min(0).max(1).optional(),
  shotId: itemId.nullish(),
});
export const EditSetVoice = z.object({
  char: file,
  voice: z.object({ id: file, name: text, owner: text.optional() }),
});
// The character's own voice route: same shape as EditSetVoice's inner `voice`, flattened - the
// character comes from the URL (:charId), not the body.
export const CastSetVoice = z.object({ id: file, name: text, owner: text.optional() });
// A sound's approval/rejection. The item comes from the URL (:itemId).
export const EditItemStatus = z.object({ status: z.enum(["approved", "rejected"]), reason: text.optional() });
// Manual sound-effect/room-bed generation on the Edit page, the same provider call and
// placement logic the sound pass will use.
export const EditSfx = z.object({
  text: text.min(1),
  kind: z.enum(["effect", "room"]),
  at: z.number().min(0),
  tieTo: file.optional(),
});
// Video-conditioned foley: the Edit page's own route and the generate_foley_draft MCP tool both call
// editor.addFoley with this shape.
export const EditFoley = z.object({
  clipId: file,
  materialHint: text.optional(),
  numSamples: z.number().int().min(1).max(4).optional(),
  model: z.enum(["mirelo", "mmaudio"]).optional(),
});
export const EditTranscribe = z.object({ file });
// A text item's render pictures, one per caption segment (word-by-word highlight): plain text sends exactly one,
// the same as before.
export const EditRender = z.object({
  texts: z
    .array(z.object({ id: file, frames: z.array(z.object({ image: dataUrl, dur: z.number().min(0) })).min(1) }))
    .optional(),
});
export const NewFilm = z.object({ title: text.optional(), carryFrom: text.nullish() });
export const CopyLook = z.object({ from: file });
export const Rename = z.object({ title: text.trim().min(1, "A film needs a name.") });
export const Pdf = z.object({ pdf: text });
export const Picture = z.object({ image: text });
export const CharacterPicture = z.object({ image: text, char: charId });
export const CharacterFile = z.object({ file, char: charId });
export const CharacterId = z.object({ char: charId });
export const SheetGenerate = z.object({ char: charId, note: text.optional() });
export const SheetFile = z.object({ file });
export const RefFile = z.object({ file });
export const Song = z.object({ audio: dataUrl, name: text.optional(), dur: z.coerce.number().optional() });
export const StyleRef = z.object({ kind: text.nullish(), itemId: itemId.nullish() });

export const Generate = z.object({
  mode: z.enum(["new", "edit", "zoom", "copy"]).optional(),
  note: text.optional(),
  crop: text.nullish(),
});
export const Copied = z.object({ note: text.optional() });
export const Upload = z.object({
  image: text,
  label: text.optional(),
  crop: z.object({ from: text, box: z.unknown() }).nullish(),
});
// Move things inside a picture. Coordinates are fractions of the picture (0-1), the same convention
// crop's box already uses, so the server does the one conversion to real pixels.
const fraction = z.number().min(0).max(1);
export const MoveSegment = z.object({
  point: z.object({ x: fraction, y: fraction }).optional(),
  word: text.optional(),
});
export const Move = z.object({
  maskFile: file,
  place: z.object({ x: z.number(), y: z.number(), scale: z.number().positive() }),
  blend: z.boolean().optional(),
  // What the page saw on this picture before Move was opened (its file and rev): a change landing in between (an
  // upload, a restore) is refused rather than silently overwritten.
  expectedFile: file,
  expectedRev: z.coerce.number().int(),
});
export const FrameAction = z.object({
  action: z.enum(["approve", "unapprove", "reject", "unreject", "clear", "restore", "keep"]),
  file: text.optional(),
  reason: text.optional(),
});
export const SheetKind = z.enum(["sheet", "prop"]);
export const ViewOwner = z.enum(["char", "loc"]);
export const ViewAdd = z.object({ view: text.min(1) });
export const ViewUpload = z.object({ image: text, view: text.optional() });
export const SheetAction = z.object({
  action: z.enum(["reject", "unreject", "keep"]),
  reason: text.optional(),
});
export const ClipAction = z.object({
  action: z.enum([
    "approve",
    "unapprove",
    "reject",
    "unreject",
    "use",
    "clear",
    "rematte",
    "useSuggestion",
    "makeStill",
    "keep",
  ]),
  file: text.optional(),
  reason: text.optional(),
});
export const EndFrame = z.object({
  action: z.enum(["generate", "upload", "clear", "use"]),
  image: text.optional(),
});
// A clip's own crop (the clip-card equivalent of a picture's Upload{crop}): `from` is the clip to crop - its
// current file, or, cropping a crop again, the original it was first cropped from (clip.crop.from).
export const ClipCrop = z.object({
  from: file,
  box: z.object({ x: fraction, y: fraction, w: fraction, h: fraction }),
});

// "Act it out": a take attached as a shot's motion reference. video is a data URL, the way a picture
// upload is (Upload, above); token is set only for a phone upload, scoped by capture.ts to one shot.
export const Reference = z.object({
  video: dataUrl,
  source: z.enum(["laptop", "phone", "upload"]),
  token: text.optional(),
});
export const ReferenceTrim = z.object({
  trimStart: z.coerce.number().min(0),
  trimEnd: z.coerce.number().min(0),
});
export const ReadyName = z.object({ name: file });
export const RetryPlatform = z.object({ platform: z.enum(["tiktok", "instagram", "youtube"]) });
export const Publish = z.object({ platforms: z.array(text).optional(), scheduleAt: text.nullish() });
export const PlanApply = z.object({ replace: z.boolean().optional() });

// The page sends the whole film back. Its fields are merged by name in projects.ts, which keeps only what the page
// owns, so this checks the parts that would break a save and lets the rest through.
export const PageSave = z.looseObject({
  title: text.optional(),
  shots: z.array(z.looseObject({})).optional(),
  locations: z.array(z.looseObject({})).optional(),
  cast: z.array(z.looseObject({})).optional(),
  character: z.looseObject({}).optional(),
});

// Product events from the page. A batch is stored whole or refused whole.
const eventText = text.max(EVENT_LIMITS.text);
const eventValue = z.union([text.max(EVENT_LIMITS.text), z.number(), z.boolean(), z.null()]);
export const Events = z.object({
  events: z
    .array(
      z.object({
        session: eventText.min(1),
        at: z.iso.datetime(),
        name: z.enum(EVENT_NAMES),
        film: eventText.nullable(),
        step: eventText.nullable(),
        shot: eventText.nullable(),
        kind: eventText.nullable(),
        label: eventText.nullable(),
        build: eventText.min(1),
        data: z
          .record(z.string().max(60), eventValue)
          .refine(d => JSON.stringify(d).length <= EVENT_LIMITS.data, "data is too big")
          .optional(),
      }),
    )
    .min(1)
    .max(EVENT_LIMITS.batch),
});
