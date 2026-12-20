// Darkroom's MCP tools: how Claude sets up a film without touching code. They read films and pictures, change one plan
// item at a time in a draft that the plan check reviews after every change, and publish plan.json to Load.
// There is no tool to edit code or files, delete pictures, or generate a picture or clip. The one exception:
// Claude can generate an ElevenLabs voiceover line or sound effect and place it as a labelled "Claude's
// draft" clip on the Edit step's own audio tracks — never the main video track. It's edited or deleted like any
// other clip; every cut and final placement stays a person's call. Two ways in: the Darkroom server serves them at /mcp (what
// Claude Desktop uses, through mcp/bridge.mjs), and mcp/server.ts over stdio.
import { ensureFilmLocal, localCopy } from "../server/services/assets.js";
import { replyJson } from "../server/lib/http.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { assetPath, createProject, listProjects, loadProject } from "../server/services/projects.js";
import { hasFfmpeg } from "../server/services/exporter.js";
import { castOf, nameOf, shotChars } from "../shared/cast.js";
import { dependsOn } from "../shared/continuity.js";
import { baseFile, baseOf, contSource, isCopy, isStyleFrameGroup, waitingText } from "../shared/frames.js";
import * as images from "../server/services/images.js";
import { contactSheet, type SheetTile } from "../server/lib/contactsheet.js";
import { sizeOf } from "../shared/format.js";
import type { Film } from "../shared/types.js";
import { shotName } from "../server/services/plan-checks/context.js";
import * as draft from "./draft.js";
import { readOnlyQuery } from "../server/store/making.js";
import { DATA_COLLECTION } from "../server/config.js";
import * as editor from "../server/services/editor.js";
import { FPS, secondsToFrames, framesToSeconds } from "../shared/edit.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const text = (v: unknown) => ({
  content: [{ type: "text" as const, text: typeof v === "string" ? v : replyJson(v, 1) }],
});
const fail = (e: unknown) => ({ isError: true, ...text(e instanceof Error ? e.message : String(e)) });
const run =
  <A>(fn: (a: A) => unknown) =>
  async (a: A) => {
    try {
      return text(await fn(a));
    } catch (e) {
      return fail(e);
    }
  };

const film = z.string().describe("The film's id, from list_films (e.g. my-film)");
const fields = z.record(z.string(), z.unknown());
const shotId = z.union([z.number(), z.string()]).describe("The shot's id (never its number)");
const shotN = z.number().int().min(1).describe("The shot's number in the draft: shot 17 is 17");
// A shot is named by exactly one of its id or its number.
function shotKey(id: number | string | undefined, n: number | undefined): draft.ShotKey {
  if ((id === undefined) === (n === undefined))
    throw new Error("Name the shot by its id or by n (its number): one of the two.");
  return n !== undefined ? { n } : id!;
}
// Audio drafts place onto the *live film*'s Edit timeline, not the draft, so a shot number there means
// p.shots[n-1] of the live film (the same numbering list_shots and get_film use), never the draft's own shot list.
async function resolveLiveShotId(filmId: string, sid: number | string | undefined, n: number | undefined) {
  if (sid === undefined && n === undefined) return null;
  if (sid !== undefined && n !== undefined) throw new Error("Name the shot by id or by n, not both.");
  if (n === undefined) return sid!;
  const p = await loadProject(filmId);
  const s = p.shots[n - 1];
  if (!s) throw new Error(`No shot ${n}: ${filmId} has ${p.shots.length} shots.`);
  return s.id;
}
// editor.makeAudioDraft returns the full detail any caller might want (tests, a future page use); Claude only
// ever gets the placed item and where it landed, never the library echoed back in full.
const audioDraftReply = (r: Awaited<ReturnType<typeof editor.makeAudioDraft>>) => ({
  item: r.item,
  position: r.position,
  rev: r.rev,
  usage: r.usage,
});
// One shot change, as set_shot and each item of set_shots take it.
const shotItem = {
  id: shotId.optional(),
  n: shotN.optional(),
  fields,
  after: z.union([shotId, z.null()]).optional(),
  afterN: shotN.optional(),
};
type ShotItem = z.infer<z.ZodObject<typeof shotItem>>;
function shotChange({ id, n, fields: f, after, afterN }: ShotItem): draft.ShotChange {
  if (after !== undefined && afterN !== undefined) throw new Error("Give after or afterN, not both.");
  return { key: shotKey(id, n), fields: f, after: afterN !== undefined ? { n: afterN } : after };
}

// The film's shots in timeline order, one short row each: number, label and id, place, who's in it, what's approved.
// get_film has everything; this answers "what's the order and where are we" without it.
export async function shotList(id: string): Promise<string> {
  const p = await loadProject(id);
  return p.shots
    .map((s, i) => {
      const place = p.locations.find(l => l.id === s.loc)?.name || s.loc || "no place",
        who = shotChars(p, s).map(nameOf).join(", ") || "nobody",
        approved = [
          s.frame.status === "approved" && "frame",
          s.endFrame === "own" && s.end.status === "approved" && "last frame",
          s.clip.status === "approved" && "clip",
        ].filter(Boolean);
      return `${i + 1} "${s.label || s.id}" (id ${s.id}) · ${place} · ${who} · approved: ${approved.join(", ") || "nothing"}`;
    })
    .join("\n");
}

// What Generate would send for a frame of the live film, now: the full prompt and the pictures in the order they're
// attached, each with its label, file and role. Built by images.preview, the same composing Generate and Copy prompt
// use. `note` says when Generate copies a picture instead of drawing; `blocked` gives every reason Generate would refuse
// now (images.refusals, the checks Generate itself runs: not made yet, already being made, over budget...).
export interface FramePreview {
  frame: string;
  prompt: string;
  pictures: { n: number; label: string; file: string | null; role: string }[];
  note?: string;
  blocked?: string;
}
export async function framePreview(id: string, key: draft.ShotKey, last = false): Promise<FramePreview> {
  const p = await loadProject(id);
  const i = typeof key === "object" ? key.n - 1 : p.shots.findIndex(s => String(s.id) === String(key));
  const s = p.shots[i];
  if (!s)
    throw new Error(
      typeof key === "object"
        ? `No shot ${key.n}: the film has ${p.shots.length} shots.`
        : `No shot with id ${key} in the film.`,
    );
  const name = `${shotName(p.shots, s.id)} (id ${s.id})`;
  if (last && s.endFrame !== "own")
    throw new Error(`${name} has no last frame of its own (endFrame is "${s.endFrame}"): Generate makes none.`);
  const frame = `${name}, ${last ? "last frame" : "first frame"}`,
    b = baseOf(s);
  // Every refusal, from the same checks Generate runs, in Generate's words: the first is the one a person would see.
  const why = images
    .refusals(p, last ? "end" : "kf", s.id)
    .map(r => r.message)
    .join(" ");
  const blocked = why ? { blocked: why } : {};
  if (!last && isCopy(b)) {
    const src = baseFile(p, s, b);
    return {
      frame,
      prompt: "",
      pictures: [],
      ...(src ? { note: `Generate copies ${src} instead of drawing: nothing is sent.` } : {}),
      ...blocked,
    };
  }
  const c = await images.preview(id, last ? "end" : "kf", s.id);
  // Generate first takes the real last frame of the clip a continuity picture comes from, which can change that picture.
  const cont = !last && contSource(p, s),
    pending = cont && cont.clip.file && cont.clip.lastFrame?.from !== cont.clip.file;
  return {
    frame,
    prompt: c.prompt,
    pictures: c.files.map((f, k) => ({ n: k + 1, ...f })),
    ...(pending
      ? {
          note: `Generate first takes the last frame of ${shotName(p.shots, cont.id)}'s clip as the continuity picture.`,
        }
      : {}),
    ...blocked,
  };
}

// Every frame's current picture in one small tiled JPEG, labelled by timeline number ("2 END" for a shot's own last
// frame when last is true), and a line saying what's on it. Built in memory: nothing is written into the film.
const NO_FFMPEG =
  "The contact sheet needs ffmpeg, which isn't installed on this Mac. Install it with: brew install ffmpeg";
export async function contactSheetOf(id: string, last = false): Promise<{ image: Buffer; text: string }> {
  const p = await loadProject(id);
  if (!p.shots.length) throw new Error(`${id} has no shots yet.`);
  if (!hasFfmpeg()) throw new Error(NO_FFMPEG);
  await ensureFilmLocal(
    id,
    p.shots.map(s => [s.frame.file, s.end && s.end.file]),
  );
  const file = (f: string | null) => (f ? assetPath(id, f) : null);
  const tiles: SheetTile[] = p.shots.flatMap((s, i) => [
    { label: String(i + 1), file: file(s.frame.file) },
    ...(last && s.endFrame === "own" ? [{ label: `${i + 1} END`, file: file(s.end.file) }] : []),
  ]);
  const f = sizeOf(p),
    image = await contactSheet(tiles, f.w / f.h);
  const none = p.shots.flatMap((s, i) => (s.frame.file ? [] : [i + 1])),
    ends = tiles.filter(t => t.label.endsWith(" END")).map(t => t.label);
  return {
    image,
    text:
      `${p.title}: ${p.shots.length} frames, numbered by timeline` +
      (ends.length ? `, with own last frames as ${ends.join(", ")}` : "") +
      `. No picture yet: ${none.join(", ") || "none"}. A "?" tile is a picture Darkroom couldn't read. ` +
      "Look at any one in full with view_picture.",
  };
}

// A server with every tool and resource registered. One per connection (the HTTP route makes one per request).
export function createMcpServer() {
  const server = new McpServer({ name: "darkroom", version: "1.0.0" });
  // ---------- the rules ----------
  const RULES = [
    ["playbook", "docs/claude-playbook.md", "How to set up and run a film: the rules every plan follows"],
    ["prompt-guide", "prompts/guide.md", "How to write image and motion prompts, per model"],
    ["story", "docs/story-rules.md", "The story rules: check every story and shot list against them"],
  ] as const;
  for (const [name, file, description] of RULES)
    server.registerResource(
      name,
      `darkroom://rules/${name}`,
      { description, mimeType: "text/markdown" },
      async uri => ({
        contents: [{ uri: uri.href, text: fs.readFileSync(path.join(ROOT, file), "utf8") }],
      }),
    );
  server.registerTool(
    "read_rules",
    {
      description: "Read the playbook, the prompt guide and the story rules before planning or changing any film.",
      inputSchema: { which: z.enum(["playbook", "prompt-guide", "story"]) },
    },
    run(({ which }) => fs.readFileSync(path.join(ROOT, RULES.find(r => r[0] === which)![1]), "utf8")),
  );

  // ---------- reading ----------
  server.registerTool(
    "list_films",
    { description: "Every film in Darkroom: id, title, shape and number of shots." },
    run(async () =>
      Promise.all(
        (await listProjects()).map(async f => {
          const p = await loadProject(f.id);
          return { id: p.id, title: p.title, format: p.format, shots: p.shots.length, loadedPlan: p.planVersion };
        }),
      ),
    ),
  );

  // Same route the UI's "+ New film" button calls (server/routes.ts POST /api/projects → createProject): one film,
  // empty but for its title and whatever carryFrom brings over, open at once on the live film - never through the
  // draft/plan system, the same way the button itself never does. This tool can only ever make a new film; it has
  // no way to touch an existing one's posts or trigger a post - that stays a person's call, on Darkroom's own Post step.
  server.registerTool(
    "create_film",
    {
      description:
        'Start a new film in Darkroom, the same as clicking "+ New film": empty but for its title (left out: "Untitled film", "Untitled film 2", …, same as the button) and, if carryFrom names an existing film, its style bible, motionStyle, negative, voices, models and lead character (sheet, design, views) carried over for a sibling film in the same look. Returns the new film\'s id: use it with set_film, set_character, set_location and set_shot to build it out, the same as any other film. There is no tool to post a film or touch its posts; that stays on Darkroom\'s own Post step.',
      inputSchema: {
        title: z.string().optional().describe('Left out: "Untitled film" (or "Untitled film 2", … if that\'s taken)'),
        carryFrom: film.optional().describe("An existing film's id to carry its look and lead character over from"),
      },
    },
    run(async ({ title, carryFrom }) => {
      const p = await createProject(title || "", { carryFrom: carryFrom || null });
      return { id: p.id, title: p.title, format: p.format, carriedFrom: carryFrom || undefined };
    }),
  );

  // A frame written before the picture it builds on was approved, now ready to make: Claude rereads its prompt
  // against that picture first.
  function rereadNote(p: Film, i: number): string | undefined {
    const s = p.shots[i],
      deps = dependsOn(p.shots, i);
    if (s.frame.status !== "empty" || !s.prompt.trim() || !deps.length || waitingText(p, s)) return undefined;
    const names = deps.map(d => `${shotName(p.shots, d.id)}'s ${d.end ? "last frame" : "picture"}`);
    return `ready to make: view ${names.join(" and ")} and reread this prompt against it before the user generates`;
  }

  // The live film as Darkroom has it now: what's approved, what each picture file is (view it with view_picture).
  async function filmState(id: string) {
    const p = await loadProject(id),
      pic = (f: { file: string | null; status: string }) => ({ file: f.file, status: f.status });
    return {
      id: p.id,
      title: p.title,
      format: p.format,
      style: p.style,
      motionStyle: p.motionStyle,
      // The file every other prompt attaches as "the style reference image" (server/prompts/compose.ts) - usually
      // an approved style frame's picture, but it can be any approved picture promoted with "Use as style
      // reference" (Animate), which is why this is the file itself and not just a style frame's own isStyleRef.
      styleRef: p.styleRef || undefined,
      loadedPlan: p.planVersion,
      characters: castOf(p).map(c => ({
        id: c.id,
        name: nameOf(c),
        sheet: c.sheet,
        approved: !!c.locked,
        sheetPrompt: c.sheetPrompt,
      })),
      props: p.props.map(x => ({
        id: x.id,
        name: x.name,
        sheetPrompt: x.sheetPrompt || "",
        sheet: x.sheet,
        approved: !!x.locked,
      })),
      locations: p.locations
        .filter(l => !isStyleFrameGroup(p, l))
        .map(l => ({
          id: l.id,
          name: l.name,
          angleOf: l.set,
          reference: l.anchor || undefined,
          picture: pic(l.still),
          prompt: l.prompt,
        })),
      // Style frames (December v2, playbook 4.6/12): reference pictures, not real settings a shot can use - their
      // own step, after Locations. loc/chars/props are what they attach as real pictures (see set_location).
      styleFrames: p.locations
        .filter(l => isStyleFrameGroup(p, l))
        .map(l => ({
          id: l.id,
          name: l.name,
          angleOf: l.set,
          loc: l.loc || undefined,
          chars: l.noChar ? [] : l.chars && l.chars.length ? l.chars : ["main"],
          props: l.props || [],
          picture: pic(l.still),
          prompt: l.prompt,
          isStyleRef: !!p.styleRef && p.styleRef === l.still.file,
        })),
      shots: p.shots.map((s, i) => ({
        n: i + 1,
        id: s.id,
        label: s.label,
        loc: s.loc,
        chars: s.noChar ? [] : s.chars.length ? s.chars : ["main"],
        tier: s.tier,
        dur: s.dur,
        action: s.action,
        cam: s.cam,
        vo: s.vo,
        frame: pic(s.frame),
        prompt: s.prompt,
        base: baseOf(s),
        contRef: s.contRef && s.contRef !== "none" ? s.contRef : undefined,
        waiting: waitingText(p, s) || undefined,
        reread: rereadNote(p, i),
        endFrame: s.endFrame,
        end: s.endFrame === "own" ? pic(s.end) : undefined,
        clip: { file: s.clip.file, status: s.clip.status },
        motion: s.motion,
      })),
    };
  }
  server.registerTool(
    "get_film",
    {
      description:
        "The film as it is in Darkroom now: characters, locations, style frames and shots with their prompts, picture files and approval. Look at approved pictures with view_picture before writing anything that builds on them.",
      inputSchema: { film },
    },
    run(({ film: id }) => filmState(id)),
  );
  server.registerTool(
    "list_shots",
    {
      description:
        "The shots in timeline order, one short line each: number, \"label\" (id), place, who's in it, and what's approved (frame, last frame, clip). Use it for the order and where things stand; get_film has the prompts and files.",
      inputSchema: { film },
    },
    run(({ film: id }) => shotList(id)),
  );

  server.registerTool(
    "view_picture",
    {
      description:
        "Look at one of the film's pictures (a location, frame, last frame or sheet) by its file, from get_film. Always look before writing a prompt that builds on a picture, then record what you saw with record_seen.",
      inputSchema: { film, file: z.string().describe("The picture's file, e.g. settings/bridge-upload_2026….jpg") },
    },
    async ({ film: id, file }) => {
      try {
        const src = await localCopy(id, file).catch(() => assetPath(id, file));
        if (!fs.existsSync(src)) throw new Error(`No picture ${file} in ${id}.`);
        let bytes = fs.readFileSync(src),
          mimeType = /\.png$/i.test(file) ? "image/png" : "image/jpeg";
        // Big pictures are scaled to 1280 wide so they fit the conversation; the look and layout stay.
        if (hasFfmpeg() && bytes.length > 600_000) {
          const out = path.join(os.tmpdir(), `darkroom-view-${process.pid}.jpg`);
          execFileSync("ffmpeg", ["-v", "error", "-y", "-i", src, "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", out]);
          bytes = fs.readFileSync(out);
          mimeType = "image/jpeg";
        }
        return { content: [{ type: "image" as const, data: bytes.toString("base64"), mimeType }] };
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "frame_preview",
    {
      description:
        "Exactly what Generate would send for one frame of the film as Darkroom has it now (not the unloaded draft): the full prompt, and the pictures attached in order, each with its label, file and role. Name the shot by n (its timeline number) or id; last: true for its own last frame. Check it before the user pays; note says when Generate copies a picture instead; blocked lists every reason Generate would refuse now (from the checks Generate itself runs: a missing picture or prompt, already being made, over the budget cap), the first being the one the user would see.",
      inputSchema: { film, id: shotId.optional(), n: shotN.optional(), last: z.boolean().optional() },
    },
    run(({ film: id, id: sid, n, last }) => framePreview(id, shotKey(sid, n), !!last)),
  );

  server.registerTool(
    "contact_sheet",
    {
      description:
        "One small picture of every frame's current picture, tiled in timeline order and labelled by number, so the whole film fits in view. last: true adds each shot's own last frame (labelled \"2 END\"). Use view_picture to look at one in full.",
      inputSchema: { film, last: z.boolean().optional() },
    },
    async ({ film: id, last }) => {
      try {
        const r = await contactSheetOf(id, !!last);
        return {
          content: [
            { type: "image" as const, data: r.image.toString("base64"), mimeType: "image/jpeg" },
            { type: "text" as const, text: r.text },
          ],
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_draft",
    {
      description:
        "The plan being built for this film (what publish_plan will send). It starts from the last published plan.",
      inputSchema: { film },
    },
    run(({ film: id }) => draft.loadDraft(id)),
  );

  server.registerTool(
    "check_draft",
    {
      description:
        "Run the plan check on the whole draft: every error and warning. Errors block publishing; warnings are reminders. A change only answers with errors and the issues on what it touched, so look here for the other reminders. followed: what the draft just took from Darkroom (shots the user added, deleted or moved), said once.",
      inputSchema: { film },
    },
    run(async ({ film: id }) => {
      const { d, followed } = await draft.openDraft(id),
        issues = await draft.checkDraft(id, d);
      return {
        ...(followed.length ? { followed } : {}),
        errors: issues.filter(x => x.level === "error"),
        warnings: issues.filter(x => x.level === "warn"),
      };
    }),
  );

  // ---------- changing the draft, one item at a time ----------
  server.registerTool(
    "set_film",
    {
      description:
        "Set film-wide fields: title, format (9:16 or 16:9), style (the style bible), styleLimits (short: what a picture can't show on its own - e.g. no mouths move, full-bleed, film grain - sent in place of the full style bible once the film has an approved style frame, playbook 4.6/12), motionStyle (12 words at most), sound (how dense the sound is and what it's like, direction for the sound pass, never pasted into a sound prompt itself - playbook 6.4; run_sound_pass refuses to start while it's empty), negative, models, styles, voices, note, plants - these go in the draft, like every other plan field, and wait on the user's own Load click. styleRef is the one exception: the file (from get_film or a style frame's picture) that every other prompt attaches as the style reference image - it must be an approved style frame's current picture, and takes effect on the live film at once (null clears it), the same as clicking \"Use as style reference\" on the Animate page.",
      inputSchema: { film, fields },
    },
    run(async ({ film: id, fields: f }) => {
      const rest = { ...f };
      let styleRefDone: string | undefined;
      if ("styleRef" in rest) {
        const sr = rest.styleRef;
        delete rest.styleRef;
        if (sr !== null && typeof sr !== "string")
          throw new Error("styleRef must be a picture file (string) or null to clear it.");
        await (sr === null ? images.setStyleRef(id, null) : images.setStyleRefToFile(id, sr));
        styleRefDone = `Set styleRef to ${sr ?? "(cleared)"}.`;
      }
      if (!Object.keys(rest).length) return { done: styleRefDone, issues: [], otherErrors: [], errors: 0, warnings: 0 };
      const report = await draft.setFilm(id, rest);
      return styleRefDone ? { ...report, done: `${styleRefDone} ${report.done}` } : report;
    }),
  );
  server.registerTool(
    "set_character",
    {
      description:
        'Add or change one character. id "main" is the lead (name, character, sheetPrompt, design, sheetRefs, sheetLayout, anchors, matte). One character per sheet: never a group. A sheet prompt that names another character must attach that sheet ("sheet:<id>" in sheetRefs). Voices are the user\'s call alone, enforced in code: ttsVoice is refused here, whoever asks for it - suggest options with list_voices, but they set the voice themselves on the Edit page\'s Voice tab.',
      inputSchema: { film, id: z.string(), fields },
    },
    run(({ film: id, id: cid, fields: f }) => draft.upsertCharacter(id, cid, f)),
  );
  server.registerTool(
    "remove_character",
    { description: "Remove a character no shot shows (never the lead).", inputSchema: { film, id: z.string() } },
    run(({ film: id, id: cid }) => draft.removeCharacter(id, cid)),
  );
  server.registerTool(
    "set_location",
    {
      description:
        "Add or change one location or camera angle (fields: name, desc, prompt, set = the location it's an angle of, anchor, styleFrame, loc, chars, noChar, props, sheetRefs, map, ambience, sceneAmbience, redo). A new angle must change direction or vantage from its main, not just distance, and say what makes it unmistakable (playbook 4.4). styleFrame: true marks a style frame (playbook 4.6/12) - a reference picture the film's rendering is checked against, on its own step after Locations, not a real setting a shot can use. You can add more than one (e.g. a second one for an insert in a different medium) and give each its own angles with set, the same way a location gets angles; name each one \"Style Frame: <what it is>\" (e.g. \"Style Frame: Claymation\"). Because it comes after Characters and Locations, give it loc (an existing, ideally approved location's id - its still attaches as a real reference instead of being redescribed), chars (character ids shown - their sheets attach; unset defaults to the lead, noChar: true shows nobody) and props (prop ids shown - their sheets attach), the same pickers a shot has. Its own prompt should then only say the staging/action/light, never redescribe who or where - that's what the attached pictures are for. sheetRefs attaches extra pictures this location's own prompt sends, the same way a character or prop sheet's does (\"sheet:<id>\" a character's sheet, another location's id, or \"file:<picture>\", each optionally { id, role }): draw a kitchen from a reference photo, or carry a prop or a character's look into a place without redescribing it in words. Approving a style frame's picture sets the film's style reference automatically, and keeps following that same style frame through its later approved versions too; it never overwrites one the user has since promoted to a different picture with \"Use as style reference\" (Animate) - set_film's own styleRef field can also point it at a specific approved style frame picture directly. Changing an approved prompt needs redo: true. ambience (playbook 6.4) is this location's own room tone / background bed for the sound pass; sceneAmbience is a per-scene override ({ [sceneTag]: text }), falling back to ambience when a scene has no entry. get_sound resolves every shot's location up through set to its main location and groups the cut into scenes by that main location's ambience (sceneAmbience first, else ambience) - set these on the main location, not on an angle, since an angle's own ambience is never read.",
      inputSchema: { film, id: z.string(), fields },
    },
    run(({ film: id, id: lid, fields: f }) => draft.upsertLocation(id, lid, f)),
  );
  server.registerTool(
    "remove_location",
    { description: "Remove a location no shot or angle uses.", inputSchema: { film, id: z.string() } },
    run(({ film: id, id: lid }) => draft.removeLocation(id, lid)),
  );
  server.registerTool(
    "set_shot",
    {
      description:
        'Add or change one shot (any shot field: label, action, cam, vo, ends, beat, scene, tier, dur, loc, chars, base, prompt, motion, endFrame, endPrompt, mid, camera, insert, noChar, props, …). mid is up to 3 middle frames, each { prompt }: ordered keyframes between this shot\'s first and last frame, drawn once the one before them is approved (playbook: middle frames). Add one for a shot 4s or longer with two or more action beats, a pose the story depends on partway through, or a reveal; the plan check warns, never blocks, when a shot like that has none. A shot with any mid entry always generates on Kling 4 image-to-video (the acting tier\'s model), whatever its own tier says — the one model Darkroom has wired to take middle keyframes — so a "move" or "reveal" shot that grows a middle frame still works, just on that model instead of its usual one; the shot card shows "Kling 4 (middle frame)" when this applies. Changing an already-approved middle frame\'s prompt needs redo: true, the same as endPrompt. endFrame is "none" (no last frame), "own" (a picture drawn for this shot alone, from endPrompt — the Animate step\'s "A picture made for this shot") or "shot:<id>" (the clip lands exactly on that shot\'s first frame instead, the same chain-link syntax as base — the Animate step\'s "Shot N\'s first frame"; pick the id of the shot it should land on, not a position, so it keeps pointing at that shot even if others are added, removed or reordered around it). camera (feature 4; null for a static shot) is the camera move as data, never prose: { type, direction, distance, speed, easing, hold }. type is one of locked, push, pull, pan, tilt, truck, pedestal, orbit, crane, roll, handheld — geometry only, never a look or story word. direction is left/right/up/down where the type takes one; distance is small/medium/large (or distanceM, a metres number); speed is slow/medium/fast; easing is linear/ease-in/ease-out/both; hold holds at the end position. Darkroom renders this into the model\'s prompt wording itself (cameraToPrompt) and shows it on the shot card as one editable line the user can override; don\'t also hand-write the camera sentence in motion once camera is set. A travelling type (anything but locked, push or pull) can\'t have a drawn last frame (endFrame: "own") — the plan check refuses that. tier: "camera" (feature 4 slice 3) puts this shot on MiniMax H3 Max Camera Controls, which sends the camera field as a real value instead of prose, not cameraToPrompt wording — only on a still scene, with no body action in motion (the plan check errors if there is one), and only for a move it actually has: push, pull, pan, tilt, truck, pedestal or roll (orbit, crane and handheld aren\'t wired for it; the plan check names which when one is missing). You may suggest or set tier: "camera" for a shot that is genuinely a still-scene camera move of that kind — never reflexively for every camera move, and Darkroom itself never sets it: it is picked only here, by you, or by the user switching a shot\'s quality in Darkroom. Leave tier as standard/hero/acting for anything else and let cameraToPrompt carry the move as wording, same as today. tier: "move" (feature 6) puts the shot on MiniMax H3 Max\'s own image-to-video endpoint, camera-first wording with a bracket command in front (e.g. "[Pan right] the camera pans right, …") — for a camera-led shot where the character still moves (whips, shakes, hard pushes, handheld); unlike "camera" it doesn\'t freeze the scene, so a body action is fine. Explicit only, same as "camera" — never auto-routed. tier: "reveal" puts the shot on Kling 4 Reference-to-Video, camera wording as a timed span ("0-5s: …"), for a pan or push that reveals someone who isn\'t in the first frame. It takes clipRefs, a list naming reference pictures: "char:<id>" (that character\'s sheet), "prop:<id>" (a prop\'s sheet), "loc:<id>" (a location\'s still) or "shot:<id>" (that shot\'s own approved frame). Darkroom resolves each to a file and writes the @ImageN tags into the prompt itself — don\'t write them yourself. clipRefs only means anything on tier: "reveal"; every entry must already be approved in Darkroom (the plan check errors otherwise). A "shot:" entry can copy that shot\'s pose and props onto this one (the plan check warns) — prefer a character or prop sheet, or say in the motion prompt what to ignore. scene (optional, e.g. "dinner", "act3-party") scopes the returning-character rule: a character back in a setting only has to build on or contRef an earlier frame of theirs there if that earlier shot has the same scene; shots with no scene are checked against the whole film, as before. Name it by n, its number in the draft (shot 17 is n: 17, as the plan check names it), or by id; a new shot needs an id. Place it with after (an id, null = first) or afterN (a number); leave both out to keep its place, or to add it at the end. Answers name shots as shot 17 "label" (id 13); base and contRef still take ids (shot:13).',
      inputSchema: { film, ...shotItem },
    },
    run(({ film: id, ...c }) => draft.upsertShots(id, [shotChange(c)])),
  );
  server.registerTool(
    "set_shots",
    {
      description:
        "Change or add many shots in one call (e.g. every last frame): a list of the same items set_shot takes ({id or n, fields, after or afterN}), made in order, so a number names the shot as the draft stands at that item. Answers with one report: issues on every touched shot, plus every error. If any item is refused, none is made.",
      inputSchema: { film, shots: z.array(z.object(shotItem)).min(1) },
    },
    run(({ film: id, shots }) =>
      draft.upsertShots(
        id,
        shots.map((c, i) => {
          try {
            return shotChange(c);
          } catch (e) {
            throw new Error(`Change ${i + 1}: ${e instanceof Error ? e.message : e} Nothing was changed.`);
          }
        }),
      ),
    ),
  );
  server.registerTool(
    "remove_shot",
    {
      description:
        "Remove a shot from the plan, named by n (its number in the draft) or id. If it has pictures or a clip in Darkroom, loading drops them: ask the user first, then pass confirm: true. A shot the user added in Darkroom can't be removed by a plan: they delete it on its card.",
      inputSchema: { film, id: shotId.optional(), n: shotN.optional(), confirm: z.boolean().optional() },
    },
    run(({ film: id, id: sid, n, confirm }) => draft.removeShot(id, shotKey(sid, n), !!confirm)),
  );
  server.registerTool(
    "set_prop",
    {
      description:
        'Add or change one prop (name, desc, sheetPrompt, sheetRefs). sheetPrompt describes the object alone for its prop sheet, made in Gemini: shape, materials, colors and details; Darkroom adds the sheet layout and the film\'s look. sheetRefs attaches pictures the way a character\'s does ("sheet:<id>", a location id or "file:<picture>", each optionally { id, role }): a toy of a character attaches that character\'s sheet.',
      inputSchema: { film, id: z.string(), fields },
    },
    run(({ film: id, id: pid, fields: f }) => draft.upsertProp(id, pid, f)),
  );
  server.registerTool(
    "record_seen",
    {
      description:
        "Record what an approved picture actually shows (left/right of every landmark, camera, what's in frame) after viewing it. The plan check needs this before prompts build on it. One picture (file, note), or many at once in seen: [{file, note}]; if any is refused, none is recorded.",
      inputSchema: {
        film,
        file: z.string().optional(),
        note: z.string().optional(),
        seen: z.array(z.object({ file: z.string(), note: z.string() })).optional(),
      },
    },
    run(({ film: id, file, note, seen }) => {
      if ((seen === undefined) === (file === undefined))
        throw new Error("Give one picture (file and note) or a list in seen: one of the two.");
      return draft.recordSeenMany(id, seen ?? [{ file: file!, note: note ?? "" }]);
    }),
  );

  // ---------- data ----------
  if (DATA_COLLECTION)
    server.registerTool(
      "query_data",
      {
        description:
          "Ask a question of Darkroom's recorded data with one read-only SQL SELECT (Postgres; at most 500 rows). Tables: generations (film, kind, item_id, mode, provider, model, tier, cost, seconds, params, error, output_file, mock), outcomes (generation_id, film, item_kind, item_id, kind approved|unapproved|rejected|replaced|small-fixed|restored|take-chosen|cleared, reason, ms_since_ready, at, mock), prompt_edits (film, item_kind, item_id, field, by human|plan, had_result, at), plan_versions, outside_copies, events (session, at, name, film, step, shot, label, data, mock), edits (film, doc jsonb — the live Edit timeline; use get_edit instead for the current film's own cut, this is for cross-film SQL), edit_history (film, rev, by human|claude, label, doc jsonb, at — every past write to the Edit timeline, newest first by id). Leave out test mode with WHERE mock = false. Example: SELECT model, count(*) made FROM generations WHERE mock = false AND error IS NULL GROUP BY model. It can't change anything.",
        inputSchema: { sql: z.string().describe("One SELECT (or WITH ... SELECT) statement, no semicolons inside") },
      },
      run(({ sql }) => readOnlyQuery(sql)),
    );

  // ---------- the Edit timeline (Claude edits the cut on request) ----------
  // Claude edits the cut only when asked, exactly as asked, and checks the result with a render.
  // get_edit/edit_timeline reach every track and
  // item on the film's own Edit step; every write is refused if the timeline changed since `rev` was read (so
  // Claude always re-reads instead of editing blind) and lands a labeled entry in the same history a person's own
  // edits do, undoable from the Edit page exactly like theirs.
  server.registerTool(
    "get_edit",
    {
      description:
        "The film's Edit timeline: every track and, by default, one line per item numbered the way the Edit page itself does (\"clip 2\" means the same thing to the user and to Claude) — id, position, trim, speed, transition, whether it's Claude's own draft. Always carries `rev`: give it back as `baseRev` to edit_timeline so a write based on a stale read is refused instead of silently clobbering a change neither of you has seen. `detail: true` instead returns the full timeline JSON (every field on every item) plus the media library and voice lines — far more tokens, so leave it off unless a field the compact view leaves out is actually needed.",
      inputSchema: {
        film,
        detail: z.boolean().optional().describe("Full timeline JSON, library and lines instead of the compact view"),
      },
    },
    run(({ film: id, detail }) => editor.getEditForClaude(id, { detail: !!detail })),
  );
  const setFields = z
    .object({
      speed: z.number().min(0.25).max(4).optional(),
      volume: z.number().min(0).max(6).optional(),
      fadeInTlFrames: z.number().int().min(0).optional().describe("Timeline frames, 30fps"),
      fadeOutTlFrames: z.number().int().min(0).optional().describe("Timeline frames, 30fps"),
      opacity: z.number().min(0).max(1).optional(),
      scale: z.number().min(0.05).max(5).optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      muted: z.boolean().optional(),
      flag: z.string().nullable().optional().describe("Claude's reason for doubting a sound, on an audio item"),
      role: z.enum(["voice", "effect", "room", "music", "foley"]).optional().describe("an audio item's role"),
    })
    .strict();
  // Feature 13 (+grid-naming addition): a discriminated union, not one flat object with every op's fields
  // optional - each op's own type literally has no field for the other grid (srcFrame vs tlFrame), so sending
  // the wrong one isn't a value mistake to catch, it's an unrecognized key Zod refuses outright (.strict()).
  const editOp = z.discriminatedUnion("op", [
    z
      .object({
        op: z.literal("split"),
        id: z.string(),
        srcFrame: z.number().int().describe("Source frame (that item's own real fps, e.g. 24fps) to split at"),
      })
      .strict(),
    z
      .object({
        op: z.literal("trim"),
        id: z.string(),
        edge: z.enum(["left", "right"]),
        srcFrame: z
          .number()
          .int()
          .describe("Source frame (that item's own real fps, e.g. 24fps) the cut edge moves to"),
      })
      .strict(),
    z
      .object({
        op: z.literal("remove"),
        id: z.string().optional(),
        ids: z.array(z.string()).optional(),
      })
      .strict(),
    z
      .object({
        op: z.literal("move"),
        id: z.string(),
        tlFrame: z.number().int().min(0).optional().describe("A new timeline position, 30fps"),
        track: z.string().optional(),
      })
      .strict(),
    z
      .object({
        op: z.literal("reorder"),
        ids: z.array(z.string()),
        index: z.number().int().min(0),
      })
      .strict(),
    z
      .object({
        op: z.literal("set"),
        id: z.string(),
        fields: setFields.optional(),
      })
      .strict(),
    z
      .object({
        op: z.literal("transition"),
        id: z.string(),
        trans: z.union([
          z
            .object({
              type: z.enum(["dissolve", "black", "white"]),
              tlFrames: z.number().int().min(0).describe("Timeline-frame duration, 30fps"),
            })
            .strict(),
          z.null(),
        ]),
      })
      .strict(),
    z
      .object({
        op: z.literal("freeze"),
        id: z.string(),
        srcFrame: z.number().int().describe("Source frame (that item's own real fps, e.g. 24fps) to hold"),
        holdTlFrames: z.number().int().min(0).optional().describe("Timeline frames to hold, 30fps (default 2s worth)"),
      })
      .strict(),
    z
      .object({
        op: z.literal("tie"),
        id: z.string(),
        to: z.string().describe("The main-track item id to tie to"),
        offsetTlFrames: z
          .number()
          .int()
          .optional()
          .describe("Timeline frames (30fps) from that clip's own start to this item's start"),
      })
      .strict(),
    z.object({ op: z.literal("untie"), id: z.string() }).strict(),
  ]);
  server.registerTool(
    "edit_timeline",
    {
      description:
        "Change the Edit timeline: one or more ops, applied in order, all at once or (if any is refused) none at all. baseRev must be the `rev` get_edit last gave; refused with the timeline's actual current revision if it's stale, rather than overwriting an edit neither of you has seen — call get_edit again and retry. label is a short, specific description of the batch (e.g. \"cut clip 2's last 1s\", \"swapped clips 14 and 15\") — it's what the user sees in the Edit page's history and what Undo names. Two frame grids exist, and each op's own field names say which one applies - not just a naming convention, each op literally has no field for the other grid, so sending the wrong one is refused outright, not silently misread: split/trim/freeze take srcFrame, a SOURCE frame of the item being cut (that clip's own real fps - e.g. 24fps for a generated clip - so a cut lands exactly on a source frame; falls back to the 30fps timeline grid for an item with no source frame grid, like text or an image); everything else (move's tlFrame, tie's offsetTlFrames, freeze's holdTlFrames, fields.fadeInTlFrames/fadeOutTlFrames, trans.tlFrames) is a TIMELINE frame/duration at the fixed 30fps render-output grid. A plain seconds value sent here fails validation immediately (frames are integers) rather than landing on the wrong frame silently. Ops (by id from get_edit, never by number): split {id, srcFrame}; trim {id, edge: \"left\"|\"right\", srcFrame}; remove {id} or {ids} (a sound tied to a removed clip is never deleted with it — the tie clears and it's marked orphan instead); move {id, tlFrame?, track?} (moving a tied sound updates which part of its clip it now sits under, rather than snapping back); reorder {ids, index} to reorder or swap main-track clips (later ones ripple to close the gap or shift, dragging anything tied to them along); set {id, fields: {speed?, volume?, fadeInTlFrames?, fadeOutTlFrames?, opacity?, scale?, x?, y?, muted?, flag?, role?}} (speed time-stretches audio with pitch kept at render; flag and role are audio-only - set flag with a short reason when you doubt a sound, never approve one yourself, use set_sound_status for that); transition {id, trans: {type: \"dissolve\"|\"black\"|\"white\", tlFrames} | null} (main-track clips only); freeze {id, srcFrame, holdTlFrames?} holds a video frame as a new still clip; tie {id, to, offsetTlFrames?} ties an audio item to a main-track item at a timeline-frame offset from its start, so it moves with that clip from then on; untie {id} stops it following, leaving it exactly where it is. Never places anything on the main track that isn't already a video/image item there — these ops move and trim what's already on the timeline, the same primitives the Edit page's own mouse and keyboard shortcuts use.",
      inputSchema: {
        film,
        baseRev: z.number().int().min(0),
        ops: z.array(editOp).min(1),
        label: z.string().describe('A short, specific description of what this batch does, e.g. "trim clip 3"'),
      },
    },
    run(({ film: id, baseRev, ops, label }) => editor.applyOps(id, baseRev, ops as editor.EditOp[], label)),
  );
  server.registerTool(
    "render_frame",
    {
      description:
        "A single still of the cut as it looks at one timeline frame (tlFrame - the render grid, 30fps; never a source frame) — the way to see what's actually on screen before or after an edit. Needs ffmpeg.",
      inputSchema: { film, tlFrame: z.number().int().min(0).describe("Timeline frame, at 30fps") },
    },
    async ({ film: id, tlFrame }: { film: string; tlFrame: number }) => {
      try {
        const r = await editor.renderFrame(id, framesToSeconds(tlFrame, FPS));
        return {
          content: [
            { type: "image" as const, data: r.image.toString("base64"), mimeType: "image/jpeg" },
            { type: "text" as const, text: `The cut at tl frame ${tlFrame}.` },
          ],
        };
      } catch (e) {
        return fail(e);
      }
    },
  );
  server.registerTool(
    "render_frames",
    {
      description:
        "A contact sheet of frames sampled across a timeline range (fromTlFrame/toTlFrame - the render grid, 30fps; never source frames), each tile labelled with its real timeline frame — since Claude can only view images, not video, this is how to find exactly when a mouth moves (for fit_audio), when a hand actually meets an object (for the sound pass's place_sound_at_frame), or check a trim or transition lines up where it should. sampleFps (1-24 over a range of 2.5s or less, for an exact contact frame; 1-12 over anything longer, default 4) times the range's length must come to 60 frames or fewer; narrow the range or lower sampleFps for a longer stretch. zoom crops to a region first (fractions 0-1 of the frame: x,y top-left, w,h size) and tiles it bigger - use it once a first look says roughly where a mouth or a hand's contact is, rather than asking for the whole frame larger. Needs ffmpeg.",
      inputSchema: {
        film,
        fromTlFrame: z.number().int().min(0).describe("Timeline frame, at 30fps"),
        toTlFrame: z.number().int().min(0).describe("Timeline frame, at 30fps, after fromTlFrame"),
        sampleFps: z
          .number()
          .min(1)
          .max(24)
          .optional()
          .describe(
            "Frames sampled per second of the range (not a timeline-frame unit), default 4; max 24 only over a range of 2.5s or less, else 12",
          ),
        zoom: z
          .object({
            x: z.number().min(0).max(1),
            y: z.number().min(0).max(1),
            w: z.number().min(0).max(1),
            h: z.number().min(0).max(1),
          })
          .optional()
          .describe("Crop to this fraction of the frame before tiling, for a closer look (e.g. a mouth or a hand)"),
      },
    },
    async ({
      film: id,
      fromTlFrame,
      toTlFrame,
      sampleFps,
      zoom,
    }: {
      film: string;
      fromTlFrame: number;
      toTlFrame: number;
      sampleFps?: number;
      zoom?: { x: number; y: number; w: number; h: number };
    }) => {
      try {
        const r = await editor.renderFrames(
          id,
          framesToSeconds(fromTlFrame, FPS),
          framesToSeconds(toTlFrame, FPS),
          sampleFps ?? 4,
          zoom,
        );
        return {
          content: [
            { type: "image" as const, data: r.image.toString("base64"), mimeType: "image/jpeg" },
            {
              type: "text" as const,
              text: `${r.frames} frames from tl frame ${fromTlFrame} to tl frame ${toTlFrame} (${r.fps} samples/s), left to right, top to bottom, each labelled with its own timeline time${r.zoomed ? ", cropped to the given zoom" : ""}.`,
            },
          ],
        };
      } catch (e) {
        return fail(e);
      }
    },
  );
  server.registerTool(
    "render_clip",
    {
      description:
        "A short, low-res file of a timeline range for the user to actually watch — Claude can't view video, so this is for when a frame-by-frame check (render_frames) isn't enough and the user should confirm motion for real. Kept at most 20 seconds; the file lives next to the edit's own media and is swept away on a schedule, never exported or treated as a Final. Needs ffmpeg.",
      inputSchema: {
        film,
        fromTlFrame: z.number().int().min(0).describe("Timeline frame, at 30fps"),
        toTlFrame: z.number().int().min(0).describe("Timeline frame, at 30fps, after fromTlFrame, at most 20s later"),
      },
    },
    run(async ({ film: id, fromTlFrame, toTlFrame }: { film: string; fromTlFrame: number; toTlFrame: number }) => {
      const r = await editor.renderClip(id, framesToSeconds(fromTlFrame, FPS), framesToSeconds(toTlFrame, FPS));
      return { ...r, fromTlFrame, toTlFrame, tlFrames: secondsToFrames(r.seconds, FPS) };
    }),
  );
  server.registerTool(
    "check_sound",
    {
      description:
        "As close as Claude gets to hearing its own sound pass: one image, a row of frame thumbnails over a waveform of the real mix, both spanning the same range - so a sound with nothing on screen, or silence under a visible contact, shows up directly. Plus a numeric level (meanDb, peakDb) for every audio item overlapping the range, read off its own file at its own volume - so an effect or foley take that's far too loud next to dialogue is a number, not a guess. Kept to 20s or less to stay quick. Needs ffmpeg.",
      inputSchema: {
        film,
        fromTlFrame: z.number().int().min(0).describe("Timeline frame, at 30fps"),
        toTlFrame: z.number().int().min(0).describe("Timeline frame, at 30fps, after fromTlFrame, at most 20s later"),
      },
    },
    async ({ film: id, fromTlFrame, toTlFrame }: { film: string; fromTlFrame: number; toTlFrame: number }) => {
      try {
        const r = await editor.checkSound(id, framesToSeconds(fromTlFrame, FPS), framesToSeconds(toTlFrame, FPS));
        return {
          content: [
            { type: "image" as const, data: r.image.toString("base64"), mimeType: "image/png" },
            {
              type: "text" as const,
              text: `Frames over a waveform, tl frame ${fromTlFrame} to tl frame ${toTlFrame}. Levels: ${r.levels
                .map(
                  l =>
                    `${l.id} (${l.role ?? "no role"}${l.tie ? `, tied to ${l.tie.to}` : ""}, vol ${l.volume}): tl f${secondsToFrames(l.start, FPS)}-f${secondsToFrames(l.end, FPS)}, mean ${l.meanDb ?? "?"}dB, peak ${l.peakDb ?? "?"}dB`,
                )
                .join("; ")}`,
            },
          ],
        };
      } catch (e) {
        return fail(e);
      }
    },
  );
  server.registerTool(
    "fit_audio",
    {
      description:
        "Apply an exact fix to line an audio item (a voiceover line, usually) up with a clip — a dumb executor, not a decision-maker: Darkroom has no frame-accurate record of when a clip actually speaks a line, so look first with render_frame/render_frames (a video model can say words fast, slow, or near the very end of a clip — a fixed time window is not reliable) and decide the fix yourself, then call this to apply it and report the result. baseRev is the `rev` get_edit last gave; refused if stale. Give at least one: stretch (new speed for the audio item, 0.8-1.25x, pitch kept at render); trimSilence ({startTlFrames?, endTlFrames?} timeline frames of silence cut off the item's own ends - audio has no source-frame grid of its own, so this is the timeline's 30fps grid like everything else here); splitAtTlFrames (absolute timeline frames to split the audio item at, e.g. to place separate bursts of a line under separate moments — each piece keeps its position; move it afterward with edit_timeline); clipSpeed ({id, speed} to slow or speed up the video clip itself instead of or alongside the audio - below 0.9x, real in-between frames are generated instead of letting ffmpeg repeat frames, so it doesn't look like quicksand; this spends from the fal budget and a failure is reported back as interpolationError, but the speed change itself always still applies). All given fixes apply in one write. label is a short description for the edit history, e.g. \"fit VO to shot 2: stretched 1.1x, trimmed 6 frames of lead silence\".",
      inputSchema: {
        film,
        baseRev: z.number().int().min(0),
        item: z.string().describe("The audio item's id, from get_edit"),
        stretch: z.number().min(0.8).max(1.25).optional(),
        trimSilence: z
          .object({
            startTlFrames: z.number().int().min(0).optional(),
            endTlFrames: z.number().int().min(0).optional(),
          })
          .strict()
          .optional()
          .describe("Timeline frames (30fps) of silence to cut off each end"),
        splitAtTlFrames: z.array(z.number().int().min(0)).optional().describe("Timeline frames (30fps) to split at"),
        clipSpeed: z.object({ id: z.string(), speed: z.number().min(0.25).max(4) }).optional(),
        label: z.string().describe('A short description of the fix, e.g. "fit VO to shot 2"'),
      },
    },
    run(({ film: id, baseRev, item, stretch, trimSilence, splitAtTlFrames, clipSpeed, label }) =>
      editor.fitAudio(
        id,
        baseRev,
        item,
        {
          stretch,
          trimSilence: trimSilence
            ? {
                start: trimSilence.startTlFrames != null ? framesToSeconds(trimSilence.startTlFrames, FPS) : undefined,
                end: trimSilence.endTlFrames != null ? framesToSeconds(trimSilence.endTlFrames, FPS) : undefined,
              }
            : undefined,
          splitAt: splitAtTlFrames?.map(f => framesToSeconds(f, FPS)),
          clipSpeed,
        },
        label,
      ),
    ),
  );

  // ---------- audio drafts: the one place these tools can generate something and spend money ----------
  server.registerTool(
    "list_voices",
    {
      description:
        "ElevenLabs voices for generate_voiceover_draft: the ones already in the user's account (mine, ready to speak now) and, if search is given, matches from the shared voice library (added to the account automatically the first time one is used). usage is how much of the month's character plan is used.",
      inputSchema: { search: z.string().optional() },
    },
    run(({ search }) => editor.voices(search || "")),
  );
  server.registerTool(
    "generate_voiceover_draft",
    {
      description:
        "Generate one ElevenLabs voiceover line and place it as a labelled \"Claude's draft\" clip on the film's Voiceover audio track — never the main video track. The user can move, trim or delete it like any other clip; this never decides the final cut, only offers a first take. Pick voice from list_voices. shotId lines the draft up under that shot's real place on the main track right now — refused (call get_edit first) if that shot isn't currently in the cut, rather than placing it somewhere unrelated; leave both shotId and start out to append after the last draft on that track. Returns just the placed item and its position (never the whole media library); the item keeps ElevenLabs' own word-level timing, readable through get_edit's detail view — useful for fit_audio. Spends from the ElevenLabs character plan, not the dollar budget.",
      inputSchema: {
        film,
        text: z.string().describe("The line to speak"),
        voice: z.string().describe("A voice id from list_voices"),
        model: z
          .string()
          .optional()
          .describe("eleven_v3, eleven_multilingual_v2 or eleven_flash_v2_5; default eleven_v3"),
        stability: z.number().min(0).max(1).optional().describe("0 creative, 0.5 natural (default), 1 robust"),
        id: shotId.optional(),
        n: shotN.optional(),
        start: z.number().min(0).optional().describe("Timeline seconds; overrides id/n's position"),
      },
    },
    run(async ({ film: id, text, voice, model, stability, id: sid, n, start }) =>
      audioDraftReply(
        await editor.makeAudioDraft(id, {
          text,
          voice,
          model,
          stability,
          shotId: await resolveLiveShotId(id, sid, n),
          start,
        }),
      ),
    ),
  );
  server.registerTool(
    "generate_sound_effect_draft",
    {
      description:
        'Generate one ElevenLabs sound effect or room bed and place it as a labelled "Claude\'s draft" clip on a free sound track — never the main video track. The user can move, trim or delete it like any other clip; this never decides the final cut, only offers a first take. kind "effect": a one-shot tied to a shot (id or n required) at that shot\'s own place on the main track right now — refused by name if it isn\'t currently in the cut, and refused (after generating — a failed attempt is still recorded) if it comes back longer than that shot\'s own clip, unless designed: true (a sound meant to span clips). kind "room": a background bed, not tied to any one clip — give either a shot (lines up at its start) or an explicit start. durationSeconds (0.5-30, inferred from the text if left out for an effect, defaults to the longest loopable length for a room) and promptInfluence (0-1, how literally it follows the description — default 0.75 for an effect, 0.35 for a room) are optional overrides. Returns just the placed item and its position (never the whole media library).',
      inputSchema: {
        film,
        text: z.string().describe('What the sound should be, e.g. "a heavy metal door slamming shut, echoing"'),
        kind: z
          .enum(["effect", "room"])
          .describe('"effect": a one-shot tied to a shot. "room": a background bed for a scene.'),
        durationSeconds: z.number().min(0.5).max(30).optional(),
        promptInfluence: z.number().min(0).max(1).optional(),
        designed: z
          .boolean()
          .optional()
          .describe("An effect meant to span clips - skips the refusal for outlasting the clip it's tied to"),
        id: shotId.optional(),
        n: shotN.optional(),
        start: z.number().min(0).optional().describe("Timeline seconds; overrides id/n's position"),
      },
    },
    run(async ({ film: id, text, kind, durationSeconds, promptInfluence, designed, id: sid, n, start }) => {
      const resolvedShotId = await resolveLiveShotId(id, sid, n);
      let at = start;
      let tieTo: string | undefined;
      if (resolvedShotId != null) {
        const clip = await editor.mainClipForShot(id, resolvedShotId);
        if (!clip)
          throw new Error(
            `Shot ${resolvedShotId} isn't on the main track right now. Call get_edit to see the current cut.`,
          );
        at = start ?? clip.start;
        tieTo = clip.id;
      }
      if (kind === "effect" && !tieTo) throw new Error("An effect needs a shot (id or n) to tie to.");
      if (at == null) throw new Error("Give a shot (id or n) or an explicit start time.");
      const r = await editor.addSfx(id, {
        text,
        kind,
        at,
        tieTo,
        durationSeconds,
        promptInfluence,
        designed,
        claudeDraft: true,
        shotId: resolvedShotId,
      });
      return { item: r.item, position: r.position, rev: r.rev, usage: r.usage };
    }),
  );

  server.registerTool(
    "generate_foley_draft",
    {
      description:
        "A video-conditioned foley base layer (feature 12): sends a shot's own main-track clip to a model that watches the picture and times its sound to it, instead of guessing from a few frames - a one-shot tied to that clip, the base every scene's targeted effects (generate_sound_effect_draft) sit on top of. Give a shot (id or n); refused by name if it isn't on the main track right now. materialHint is optional and short - real, full-size materials only (\"plush bear, wooden floor\"), never a motion description; the model watches the clip itself for timing. Sends the clip's FULL source at its own speed, not just its kept range, then trims the result down to exactly what's kept - so a very short trim still gives the model enough to work with. numSamples (1-4, default 1) asks for more than one take in the same call; every sample is placed muted - pick one with the mute checkbox in Inspector's sound panel, the rest stay there to compare or delete. model defaults to Mirelo SFX 2.0 (preserves speech already in the clip); \"mmaudio\" is a cheaper fallback with no speech protection, capped at a 30s source. Spends from the fal dollar budget, not the ElevenLabs character plan - refused if it would go over the film's budget cap.",
      inputSchema: {
        film,
        id: shotId.optional(),
        n: shotN.optional(),
        materialHint: z.string().optional().describe('Short, real materials only, e.g. "plush bear, wooden floor"'),
        numSamples: z.number().int().min(1).max(4).optional().describe("How many takes to generate, default 1"),
        model: z.enum(["mirelo", "mmaudio"]).optional().describe('Default "mirelo"; "mmaudio" is a cheaper fallback'),
      },
    },
    run(async ({ film: id, id: sid, n, materialHint, numSamples, model }) => {
      const resolvedShotId = await resolveLiveShotId(id, sid, n);
      if (resolvedShotId == null) throw new Error("Give a shot (id or n) to tie the foley base to.");
      const clip = await editor.mainClipForShot(id, resolvedShotId);
      if (!clip)
        throw new Error(
          `Shot ${resolvedShotId} isn't on the main track right now. Call get_edit to see the current cut.`,
        );
      const r = await editor.addFoley(id, clip.id, { materialHint, numSamples, model, claudeDraft: true });
      return { items: r.items, positions: r.positions, rev: r.rev, cost: r.cost };
    }),
  );

  server.registerTool(
    "generate_dialogue_draft",
    {
      description:
        "Generate a whole scene's spoken exchange in as few ElevenLabs calls as it takes, split by speaker, and place each line as a labelled \"Claude's draft\" clip tied under its own shot — never the main video track. Every shot carrying this scene tag must already be on the main track right now (call get_edit first); every on-screen or off-screen speaker with a matched cast member must already have a voice set — the user's alone, on the Edit page's Voice tab; list_voices can suggest options but there's no tool that sets it — refused by name if one doesn't. A line whose speaker can't be matched to a cast member (narration) is skipped, not generated, and reported back. Each placed line keeps ElevenLabs' own word timing and is tied at offset 0 under its shot's start — a first draft only: check it with render_frames and move it with edit_timeline if the mouth doesn't match. Spends from the ElevenLabs character plan, not the dollar budget.",
      inputSchema: {
        film,
        scene: z.string().describe("The shot.scene tag shared by every shot in this scene"),
      },
    },
    run(async ({ film: id, scene }) => {
      const r = await editor.generateDialogueDraft(id, { scene });
      return {
        placed: r.placed.map(x => ({ item: x.item, position: x.position, speaker: x.speaker, shotId: x.shotId })),
        skipped: r.skipped,
        usage: r.usage,
      };
    }),
  );

  server.registerTool(
    "get_sound",
    {
      description:
        "Everything one pass over the sound needs in one call: the film's Sound field, the cut's scenes (consecutive main-track clips sharing a shot's location and scene, each with its resolved ambience - a scene-level override if the location has one for it, else the location's own default), each clip's kept range, its lines (from vo, tags and all), and its existing sounds (role, status, tie, prompt, flag). Also lists any sound that's lost its clip (orphan: true after the clip it was tied to was removed). Call this before deciding what effects a scene still needs.",
      inputSchema: { film },
    },
    run(({ film: id }) => editor.getSound(id)),
  );
  server.registerTool(
    "run_sound_pass",
    {
      description:
        "Runs the automatable part of a sound pass: one room bed per scene from its resolved ambience (get_sound), and each scene's dialogue (generate_dialogue_draft) for every scene that has a scene tag and lines not yet generated. Refused up front if the film's Sound field is empty - set it first (set_film). Never regenerates a scene's room or a shot's dialogue that's already there, so calling this again is always safe. Effects aren't automated here - they need you to actually look at frames and decide what's happening, with render_frames, generate_sound_effect_draft and place_sound_at_frame, using the fresh get_sound this returns to see what's still needed. Spends from the ElevenLabs character plan for whatever it generates.",
      inputSchema: { film },
    },
    run(({ film: id }) => editor.runSoundPass(id)),
  );
  server.registerTool(
    "place_sound_at_frame",
    {
      description:
        "Places (or repositions) a sound at a timeline frame (tlFrame, 30fps - never a source frame) found with render_frames - the server measures the file's own attack offset (where it actually gets loud, relative to its peak) and sets its position to that frame minus the offset, never a hand-calculated guess. If the item is already tied, the tie's offset is recomputed to match the new position, the same as moving a tied item with edit_timeline. baseRev is the `rev` get_edit last gave; refused if stale.",
      inputSchema: {
        film,
        itemId: z.string().describe("The sound's item id, from get_edit or get_sound"),
        tlFrame: z
          .number()
          .int()
          .min(0)
          .describe("The timeline frame (30fps) the sound should land on, e.g. a contact frame"),
        baseRev: z.number().int().min(0),
      },
    },
    run(({ film: id, itemId, tlFrame, baseRev }) => editor.placeSoundAtFrame(id, { itemId, tlFrame, baseRev })),
  );
  server.registerTool(
    "analyze_clip",
    {
      description:
        "Per-frame motion analysis of a source media file (feature 13, phase 1): free, local, ffmpeg-only. Computed once per file and cached - call again any time, it's cheap after the first call; force: true recomputes. Reports the file's own real fps and SOURCE frame count (srcFrames - never the engine's render-grid FPS=30 - most generated clips are 24fps), a per-frame motion curve, the SOURCE frame (settleSrcFrame) after which motion settles into a quiet tail (null if it never does, or if motion runs to the last frame), a rough playsSlow flag for a clip whose real action seems to finish well before the clip ends, and any hard-cut or flash SOURCE frames (hardCutSrcFrames, flashSrcFrames). Every frame field here is named srcFrame(s) - a source frame of this specific file's own fps - and must never be passed into a tlFrame argument on another tool without converting through that file's own fps first. Doesn't touch the timeline - pure measurement, never applies anything. Narrow claim, checked against a set of the user's own real cuts: settleSrcFrame is a decent, usable signal only for a genuine dead tail - motion that stops and stays stopped. It does NOT predict a cut made for pacing/composition before motion actually stops, a cut made to dodge a later motion event, a deliberate short punch-in, or a dialogue/line hold - those are real edit decisions it has no way to see, and across a set of finished films they account for most of the real tail trims. playsSlow has the same gap, plus its own: it can only ever fire on a clip that has a settleSrcFrame at all, so a clip that plays slow uniformly with no dead tail is invisible to it. Treat every result here as one candidate signal to review, never as what the user would have done.",
      inputSchema: {
        film,
        file: z.string().describe("A media library file path (from get_edit's library, or an item's own file field)"),
        force: z.boolean().optional().describe("Recompute even if a cached result exists"),
      },
    },
    run(({ film: id, file, force }) => editor.analyzeClipForClaude(id, file, !!force)),
  );
  server.registerTool(
    "suggest_cuts",
    {
      description:
        "Turns analyze_clip's findings into one labelled, undoable batch of edit_timeline ops - never a second write path, and never run automatically: only when you ask. Previews by default (dryRun: true): nothing is applied, and tail trims and speed changes are listed separately, each with its own reason, for you to look at - trims give fromSrcFrame/toSrcFrame (that clip's own real fps - these are what gets passed straight into edit_timeline's own srcFrame field, never a tlFrame). With dryRun: false, tail trims ARE applied; a speed change is only applied if applySpeedChanges is also true - a speed-up never happens without explicitly asking for it. Narrow claim, checked against a set of the user's own real cuts (61 clips): this only catches genuine dead-tail trims - motion that stops and stays stopped - and even there it's approximate (1 of 19 predicted trims landed within 3 frames of the real cut, 5 within 6). It will also falsely suggest trimming some clips the user deliberately kept whole (62% of those in the same comparison). It cannot see a pacing cut made before motion actually stops, a cut made to dodge later motion, a deliberate short punch-in, or a dialogue/line hold - always review every item in a batch before asking for dryRun: false, never trust this as \"what the user would have done.\" items defaults to every main-track clip. baseRev is the `rev` get_edit last gave; only matters once dryRun: false actually writes something.",
      inputSchema: {
        film,
        items: z.array(z.string()).optional().describe("EditItem ids to consider; default is every main-track clip"),
        dryRun: z.boolean().optional().describe("Default true: list trims/speed changes without applying anything"),
        applySpeedChanges: z.boolean().optional().describe("Also apply the listed speed changes (dryRun: false only)"),
        baseRev: z.number().int().min(0),
        label: z.string().optional().describe('A short label for the batch, e.g. "Suggested cuts"'),
      },
    },
    run(({ film: id, items, dryRun, applySpeedChanges, baseRev, label }) =>
      editor.suggestCuts(id, { items, dryRun: dryRun ?? true, applySpeedChanges: !!applySpeedChanges, baseRev, label }),
    ),
  );
  server.registerTool(
    "set_sound_status",
    {
      description:
        "Rejects a sound, with a short reason, or leaves it approved - except you can never set approved yourself: that's the user's alone, refused if you try. A rejection is recorded the same place a picture or clip's rejection already is, so it shows up in Making's stats too. To flag a sound you doubt without rejecting it, use edit_timeline's set op with fields: { flag: \"your reason\" } instead - flag is a plain field, not a status.",
      inputSchema: {
        film,
        itemId: z.string().describe("The sound's item id, from get_edit or get_sound"),
        status: z.enum(["rejected"]).describe('Only "rejected" - approving is the user\'s alone'),
        reason: z.string().optional(),
      },
    },
    run(({ film: id, itemId, status, reason }) => editor.setSoundStatus(id, { itemId, status, reason, by: "claude" })),
  );

  // ---------- publishing ----------
  server.registerTool(
    "publish_plan",
    {
      description:
        "Publish the draft as the film's plan, only if the plan check finds no errors. Darkroom then shows a banner and the user clicks Load: nothing changes in the film until they do. Tell them what changed and what to click, and every frame in `waiting` and the picture it waits on.",
      inputSchema: { film, note: z.string().optional() },
    },
    run(({ film: id, note }) => draft.publish(id, note || "")),
  );
  return server;
}
