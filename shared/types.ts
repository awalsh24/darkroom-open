// What a film is made of. The server and the page both use these, so a renamed or misused field fails the type check
// instead of showing up as a bug later. project.json is written from these shapes; normalize() fills in older files.

export type PictureStatus = "empty" | "working" | "review" | "approved";
export type ClipStatus = "empty" | "working" | "review" | "approved";
// "camera": MiniMax H3 Max Camera Controls, a path-control, still-scene-only model.
// Explicit only — the decision was to keep it, but never auto-route a shot there by its
// camera move type; a shot lands on it only when a plan or the UI's own tier switch sets tier: "camera" (6.3).
// "move" and "reveal": explicit only, same
// rule as "camera" — never auto-routed from a shot's camera move type, only set by a plan or the UI's own tier switch.
export type Tier = "still" | "standard" | "hero" | "acting" | "camera" | "move" | "reveal";
// "none": no last frame. "own": a picture drawn for this shot alone (shot.end). `shot:<id>`: the clip lands exactly
// on that shot's first frame instead (shared/frames.ts refOf) - the same chain-link syntax a frame's own `base` uses
// to point at another shot, so one shot id, once picked, never silently repoints if a DIFFERENT shot is deleted or
// reordered ("next", a position in the shot array resolved fresh every time, could).
export type EndFrameMode = "none" | "own" | `shot:${string}`;
// "mid0"/"mid1"/"mid2" are a shot's middle frames (shared/clips.ts MAX_MID_FRAMES), addressed by their position in
// shot.mid the way "end" addresses shot.end.
export type Kind = "kf" | "loc" | "end" | "mid0" | "mid1" | "mid2";
export type ItemId = string | number;

export interface Dimensions {
  w: number;
  h: number;
}

export interface RefFile {
  file: string;
  caption?: string;
  label?: string;
}

// A picture that goes with a character or a location and is sent with every shot it's in: a character's side
// view or expression, another view of a place. Uploaded, chosen from the film, or drawn from the sheet or the location's
// picture and a few words. An empty one (file null) was just added and isn't sent yet.
export interface View {
  id: string;
  file: string | null;
  caption?: string; // its name, and what the shots are told it shows
  prompt?: string; // what to draw, e.g. "back view", "angry, shouting"
  versions?: Version[];
  error?: string | null; // why the last generate failed
}

export interface MatteResult {
  file: string;
  from: string;
  check?: MatteCheck | null;
}

export interface MatteCheck {
  keyPct: number;
  fillPct?: number;
  leftPct: number;
}

// One made or pasted picture. Nothing is ever deleted: every picture an item ever had stays in its versions, and the
// item's file is whichever one is active (null when none is).
export interface Version {
  file: string;
  at?: string; // missing on versions made before they were dated
  how?: string; // "Generated", "Uploaded", "Cropped", "Earlier"...
  prompt?: string | null;
}

// One picture: a location still, a shot's first frame or a shot's last frame.
export interface Frame {
  file: string | null;
  status: PictureStatus;
  gen: number;
  versions: Version[];
  lastChange: string;
  promptUsed: string | null;
  linked: "prev" | "loc" | null;
  error: string | null;
  rev: number;
  matted: MatteResult | null;
  dims?: Dimensions | null;
  crop?: { file: string; from: string; box: unknown } | null;
  base?: string | null;
  baseUsed?: string | null;
  contUsed?: string | null;
  contKind?: ContinuityKind | null;
  refsUsed?: RefFile[] | null;
  rejected?: string | null; // the file that was rejected (rejected while this equals `file`)
  rejectReason?: RejectReasonSaved | null; // why, while `rejected` equals `file`
  // Middle frames only (shot.mid): this tile's own prompt (kf/loc keep theirs on the item, end on shot.endPrompt;
  // a middle frame has no sibling item field to keep it on, so it lives here instead).
  prompt?: string;
  at?: number; // a seconds hint for the UI label, never sent to the model (no timing field exists to send it to)
  chainLinked?: boolean; // default true; false = this one tile is held out of the clip request, others unaffected
}

export interface RejectReasonSaved {
  reason: string; // exactly what was typed in the Reject dialog, never a canned id
}

export type ContinuityKind = "clip" | "end" | "first";

export interface Take {
  file: string;
  raw?: string;
  matteCheck?: MatteCheck | null;
  matteFailed?: boolean;
  matted?: MatteResult | null;
  model?: string;
  label?: string;
  seconds?: number;
  cost?: number;
  prompt?: string;
  at?: string;
}

// A clip sent to fal and not back yet. Kept so a restart picks it up instead of losing a paid job.
export interface PendingClip {
  sub: { request_id: string; status_url?: string; response_url?: string };
  modelId: string;
  key: string;
  billed: number;
  cost: number;
  req: MotionRequest;
  at?: string;
}

export interface MotionRequest {
  prompt: string;
  start: string | null;
  end?: string | null;
  mid?: string[]; // linked middle frames only, in order; a skipped one is just missing, not a cut-off point
  negative?: string;
  ref?: string | null; // the shot's motion reference video, sent to a model with motionRef set
  // clipRefs, resolved to files, for a model with refsParam set (today, only "reveal"). Sent in this
  // order, matching the @ImageN preamble composeMotion already wrote into the prompt text. clipSheet's own sheets
  // ride along here too when the model is "reveal".
  refs?: { file: string; label: string }[];
  // clipSheet, resolved to files, for a model with elementsParam set (today, only "hero").
  // One entry per character/prop, in the order the @ElementN preamble composeMotion already wrote into the prompt
  // text: `frontal` is the identity anchor fal draws the face/build from, `refs` the supporting angles. Both are
  // the same single file only when the character has no separate views to draw on (always true for a prop).
  elements?: { frontal: { file: string; label: string }; refs: { file: string; label: string }[] }[];
}

// A shot's performance capture ("Act it out"): a short take of someone acting the shot, attached as a
// motion reference. Stored like any file (an assets row, by sha256); v1 holds one per shot.
export interface ShotReference {
  asset: string; // the current trim, ready to send to a model: h264 mp4, no audio, <=10s
  raw: string; // the original normalized capture, before any trim; re-trimming always cuts from here, not from asset
  trimStart: number; // seconds into raw
  trimEnd: number;
  seconds: number; // trimEnd - trimStart, the length actually sent to the model
  source: "laptop" | "phone" | "upload";
  poster: string | null; // a still frame of the trim, for the preview thumbnail
  capturedAt: string;
  warning?: string | null; // e.g. the chosen model's identity boost may carry over the real face in this take
}

export interface Clip {
  file: string | null;
  status: ClipStatus;
  takes: Take[];
  lastChange: string;
  error: string | null;
  suggestion: string;
  advice: string;
  notice: string;
  rev: number;
  pending: PendingClip | null;
  lastFrame?: { file: string; from: string } | null;
  rejected?: string | null; // the clip file that was rejected (rejected while this equals `file`)
  rejectReason?: RejectReasonSaved | null; // why, while `rejected` equals `file`
  motionUsed?: string | null; // the raw motion prompt the take in use was made from, so an edit after shows
  crop?: { file: string; from: string; box: unknown } | null; // as a picture's Frame.crop (cropping a crop again)
}

// Anything that owns a picture.
export type Picture = Shot | Location;

export interface Point {
  x: number;
  y: number;
}

export interface MapCamera extends Point {
  dir?: number;
}

// A shot's camera move, as data: geometry only, never a look, story or film word (the one rule).
// `type: "locked"` (or no camera at all) is a static shot; every other type travels or scales, rendered into wording
// for a model's prompt rules by server/prompts/camera-wording.ts (cameraToPrompt), the default for every model with
// no camera-control parameter of its own (today, every model in server/config.ts).
export type CameraMoveType =
  "locked" | "push" | "pull" | "pan" | "tilt" | "truck" | "pedestal" | "orbit" | "crane" | "roll" | "handheld";
export type CameraDistance = "small" | "medium" | "large";
export type CameraSpeed = "slow" | "medium" | "fast";
export type CameraEasing = "linear" | "ease-in" | "ease-out" | "both";

export interface CameraMove {
  type: CameraMoveType;
  direction?: string; // left/right/up/down, as the move type takes it
  distance?: CameraDistance; // a unit-free scale; distanceM is the optional real-world override
  distanceM?: number;
  speed?: CameraSpeed;
  easing?: CameraEasing;
  hold?: boolean; // holds at the end position instead of drifting on
  // A one-off hand edit of the rendered wording (the shot card's one editable line): logged on the next generation,
  // never fed back into the structured fields above, which stay Claude's.
  override?: string | null;
}

export interface Landmark extends Point {
  id: string;
  name?: string;
}

export interface SetMap {
  landmarks?: Landmark[];
}

export interface Location {
  id: string;
  name: string;
  desc: string;
  prompt: string;
  touchUp: boolean;
  promptAt: string | null;
  still: Frame;
  refs: View[]; // its views, sent with every shot here
  map: SetMap | null;
  set: string | null;
  anchor: boolean;
  // Its room tone / background bed for the sound pass. Every shot here uses it by default.
  ambience?: string;
  // A scene override, keyed by shot.scene: the same place sounds different at different points in the story.
  // Falls back to `ambience` for a scene with no entry here.
  sceneAmbience?: Record<string, string>;
  // The one picture that sets the whole film's rendering (December, feature "style frame"): the lead in the film's
  // key location, at a real story moment, under the film's main light. At most one per film (plan check). Approving
  // it sets Film.styleRef, and keeps following it through this same style frame's later approved versions too -
  // it's a location like any other otherwise, so Generate/Approve/Reject/versions all work unchanged. It never
  // overwrites a styleRef since promoted to a different picture with "Use as style reference" (Animate).
  // Its own prompt never attaches Film.styleRef to itself.
  styleFrame?: boolean;
  // Style frame only (December v2): which real location this reference picture is set in - its approved still
  // attaches as a reference, instead of redescribing the place in words. Unset: no location picture is attached.
  loc?: string | null;
  // Style frame only: which characters this reference picture shows (their sheets attach), like a shot's `chars` -
  // unset/empty defaults to the lead, same convention. `noChar` shows nobody (a scenery/prop-only style frame).
  chars?: string[];
  noChar?: boolean;
  // Style frame only: which props this reference picture shows (their sheets attach), like a shot's `props`.
  props?: string[];
  // The pictures sent to draw this location, as a sheet's attach list. Absent on older films: then its
  // views (refs) are sent, as before. Its views are still sent with every shot here either way.
  sheetRefs?: SheetRef[];
  style?: string | null; // as a sheet's
  ownStyle?: string | null;
  // When a new prompt was last actually typed here (projects.ts markEditedFields), never the page's say: the plan
  // check reads this, not a diff against the snapshot, to tell a real edit from a value that merely reverted.
  editedAt?: { prompt?: string };
}

export interface Shot {
  id: number | string;
  label: string;
  vo: string;
  action: string;
  cam: string;
  ends: string;
  beat?: string;
  scene?: string;
  tier: Tier;
  lastTier?: Tier;
  dur: number;
  res?: string;
  loc: string;
  prompt: string;
  motion: string;
  base: string | null;
  reuse?: string;
  zoom: { z?: number } | null;
  zoomNote: string;
  endFrame: EndFrameMode;
  endSource?: string;
  endPrompt: string;
  camLocked: boolean;
  camera: CameraMove | null;
  mapCam: MapCamera | null;
  mapSubj: Point | null;
  locUse: string;
  contRef: string;
  insert: boolean;
  noChar: boolean;
  look: string;
  style?: string;
  touchUp?: boolean;
  matte?: false | { key: string; fill: string } | null;
  props: string[];
  chars: string[];
  endChars: string[];
  refs: RefFile[];
  // "reveal" tier only: pictures to send Kling 4 Reference-to-Video as @ImageN references, resolved by
  // shared/clips.ts resolveClipRef. Tokens: "char:<id>" (character sheet), "prop:<id>" (prop sheet), "loc:<id>"
  // (location still), "shot:<id>" (that shot's approved frame — may copy its pose and props, the plan check warns).
  clipRefs?: string[];
  // clipSheet: send this shot's own character and prop sheets as identity references on the
  // clip, so a turn, entrance or push-in doesn't invent a side the first frame never showed. Hero (Kling 3 Pro)
  // takes them natively (`elements`); Acting (Kling 4) has no such parameter, so a clipSheet shot there reroutes
  // to Reveal (Kling 4 Reference), at the same price (shared/clips.ts modelKey). Never a shot's own frame — only
  // character and prop sheets (pose copying).
  clipSheet?: boolean;
  frame: Frame;
  clip: Clip;
  end: Frame;
  mid: Frame[]; // ordered, 0..MAX_MID_FRAMES; see shared/clips.ts
  reference: ShotReference | null; // "Act it out" motion reference; v1 holds one
  // When each of these was last actually typed, never the page's say (server-owned, like frame/clip/end): the plan
  // check reads this, not a diff against the snapshot, to tell a real edit from a value that merely reverted
  // (projects.ts markEditedFields; video.ts's "use suggestion" stamps motion the same way).
  editedAt?: Partial<Record<"prompt" | "motion" | "endPrompt", string>>;
}

// A picture a character sheet attaches: a picture in the film (its id), or another character's finished sheet
// ("sheet:<character id>"), optionally saying what it's for. Without a role it's taken as a picture of this character.
export type SheetRef = string | { id: string; role?: string };

// What a character or prop sheet keeps about its review and its last making, as a picture's frame does.
export interface SheetReview {
  rejected?: string | null; // the sheet that was rejected (rejected while this equals `sheet`)
  rejectReason?: RejectReasonSaved | null;
  sheetError?: string | null; // why the last generate failed; cleared by the next sheet
  refsUsed?: RefFile[] | null; // the pictures the sheet in use was made with; null for an upload
  sheetDims?: { w: number; h: number } | null; // the sheet's own pixel size, so an upload the wrong shape can say so
}

export interface Character extends SheetReview {
  id?: string;
  name: string;
  desc: string;
  sheet: string | null;
  versions: Version[];
  locked: boolean;
  anchors: string[];
  views: View[];
  sheetPrompt: string;
  fromImage?: boolean;
  voice?: unknown;
  // The real ElevenLabs voice: set by set_character (Claude, after searching list_voices against
  // `voice`, the casting brief) or by the Edit page's Voice tab (POST /cast/:charId/voice). Never cleared by a
  // plan that omits it - only an explicit new value, from either path, replaces it.
  ttsVoice?: { id: string; name: string } | null;
  design?: unknown;
  matte?: { key: string; fill: string; similarity?: number; blend?: number } | null;
  sheetRefs?: SheetRef[];
  sheetLayout?: string;
  style?: string | null; // a named style from styles, in place of the style bible
  ownStyle?: string | null; // this sheet's own style text, in place of either; "" sends no style
}

export interface Prop extends SheetReview {
  id: string;
  name: string;
  desc: string;
  sheet: string | null;
  versions: Version[];
  locked?: boolean; // the sheet is approved, as for a character
  sheetPrompt?: string; // the object for the prop sheet, made in Gemini
  sheetRefs?: SheetRef[]; // the pictures its sheet prompt attaches, as a character sheet's
  style?: string | null; // as a character sheet's
  ownStyle?: string | null;
}

export interface ShotStyle {
  image?: string;
  motion?: string;
}

export interface Ui {
  step: number;
  max: number;
  stepsV?: number;
  bibleOpen?: boolean;
  settingsOrder?: string[];
  styleFrameOrder?: string[];
  [key: string]: unknown;
}

// What the server adds to a film before sending it to the page. Never saved.
export interface FilmMeta {
  refsNow?: Record<string, RefFile[]>;
  clipPlans?: Record<
    string,
    { key?: string | null; model?: string; billed?: number; cost?: number; cameraWording?: string }
  >;
  estimate?: { video: number; images: number };
  [key: string]: unknown;
}

export type Routes = {
  standard: string;
  standardEnd: string;
  hero: string;
  acting: string;
  camera: string;
  move: string;
  reveal: string;
};

export type PostStatus = "posting" | "done" | "partial" | "scheduled" | "failed" | "unknown";

export interface Captions {
  tiktok?: string;
  instagram?: string;
  youtubeTitle?: string;
  youtubeDescription?: string;
  tags?: string[];
  song?: string;
  platforms?: string[];
  when?: string;
  scheduleLocal?: string;
  aiLabel?: boolean;
  [key: string]: unknown;
}

export interface HostedVideo {
  publicId?: string;
  url?: string;
  deleted?: boolean;
  [key: string]: unknown;
}

export interface PostResult {
  state: string;
  // Set once Darkroom has sent this platform again by itself, so it never does that twice.
  autoRetried?: boolean;
  bufferId?: string;
  url?: string;
  error?: string;
  metrics?: unknown;
  metricsAt?: string;
  metricsCheckedAt?: string;
  history?: { d: string; m: unknown }[];
  [key: string]: unknown;
}

// One posting of the final video. results and metrics are per platform, as Buffer reports them.
export interface Post {
  id: string;
  at: string;
  file: string;
  status: PostStatus;
  platforms: string[];
  captions: Captions;
  scheduleAt?: string | null;
  stage?: string | null;
  error?: string | null;
  results: Record<string, PostResult>;
  media?: HostedVideo | null;
  // The vertical copy YouTube Shorts gets when the film is wide.
  youtubeMedia?: HostedVideo | null;
  tags?: unknown;
  copied?: boolean;
}

export interface FinalVideo {
  file: string;
  name: string;
  bytes: number;
  seconds: number;
  at: string;
}

export interface Film {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  script: string;
  format: string;
  hasSource: boolean;
  sourceFile?: string | null;
  style: string;
  // What an attached picture can't show on its own (December): a short line appended once a style frame exists
  // (styleRef is set), in place of the full style bible (`style` stays the full descriptive text - still needed to
  // draw the style frame itself, and as the fallback before one's approved). E.g. "No mouths move unless the shot
  // says so. Full-bleed, no border. Light film grain."
  styleLimits?: string | null;
  motionStyle: string;
  // How dense the sound is and what it's like, in Claude's words, direction for the sound pass. Never
  // pasted into a sound prompt itself; the sound model renders every word literally.
  sound?: string;
  // A voice for a spoken line's speaker who doesn't match any real character (an unnamed narrator, or a name
  // the cast has nothing for) - keyed by the Edit page's own legacy-row key ("name:<speaker>"), never by a real
  // character id (that's Character.ttsVoice). Set only through the Edit page's Voice tab; never a plan field.
  legacyVoices?: Record<string, { id: string; name: string }>;
  styleRef: string | null;
  styles?: Record<string, ShotStyle>;
  budget: number;
  spent: number;
  planVersion: string | null;
  planSnapshot?: PlanJson | null;
  // Bumped on every save, including ones no plan caused (projects.ts write()). A page's autosave carries the
  // revision it was built from; a save based on an older one is refused instead of blind-overwriting a newer save
  // (staleBase) — the general case of what planVersion catches for plan Loads specifically.
  revision: number;
  models?: Partial<Routes>;
  song: { file: string; name?: string; dur?: number; bpm?: number } | null;
  character: Character;
  cast: Character[];
  locations: Location[];
  shots: Shot[];
  props: Prop[];
  approvals: { beats: boolean; settings: boolean; keyframes: boolean };
  ui: Ui;
  carriedFrom?: string | null;
  lastExport?: { folder: string; at: string };
  exportOptions?: { onTwos?: boolean };
  negative?: string;
  final?: FinalVideo | null;
  captions?: Captions;
  posts?: Post[];
  removed?: { locations?: string[]; shots?: string[] };
  plants?: Plant[];
  meta?: FilmMeta;
  // A deleted shot, kept whole for RECENTLY_DELETED_DAYS so it can be restored (server/services/projects.ts
  // deleteShotForReal/restoreShot) — pruned by age, never by a page save or a plan (SERVER_FIELDS).
  recentlyDeleted?: { shot: Shot; deletedAt: string }[];
}

// Something shown early (in `shot`) and the later shot that pays it off (`paidBy`).
export interface Plant {
  what?: string;
  shot?: ItemId;
  paidBy?: ItemId;
}

// plan.json as Claude wrote it. It is outside input: the plan check exists to read it defensively.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PlanJson = any;

// A video model as the config lists it: what it costs and how to call it.
export interface ClipPricing {
  durations: number[];
  perSecond: number;
  resolutions?: Record<string, number>;
  defaultRes?: string;
}
