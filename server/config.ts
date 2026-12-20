// All settings in one place. Values come from .env (see env.example); defaults are safe.
import type { ClipPricing } from "../shared/types.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isWorktree, thisCheckout } from "./store/target.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Load .env once (KEY=value lines, # comments). Real environment variables win.
const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] !== "" && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
function env(k: string, d: string): string;
function env(k: string, d: number): string | number;
function env(k: string, d: string | number): string | number;
function env(k: string, d: string | number) {
  return process.env[k] !== undefined && process.env[k] !== "" ? process.env[k] : d;
}

// Bump when server and page must be updated together. The page shows a banner on mismatch.
export const BUILD = "2026-11-26.2";

export const PORT = Number(env("PORT", 4747));
// Phone mode (npm run phone): listen on the Wi-Fi network too, but only answer devices that opened the private link.
export const PHONE = env("DARKROOM_PHONE", "") === "1";
export const HOST = PHONE ? "0.0.0.0" : "127.0.0.1";
export const MOCK = env("DARKROOM_MOCK", "") === "1"; // fake providers for testing, no spend
// Opt-in, narrow escape hatch for verifying a real provider key/call from test mode (a worktree, npm run
// mock) without touching production: a provider reads this ALONGSIDE its own `if (MOCK) return fake…` branches and
// makes the real HTTP call instead when this is also set. It changes nothing else: `databaseFor()` in
// server/store/target.ts and the `MOCK !== (kind === "dev")` check in server/store/db.ts key off DARKROOM_MOCK only,
// never import this flag, and are untouched by it, so test mode still always lands on the Neon dev branch, in its
// own schema, however this flag is set. Outside test mode (MOCK false, real Darkroom) this flag has no effect at
// all: every `if (MOCK)` branch it would skip is already false. A provider must opt in explicitly (see
// server/providers/elevenlabs.ts for the pattern); setting this alone does nothing by itself.
export const REAL_PROVIDER_VERIFY = env("DARKROOM_REAL_PROVIDER_VERIFY", "") === "1";
// Add-on switches, both off by default so a fresh checkout runs with only the core pipeline (story through Edit,
// plus a plain Export step). Real Darkroom's own .env turns both on, so nothing changes for it.
export const PUBLISHING = env("DARKROOM_PUBLISHING", "") === "1"; // the Post step, Schedule, Analytics, posting itself
export const DATA_COLLECTION = env("DARKROOM_DATA_COLLECTION", "") === "1"; // the Making tab, query_data
// A worktree only ever runs in test mode: .worktreeinclude copies .env into it, real keys and the production
// database URL included, so the checkout decides what may run, not what its .env holds. Every process loads this file
// first, so the server, the tools and the MCP all stop here.
export const CHECKOUT = thisCheckout(ROOT);
if (!MOCK && isWorktree(CHECKOUT)) {
  console.error("Worktrees run in test mode: npm run mock. Real Darkroom runs from the main checkout.");
  process.exit(1);
}

export const PATHS = {
  root: ROOT,
  web: path.join(ROOT, "web"),
  prompts: path.join(ROOT, "prompts"),
  projects: env("DARKROOM_PROJECTS", "") || path.join(ROOT, "projects"), // tests point this at a throwaway folder
  readyToPost: path.join(ROOT, "ready-to-post"), // set CapCut's export location here; the Post step picks videos up from it
};

export const GEMINI = {
  key: env("GEMINI_API_KEY", ""),
  textModel: env("GEMINI_TEXT_MODEL", "gemini-flash-latest"),
  imageModel: env("GEMINI_IMAGE_MODEL", "gemini-nano-banana-2.1"),
};

// Seedance bills by video tokens: width x height x 24 fps x seconds / 1024, at a price per million tokens.
const RES: Record<string, number[]> = { "480p": [854, 480], "720p": [1280, 720], "1080p": [1920, 1080] };
const fastRes = env("FAL_FAST_RESOLUTION", "1080p");
const seedancePerSecond = (res: string, perMillion: number) => {
  const [w, h] = RES[res] || RES["1080p"];
  return (((w * h * 24) / 1024) * perMillion) / 1e6;
};

export type TrainFlag = "no" | "check" | "yes";
export interface OutputTerms {
  trainOnOutputs: TrainFlag;
  note: string;
}

// Terms for pictures by where they came from (the terms report; not legal advice).
// A video model's own flag, below, wins over its provider's. A source not listed here is "check".
export const OUTPUT_TERMS: Record<string, OutputTerms> = {
  "gemini-app": {
    trainOnOutputs: "no",
    note: "Google Terms of Service (Jul 30, 2026): no using AI-generated content from the services to develop ML models.",
  },
  gemini: {
    trainOnOutputs: "check",
    note: "Gemini API Additional Terms (Mar 23, 2026): no general ban, but not for models that compete with the Services.",
  },
  upload: {
    trainOnOutputs: "check",
    note: "A picture the user uploaded: yes if they made it themselves, no if it came out of the Gemini app or another model. Darkroom can't tell which.",
  },
};

export interface VideoModel extends ClipPricing {
  id: string;
  label: string;
  startParam: string;
  endParam: string | null;
  middleParam: string | null; // ordered keyframes between start and end, if the model takes them
  maxMiddle: number; // the model's own cap; 0 = can't take middle frames. Darkroom's own ceiling is MAX_MID_FRAMES.
  // A motion-reference video, if the model takes one ("Act it out"): its own parameter name and the
  // longest take it accepts. Darkroom's own ceiling is capture.ts's MAX_SECONDS (10s) regardless.
  motionRef: { param: string; maxSeconds: number; mode?: string } | null;
  negativeParam: string | null;
  cameraFixedParam: string | null;
  styleFirst: boolean;
  numericDuration?: boolean;
  stripsAudio?: boolean;
  // How this model takes a shot's camera field: "prompt" folds cameraToPrompt's wording into the
  // motion text (every model until now); "commands" would be Hailuo's bracket commands (not wired, no model uses it
  // yet); "path" sends real values instead of prose — camera-path.ts builds them, never a plan or routing guess.
  cameraControl: "prompt" | "commands" | "path";
  // "prompt" only: how cameraToPrompt renders the camera field's wording for this model. Default
  // "plain" reproduces every model's wording from before this field existed — set only on a model that genuinely
  // needs different phrasing (YAGNI), not speculatively on every entry.
  cameraWordingStyle?: "plain" | "bracket" | "timeline";
  // "path" only: the fal field its structured camera value goes in (camera-path.ts names the value itself).
  cameraParam?: string;
  // The fal field for a flat list of reference images (today only "reveal"): clipRefs resolved to files,
  // sent in the same order the prompt's own @ImageN preamble (composeMotion) already names them in.
  refsParam?: string;
  maxRefs?: number;
  // The fal field for Kling 3 Pro's own subject/character reference list (clipSheet): each
  // entry is `{ frontal_image_url, reference_image_urls }`, built in video.ts, never a flat URL list like refsParam.
  // Named in the prompt's own @ElementN preamble (composeMotion), fal's own convention for this parameter.
  elementsParam?: string;
  // "path" only: the provider's own scene is frozen while the camera moves (the model's suggested prompt convention,
  // not something its API enforces by itself — the one caveat found during testing). The plan check and compose.ts
  // both read this, never a hardcoded model id, so a second still-scene model later is covered for free.
  stillScene?: boolean;
  extra: Record<string, unknown>;
  // A flat add-on beyond the per-second rate (Wan Motion's identity-boost preprocessing fee). Rare; most
  // models leave this unset.
  extraFlat?: number;
  maxWords: number;
  strongAt: string[];
  weakAt: string[];
  hint: string;
  promptTail?: string;
  // Can its outputs train a model? Read by the dataset export (terms report).
  trainOnOutputs: TrainFlag;
  trainNote: string;
}

export const FAL: { key: string; models: Record<string, VideoModel> } = {
  key: env("FAL_KEY", ""),
  // Each model knows its own parameter names, the lengths it bills, its price and its prompt rules, so adding or swapping
  // a model is one entry here. strongAt / weakAt: "hands" (touching objects) and "faces" (acting). Today's values come from
  // one blind test on one look (docs/north-star-brief.md item 3a): revise them as films teach more.
  //   fast     default for moving shots: cheap, bills the real length, no end frame
  //   endframe shots that must land on a specific frame (walk to the stairs): Kling 2.5 Turbo, bills 5s or 10s
  //   hero     hands on objects, contact, action: Kling 3 Pro
  //   acting   faces and expressions the shot depends on: Kling 4, 720p unless a shot asks for 1080p
  models: {
    fast: {
      trainOnOutputs: "check",
      trainNote:
        "Seedance via fal: fal ToS (Sep 8, 2026) bars training competing products on third-party outputs; BytePlus terms not verified.",
      id: env("FAL_FAST_MODEL", "fal-ai/bytedance/seedance/v1/pro/fast/image-to-video"),
      label: `Seedance Fast ${fastRes}`,
      startParam: "image_url",
      endParam: null,
      middleParam: null,
      maxMiddle: 0,
      motionRef: null,
      negativeParam: null,
      cameraFixedParam: "camera_fixed",
      styleFirst: false,
      cameraControl: "prompt",
      durations: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
      perSecond: Number(env("FAL_FAST_RATE", seedancePerSecond(fastRes, 1.0))),
      maxWords: 50,
      strongAt: [],
      weakAt: ["hands", "faces"],
      hint: "Seedance: subject and motion, then background, then camera. One main action; say how fast and hard. 50 words at most.",
      extra: { resolution: fastRes, aspect_ratio: "auto" },
    },
    endframe: {
      trainOnOutputs: "no",
      trainNote: "Kling user policy (Apr 21, 2026) 3.1(w) and fal ToS: no training on outputs.",
      id: env("FAL_ENDFRAME_MODEL", env("FAL_STANDARD_MODEL", "fal-ai/kling-video/v2.5-turbo/pro/image-to-video")),
      label: "Kling 2.5 Turbo",
      startParam: "image_url",
      endParam: "tail_image_url",
      middleParam: null,
      maxMiddle: 0,
      motionRef: null,
      negativeParam: "negative_prompt",
      cameraFixedParam: null,
      styleFirst: true,
      cameraControl: "prompt",
      durations: [5, 10],
      perSecond: Number(env("FAL_ENDFRAME_RATE", env("FAL_STANDARD_RATE", 0.07))),
      extra: {},
      maxWords: 100,
      strongAt: [],
      weakAt: [],
      hint: "Kling 2.5 with a last frame: one action, put early; say what holds after.",
    },
    hero: {
      trainOnOutputs: "no",
      trainNote: "Kling user policy (Apr 21, 2026) 3.1(w) and fal ToS: no training on outputs.",
      id: env("FAL_HERO_MODEL", "fal-ai/kling-video/v3/pro/image-to-video"),
      label: "Kling 3 Pro",
      startParam: "start_image_url",
      endParam: "end_image_url",
      middleParam: null,
      maxMiddle: 0,
      motionRef: null,
      negativeParam: "negative_prompt",
      cameraFixedParam: null,
      styleFirst: true,
      cameraControl: "prompt",
      // elements: character/object subject references, each
      // { frontal_image_url, reference_image_urls }, referenced in-prompt as @Element1 etc. No documented surcharge
      // on fal's pricing or model pages - the per-second rate below is unchanged whether elements are sent or not.
      elementsParam: "elements",
      durations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
      perSecond: Number(env("FAL_HERO_RATE", 0.112)),
      extra: { generate_audio: false }, // the film uses its own song
      maxWords: 100,
      strongAt: ["hands"],
      weakAt: ["faces"],
      hint: "Kling 3: camera first, then each beat with timing (0-1s, 1-3s…), how it starts from the first frame, and where it ends. 100 words at most.",
    },
    acting: {
      trainOnOutputs: "no",
      trainNote: "Kling user policy (Apr 21, 2026) 3.1(w) and fal ToS: no training on outputs.",
      id: env("FAL_ACTING_MODEL", "kling/v4/image-to-video"),
      label: "Kling 4",
      startParam: "start_image_url",
      endParam: "end_image_url",
      // Ordered keyframes between start and end (fal): up to 8, no extra price, and independently
      // optional from end_image_url — a shot can send middle frames with no last frame.
      middleParam: "middle_image_urls",
      maxMiddle: 8,
      motionRef: null,
      negativeParam: null,
      cameraFixedParam: null,
      styleFirst: true,
      cameraControl: "prompt",
      durations: Array.from({ length: 28 }, (_, i) => i + 3),
      perSecond: 0.157,
      resolutions: { "720p": 0.157, "1080p": 0.235 },
      defaultRes: "720p",
      numericDuration: true,
      extra: {},
      // No setting turns its sound off, so the track is stripped when the clip is saved, and it can add subtitles or music unless told.
      stripsAudio: true,
      promptTail: "Silent clip, no subtitles, no background music.",
      maxWords: 100,
      strongAt: ["hands", "faces"],
      weakAt: [],
      hint: "Kling 4: camera first, then each beat with timing, naming the exact expression. 100 words at most.",
    },
    // motion: a shot with a reference take attached ("Act it out") always uses this one model, whatever
    // its quality tier — the quality tiers above are for prompt-only shots and don't apply once a reference drives
    // the body. Test result (two real fal calls, ~$1.26 total): Wan Motion ($0.38/5s incl. identity boost)
    // and Kling 3 Motion Control Standard ($0.63/5s) both followed the reference's timing and pose correctly.
    // Quality was close; Wan Motion is the cheaper of the two, so it's the default (decision already made).
    // A second, corrected run (first run reused one identity for both inputs by mistake) with two different
    // identities showed the OUTPUT'S FACE FOLLOWED THE CHARACTER IMAGE, not the driving take's real performer: the
    // identity-boost flag is named for making the character image's own likeness come through faithfully, not for
    // carrying the real person's face over. No leak was observed on this one test; still worth a quick look on the
    // first real film with a real person's own face, since one synthetic test isn't proof for every lighting and angle.
    motion: {
      trainOnOutputs: "check",
      trainNote:
        "fal ToS (Sep 8, 2026) bars training on outputs; Wan/Alibaba's own terms for this endpoint not separately verified.",
      id: env("FAL_MOTION_MODEL", "fal-ai/wan-motion"),
      label: "Wan Motion",
      startParam: "image_url",
      endParam: null,
      middleParam: null,
      maxMiddle: 0,
      motionRef: { param: "video_url", maxSeconds: 10 },
      negativeParam: null,
      cameraFixedParam: null,
      styleFirst: false,
      cameraControl: "prompt",
      durations: Array.from({ length: 10 }, (_, i) => i + 1),
      perSecond: Number(env("FAL_MOTION_RATE", 0.06)),
      extraFlat: Number(env("FAL_MOTION_IDENTITY_FEE", 0.08)), // enhance_identity's preprocessing fee, flat per clip
      extra: { enhance_identity: true },
      maxWords: 40,
      strongAt: ["hands", "faces"],
      weakAt: [],
      hint: "A reference take drives the body: describe the look and setting only, not the moves (prompts/guide.md).",
    },
    // camera: MiniMax H3 Max Camera Controls. Testing confirmed its real fal fields and price, and found it
    // strong on push/pull/truck/orbit but badly overshooting on crane up. The decision: keep the tier, but it is
    // never auto-routed to by move type — a shot lands here only when tier: "camera" is set explicitly, by a plan
    // or by switching it by hand in Darkroom
    // (shared/clips.ts routeOf, this feature's gate). stillScene: true because the model freezes everything but the
    // camera; cameraControl: "path" because camera-path.ts sends real preset values, not prose, for the moves it has
    // verified (push, pull, pan, tilt, truck, pedestal, roll); orbit, crane and handheld aren't wired yet (they'd
    // need camera_trajectory keyframes, not the free_camera_preset field, and no real request has verified numbers
    // for them) — camera-path.ts refuses those plainly rather than guessing.
    camera: {
      trainOnOutputs: "check",
      trainNote:
        "MiniMax via fal: fal ToS (Sep 8, 2026) bars training competing products on third-party outputs; MiniMax's own terms for this endpoint not separately verified.",
      id: env("FAL_CAMERA_MODEL", "minimax/h3-max/camera-controls"),
      label: "MiniMax H3 Max Camera Controls",
      startParam: "image_url",
      endParam: null,
      middleParam: null,
      maxMiddle: 0,
      motionRef: null,
      negativeParam: null,
      cameraFixedParam: null,
      styleFirst: true,
      cameraControl: "path",
      cameraParam: "free_camera_preset",
      stillScene: true,
      // Billed per second of actual output, 0.92-15s, default 5 (verified, not a fixed-length model); the
      // duration list is only how billFor rounds up to the next whole second Darkroom will ask for.
      durations: Array.from({ length: 15 }, (_, i) => i + 1),
      numericDuration: true,
      resolutions: {
        "480p": Number(env("FAL_CAMERA_RATE_480P", 0.05)),
        "768p": Number(env("FAL_CAMERA_RATE_768P", 0.08)),
        "1080p": Number(env("FAL_CAMERA_RATE_1080P", 0.16)),
      },
      defaultRes: "768p",
      perSecond: Number(env("FAL_CAMERA_RATE_768P", 0.08)),
      extra: {},
      maxWords: 40,
      strongAt: [],
      weakAt: ["hands", "faces"],
      hint: "H3 Max: a still-scene camera path, not a prompt. Say the look only; the move is sent as real values, not words.",
    },
    // move: MiniMax H3 Max's own image-to-video endpoint, not the camera-controls path above — a prompt-only model,
    // for camera-led shots where the character still moves (whips, shakes, hard pushes, handheld). The camera-move
    // test nailed a whip pan and a push-in-then-stuttering-shake this way at $0.32/clip. Explicit only, same rule
    // as "camera": never auto-routed by move type, only set by a plan or a manual tier switch (shared/clips.ts
    // routeOf). No stillScene: unlike the camera tier, this endpoint doesn't freeze the scene, so a body action is
    // fine here.
    move: {
      trainOnOutputs: "check",
      trainNote:
        "MiniMax via fal: fal ToS (Sep 8, 2026) bars training competing products on third-party outputs; MiniMax's own terms for this endpoint not separately verified.",
      id: env("FAL_MOVE_MODEL", "minimax/h3-max/image-to-video"),
      label: "MiniMax H3 Max",
      startParam: "image_url",
      endParam: "end_image_url",
      middleParam: null,
      maxMiddle: 0,
      motionRef: null,
      negativeParam: null,
      cameraFixedParam: null,
      styleFirst: true,
      cameraControl: "prompt",
      // Bracket commands ("[Pan right]") are Hailuo Video-01 Director's own convention, not documented for this
      // endpoint (re-read: neither its API page nor its llms.txt mentions bracket tokens). The call after
      // watching the test clips: keep it anyway, since the winning whip-pan and stutter-shake takes used
      // it and it's free to send as plain text — but it's unverified for this endpoint specifically.
      cameraWordingStyle: "bracket",
      // prompt_expansion_mode is marked required even though it has a default (fal's own schema): sent explicitly
      // so Darkroom's exact wording reaches the model unchanged, never MiniMax's own rewrite of it.
      extra: { prompt_expansion_mode: "disabled" },
      durations: Array.from({ length: 15 }, (_, i) => i + 1),
      numericDuration: true,
      resolutions: {
        "480P": Number(env("FAL_MOVE_RATE_480P", 0.05)),
        "768P": Number(env("FAL_MOVE_RATE_768P", 0.08)),
        "1080P": Number(env("FAL_MOVE_RATE_1080P", 0.16)),
      },
      defaultRes: "768P",
      perSecond: Number(env("FAL_MOVE_RATE_768P", 0.08)),
      maxWords: 50,
      strongAt: [],
      weakAt: ["hands", "faces"],
      hint: 'H3 Max: camera first (a bracket command plus plain words, e.g. "[Pan right] the camera pans right"), then what moves. 50 words at most.',
    },
    // reveal: Kling 4 Reference-to-Video. For a pan or push that reveals a character who isn't in the
    // first frame, with clipRefs (shot field) sending a character sheet, prop sheet, location still or another
    // shot's frame as reference pictures. The test nailed this at $0.63/clip, with two caveats: it can copy
    // a reference frame's pose/props (the plan check warns on a "shot:" reference), and it can end with a jump cut
    // fal's schema has no toggle for (no multi-shot/cut field exists to turn off — only multi_prompt, an opt-in
    // multi-shot mode Darkroom never sets; leaving it unset is already the non-multi-shot path, and the test still
    // got a jump cut on it). promptTail's "no cut" line is the only mitigation that exists; every take's end is
    // checked, and trimmed in Edit if it still cuts (playbook).
    reveal: {
      trainOnOutputs: "no",
      trainNote: "Kling user policy (Apr 21, 2026) 3.1(w) and fal ToS: no training on outputs.",
      id: env("FAL_REVEAL_MODEL", "kling/v4/reference-to-video"),
      label: "Kling 4 Reference",
      startParam: "start_image_url",
      endParam: "end_image_url",
      middleParam: "middle_image_urls", // true to the schema; a shot with mid frames never resolves here
      maxMiddle: 8,
      refsParam: "image_urls",
      maxRefs: 10,
      motionRef: null,
      negativeParam: null,
      cameraFixedParam: null,
      styleFirst: true,
      cameraControl: "prompt",
      cameraWordingStyle: "timeline",
      durations: Array.from({ length: 28 }, (_, i) => i + 3),
      numericDuration: true,
      perSecond: 0.157,
      resolutions: { "720p": 0.157, "1080p": 0.235, "4k": 0.549 },
      defaultRes: "720p",
      // "auto" lets the output follow the references' own aspect (fal's own wording) instead of the default 16:9,
      // so a 9:16 film isn't forced wide.
      extra: { aspect_ratio: "auto" },
      stripsAudio: true,
      promptTail: "One continuous shot, no cut. Silent clip, no subtitles, no background music.",
      maxWords: 100,
      strongAt: ["hands", "faces"],
      weakAt: [],
      hint: "Kling 4 Reference: camera first with timing, then each beat. Reference pictures are tagged in the prompt automatically. 100 words at most.",
    },
  },
};

// Moving things inside a picture: the image-editing jobs on fal, additive next to the video models above.
// Kept as its own object, not a tier in FAL.models — these are fixed steps in the move pipeline, never picked by a
// shot's tier — so a parallel change adding FAL.models.motion (performance capture) merges cleanly against this.
// Prices read from each model's own fal page; re-read them before trusting this for new paid testing.
export interface LayerModel {
  id: string;
  label: string;
  price: number; // $ per call, as billed today
  billing: string; // in words: each one bills differently (per request, per generation, per megapixel)
}
export const LAYER_MODELS: { segment: LayerModel; erase: LayerModel; fill: LayerModel } = {
  segment: {
    id: env("FAL_SEGMENT_MODEL", "fal-ai/sam-3/image"),
    label: "SAM 3",
    price: Number(env("FAL_SEGMENT_RATE", 0.005)),
    billing: "per request",
  },
  erase: {
    id: env("FAL_ERASE_MODEL", "fal-ai/bria/eraser"),
    label: "Bria Eraser",
    price: Number(env("FAL_ERASE_RATE", 0.04)),
    billing: "per generation",
  },
  fill: {
    id: env("FAL_FILL_MODEL", "fal-ai/flux-pro/v1/fill"),
    label: "FLUX Fill Pro",
    price: Number(env("FAL_FILL_RATE", 0.05)),
    billing: "per megapixel, rounded up",
  },
};

// Frame interpolation: a clip slowed past the threshold where repeated frames would show as
// stutter instead gets real in-between frames generated. Its own small config block, not another FAL.models tier
// entry - those are wired into shared/clips.ts's routeOf, which interpolation has nothing to do with (it's a
// post-process on a clip already made, not a generation route). Confirmed against the live API: real,
// current, video-in/video-out ($0.0013/compute-second, not per second of output).
export const INTERPOLATION = {
  rife: {
    id: env("FAL_RIFE_MODEL", "fal-ai/rife/video"),
    label: "RIFE",
    price: Number(env("FAL_RIFE_RATE", 0.0013)),
    billing: "per compute second",
  },
};

// Video-conditioned foley: a model watches a clip's own picture and times its sound to it, instead of
// Claude guessing a contact time from a few low-res frames. Confirmed against each model's live fal page Dec 2026.
// mirelo is the default: the only one of the two with preserve_speech (never generates new dialogue over a line
// already on the clip) and multiple samples per call. mmaudio is a cheap, no-speech-protection fallback, picked
// explicitly per call - never swapped to automatically.
export const FOLEY = {
  mirelo: {
    id: env("FAL_FOLEY_MIRELO_MODEL", "mirelo-ai/sfx2.0/video-to-audio"),
    label: "Mirelo SFX 2.0",
    // $0.010/sample/second through Dec 13, 2026 (introductory, 33% off), then $0.015. Commercial license unstated
    // on fal's own model page - read it for real before this ever touches a published film.
    price: Number(env("FAL_FOLEY_MIRELO_RATE", 0.01)),
    billing: "per second of generated audio, per sample",
  },
  mmaudio: {
    id: env("FAL_FOLEY_MMAUDIO_MODEL", "fal-ai/mmaudio-v2"),
    label: "MMAudio v2",
    price: Number(env("FAL_FOLEY_MMAUDIO_RATE", 0.001)),
    billing: "per second of generated audio",
  },
};

// Posting to TikTok, Instagram and YouTube through Buffer's API (free plan: 3 channels, 10 queued posts each).
// TikTok and YouTube don't approve personal posting tools, so posts go through Buffer's approved apps.
// Buffer only takes a video by public link, so the file is put on Cloudinary (free plan) while it posts,
// and deleted from Cloudinary once every platform has it.
export const BUFFER = {
  key: env("BUFFER_API_KEY", ""),
  url: env("BUFFER_API_URL", "https://api.buffer.com"),
  // Optional: pick a specific channel when you have more than one on a platform (the channel id from Buffer).
  channels: {
    tiktok: env("BUFFER_CHANNEL_TIKTOK", ""),
    instagram: env("BUFFER_CHANNEL_INSTAGRAM", ""),
    youtube: env("BUFFER_CHANNEL_YOUTUBE", ""),
  },
};
// CLOUDINARY_URL is the "API environment variable" on the Cloudinary dashboard: cloudinary://<key>:<secret>@<cloud name>
const clRaw = env("CLOUDINARY_URL", "").trim();
const cl = /^cloudinary:\/\/([^:]+):([^@]+)@(\S+)$/.exec(clRaw);
export const CLOUDINARY = {
  cloud: cl ? cl[3] : env("CLOUDINARY_CLOUD_NAME", ""),
  key: cl ? cl[1] : env("CLOUDINARY_API_KEY", ""),
  secret: cl ? cl[2] : env("CLOUDINARY_API_SECRET", ""),
  api: env("CLOUDINARY_API_BASE", "https://api.cloudinary.com/v1_1"),
  maxBytes: 100 * 1024 * 1024, // the free plan's limit per video
  // Set but not in the cloudinary://key:secret@cloud form: shown on the Post page instead of failing silently.
  invalid: !!clRaw && !cl,
};

// The offsite copy of every film (Cloudflare R2, S3 API): media by content hash, plus database snapshots and backups.
// Dashboard → R2 → Manage API tokens: an "Object Read & Write" token for this one bucket.
const r2Account = String(env("R2_ACCOUNT_ID", "")).trim();
export const R2 = {
  account: r2Account,
  keyId: String(env("R2_ACCESS_KEY_ID", "")).trim(),
  secret: String(env("R2_SECRET_ACCESS_KEY", "")).trim(),
  bucket: String(env("R2_BUCKET", "")).trim(),
  endpoint: String(env("R2_ENDPOINT", r2Account ? `https://${r2Account}.r2.cloudflarestorage.com` : "")),
};

// Voiceover for the Edit step: ElevenLabs with a personal API key (Starter plan: 30,000 characters a month,
// commercial license, the full voice library). The plan is prepaid, so lines count against the month's characters
// instead of the dollar budget. eleven_v3 takes audio tags like [whispers] and [angry].
export const VOICE = {
  key: env("ELEVENLABS_API_KEY", ""),
  api: env("ELEVENLABS_API_BASE", "https://api.elevenlabs.io"),
  model: env("ELEVENLABS_MODEL", "eleven_v3"),
  models: [
    { id: "eleven_v3", label: "Eleven v3 (most expressive, takes [audio tags])" },
    { id: "eleven_multilingual_v2", label: "Multilingual v2 (steady, natural)" },
    { id: "eleven_flash_v2_5", label: "Flash v2.5 (fast, half the characters)" },
  ],
  maxChars: 3000,
  // Sound effects: ElevenLabs text-to-sound-effects, same key and account. A short description,
  // not a line of dialogue; duration_seconds is the provider's own range.
  sfxMaxChars: 500,
  sfxMinSeconds: 0.5,
  sfxMaxSeconds: 30,
};

export const RATES = {
  image: Number(env("IMAGE_RATE", 0.034)), // Nano Banana 2.1 at 1K, per image
};
