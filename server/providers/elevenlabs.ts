// ElevenLabs: voiceover and sound effects for the Edit step, using an account's own key (Starter plan). Text to speech,
// text to sound effect, the voices in that account, the shared voice library (adding one to the account
// so it can speak), and the month's character count.
// Docs: https://elevenlabs.io/docs/api-reference
// Test mode never calls it: it returns silence the length a line would take, and a fixed set of voices. The one
// exception is DARKROOM_REAL_PROVIDER_VERIFY=1 (server/config.ts): a narrow, opt-in escape hatch for proving a real
// key/call works from test mode without touching production. FAKE, not MOCK, is what every branch below checks, so
// setting the verify flag alongside DARKROOM_MOCK=1 makes this one provider place real HTTP calls while everything
// else (which database is used, every other provider) stays exactly as test mode normally behaves.
import { MOCK, REAL_PROVIDER_VERIFY, VOICE } from "../config.js";
import { ProviderError } from "../lib/retry.js";
import { logCall } from "../lib/log.js";
import { errorName, errorText } from "../lib/errors.js";
import {
  ElevenDialogueTimestamps,
  ElevenShared,
  ElevenSpeakTimestamps,
  ElevenSubscription,
  ElevenTranscript,
  ElevenVoices,
  outside,
} from "../lib/outside.js";
import { extFor } from "../lib/fsx.js";
import { r3 } from "../../shared/edit.js";

const FAKE = MOCK && !REAL_PROVIDER_VERIFY;

export const ready = () => FAKE || !!VOICE.key;
export const NO_KEY =
  "Voiceover uses your ElevenLabs key. Add ELEVENLABS_API_KEY=… to Darkroom's .env file (in ElevenLabs: your profile → API Keys), then restart Darkroom.";

export interface Voice {
  id: string;
  name: string;
  about: string; // accent, age, gender and use, in a few words
  preview: string | null; // a sample to play
  owner?: string; // shared-library voices: who made it (needed to add it to the account)
  mine: boolean; // in the account, so it can speak now
}

async function call(path: string, init: RequestInit & { json?: unknown } = {}, what: string, projectId: string | null) {
  if (!VOICE.key) throw new ProviderError(NO_KEY, { provider: "elevenlabs" });
  let r: Response;
  try {
    r = await fetch(`${VOICE.api}${path}`, {
      ...init,
      headers: {
        "xi-api-key": VOICE.key,
        ...(init.json ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
      body: init.json ? JSON.stringify(init.json) : init.body,
      signal: AbortSignal.timeout(3 * 60 * 1000),
    });
  } catch (e) {
    logCall(projectId, { provider: "elevenlabs", model: path, purpose: what, error: errorText(e) });
    throw new ProviderError(
      errorName(e) === "TimeoutError"
        ? "ElevenLabs didn't answer in time."
        : `Couldn't reach ElevenLabs: ${errorText(e)}`,
      { provider: "elevenlabs", retryable: true },
    );
  }
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    // Checked for real: an error response has no request-id header, but the error body itself carries one,
    // at detail.request_id — the same value ElevenLabs' own x-trace-id header has. Read defensively: the shape isn't
    // documented, so a reply that doesn't match just leaves this null rather than guessing.
    const requestId: string | null = (() => {
      try {
        return JSON.parse(body)?.detail?.request_id ?? null;
      } catch {
        return null;
      }
    })();
    logCall(projectId, {
      provider: "elevenlabs",
      model: path,
      purpose: what,
      status: r.status,
      received: body.slice(0, 2000),
    });
    const why =
      r.status === 401
        ? "ElevenLabs refused the key. Check ELEVENLABS_API_KEY in .env."
        : /quota|character/i.test(body) && r.status < 500
          ? "This month's ElevenLabs characters are used up. They reset on your plan's renewal date, or upgrade the plan in ElevenLabs."
          : `ElevenLabs ${r.status}: ${body.slice(0, 300)}`;
    throw new ProviderError(why, { status: r.status, provider: "elevenlabs", retryable: r.status >= 500, requestId });
  }
  return r;
}

const about = (labels: Record<string, string> = {}) =>
  [labels.accent, labels.age, labels.gender, labels.description || labels.descriptive, labels.use_case]
    .filter(Boolean)
    .join(", ");

const MOCK_VOICES: Voice[] = [
  { id: "mock-deep", name: "Deep narrator", about: "american, old, male, deep, narration", preview: null, mine: true },
  { id: "mock-young", name: "Young soldier", about: "american, young, male, calm", preview: null, mine: true },
  { id: "mock-woman", name: "Steady woman", about: "british, middle aged, female, warm", preview: null, mine: true },
];

// The voices in the account (premade, ones added by hand, ones designed there): every one can speak right away.
export async function myVoices(): Promise<Voice[]> {
  if (FAKE) return MOCK_VOICES;
  const r = await call("/v1/voices", {}, "list voices", null);
  const j = outside(ElevenVoices, await r.json(), "elevenlabs", "the voices list");
  return j.voices.map(v => ({
    id: v.voice_id,
    name: v.name,
    about: about(v.labels as Record<string, string>),
    preview: (v.preview_url as string) || null,
    mine: true,
  }));
}

// The shared library: thousands of voices, searchable. One has to be added to the account before it can speak.
export async function searchLibrary(search: string, gender = ""): Promise<Voice[]> {
  if (FAKE) return MOCK_VOICES.filter(v => !search || v.name.toLowerCase().includes(search.toLowerCase()));
  const q = new URLSearchParams({ page_size: "30", search, ...(gender ? { gender } : {}) });
  const r = await call(`/v1/shared-voices?${q}`, {}, "search the voice library", null);
  const j = outside(ElevenShared, await r.json(), "elevenlabs", "the voice library");
  return j.voices.map(v => ({
    id: v.voice_id,
    name: v.name,
    about: about(v as unknown as Record<string, string>),
    preview: (v.preview_url as string) || null,
    owner: v.public_owner_id,
    mine: false,
  }));
}

export async function addFromLibrary(owner: string, voiceId: string, name: string) {
  if (FAKE) return { id: voiceId };
  const r = await call(
    `/v1/voices/add/${encodeURIComponent(owner)}/${encodeURIComponent(voiceId)}`,
    { method: "POST", json: { new_name: name } },
    "add a voice",
    null,
  );
  const j = (await r.json()) as { voice_id?: string };
  return { id: j.voice_id || voiceId };
}

// How much of the month's characters are used.
export async function usage() {
  if (FAKE) return { used: 0, limit: 30000 };
  const r = await call("/v1/user/subscription", {}, "check characters", null);
  const j = outside(ElevenSubscription, await r.json(), "elevenlabs", "the plan's character count");
  return { used: j.character_count, limit: j.character_limit };
}

// v3 takes stability only as 0 (creative), 0.5 (natural) or 1 (robust).
const stabilityFor = (model: string, s: number) => (model === "eleven_v3" ? (s < 0.34 ? 0 : s > 0.66 ? 1 : 0.5) : s);

// ElevenLabs' smallest real reply (a one-word line, the shortest sound effect) is far bigger than this; a 200 with
// fewer bytes isn't real audio, so makeAudioDraft must never place it as a draft.
const MIN_AUDIO_BYTES = 1000;
function assertAudio(
  buffer: Buffer,
  projectId: string,
  model: string,
  purpose: string,
  requestId: string | null = null,
) {
  if (buffer.length >= MIN_AUDIO_BYTES) return;
  logCall(projectId, {
    provider: "elevenlabs",
    model,
    purpose,
    status: 200,
    error: `only ${buffer.length} bytes back`,
  });
  throw new ProviderError(
    `ElevenLabs sent back only ${buffer.length} bytes for the ${purpose} — too small to be real audio.`,
    { provider: "elevenlabs", retryable: true, requestId },
  );
}

// Speak one line. Returns MP3 bytes and, for a real call, ElevenLabs' own id for it: checked for real
// against the live /v1/text-to-speech endpoint, which exposes both a `request-id` and a `history-item-id`
// response header. `request-id` is the one kept, matching the column's name and what fal and Gemini keep theirs as.
export async function speak(
  projectId: string,
  { text, voice, model, stability }: { text: string; voice: string; model: string; stability: number },
) {
  // "mock-fail", alongside the MOCK_VOICES ids, is a deliberate sentinel: the only way a test can exercise a failed
  // call (and its recordFailedGeneration row) without reaching the real API, which the fake path never calls.
  if (FAKE && voice === "mock-fail")
    throw new ProviderError("ElevenLabs refused the key. Check ELEVENLABS_API_KEY in .env.", {
      provider: "elevenlabs",
    });
  if (FAKE) return { buffer: silence(text), mime: "audio/wav", requestId: "mock" };
  const r = await call(
    `/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
    {
      method: "POST",
      json: {
        text,
        model_id: model,
        voice_settings: { stability: stabilityFor(model, stability), similarity_boost: 0.75 },
      },
    },
    "voiceover",
    projectId,
  );
  const requestId = r.headers.get("request-id") || null;
  const buffer = Buffer.from(await r.arrayBuffer());
  assertAudio(buffer, projectId, model, "voiceover", requestId);
  logCall(projectId, {
    provider: "elevenlabs",
    model,
    purpose: "voiceover",
    input: { voice, chars: text.length },
    status: r.status,
  });
  return { buffer, mime: "audio/mpeg", requestId };
}

// Word timing for one character of alignment, grouping consecutive non-space characters: a word's start is its
// first character's start, its end is its last character's end. Punctuation stays attached to its word (the same
// text transcribe() would read back), since only whitespace splits.
function wordsFromAlignment(characters: string[], starts: number[], ends: number[]): TranscriptWord[] {
  const words: TranscriptWord[] = [];
  let text = "",
    start = 0;
  for (let i = 0; i < characters.length; i++) {
    if (/^\s*$/.test(characters[i])) {
      if (text) words.push({ text, start, end: ends[i - 1] });
      text = "";
      continue;
    }
    if (!text) start = starts[i];
    text += characters[i];
  }
  if (text) words.push({ text, start, end: ends[characters.length - 1] });
  return words;
}

// speak(), but with ElevenLabs' own word-level timing kept alongside the audio (so Claude's voiceover
// drafts carry it through to get_edit, for fit_audio to line a line up with where a clip actually speaks it).
// Same endpoint, same cost (ElevenLabs bills with-timestamps identically to plain text-to-speech — it's the same
// character count either way, just with alignment data in the reply instead of raw bytes).
export async function speakWithWords(
  projectId: string,
  { text, voice, model, stability }: { text: string; voice: string; model: string; stability: number },
) {
  if (FAKE && voice === "mock-fail")
    throw new ProviderError("ElevenLabs refused the key. Check ELEVENLABS_API_KEY in .env.", {
      provider: "elevenlabs",
    });
  if (FAKE) {
    const buffer = silence(text);
    const secs = buffer.length > 44 ? (buffer.length - 44) / 2 / 8000 : 1;
    const words = text.trim().split(/\s+/).filter(Boolean);
    const per = secs / Math.max(1, words.length);
    return {
      buffer,
      mime: "audio/wav",
      requestId: "mock",
      words: words.map((w, i) => ({ text: w, start: r3(i * per), end: r3((i + 1) * per) })),
    };
  }
  const r = await call(
    `/v1/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=mp3_44100_128`,
    {
      method: "POST",
      json: {
        text,
        model_id: model,
        voice_settings: { stability: stabilityFor(model, stability), similarity_boost: 0.75 },
      },
    },
    "voiceover",
    projectId,
  );
  const requestId = r.headers.get("request-id") || null;
  const j = outside(ElevenSpeakTimestamps, await r.json(), "elevenlabs", "the voiceover with timestamps");
  const buffer = Buffer.from(j.audio_base64, "base64");
  assertAudio(buffer, projectId, model, "voiceover", requestId);
  const words = wordsFromAlignment(
    j.alignment.characters,
    j.alignment.character_start_times_seconds,
    j.alignment.character_end_times_seconds,
  );
  logCall(projectId, {
    provider: "elevenlabs",
    model,
    purpose: "voiceover",
    input: { voice, chars: text.length },
    status: r.status,
  });
  return { buffer, mime: "audio/mpeg", requestId, words };
}

export interface DialogueInput {
  text: string;
  voiceId: string;
}
export interface DialogueLine {
  dialogueInputIndex: number;
  voiceId: string;
  startTimeSeconds: number;
  endTimeSeconds: number;
  words: TranscriptWord[]; // relative to this line's own start (0 at the line's first word), not the whole file's
}
// The real cap: 2,000 characters total across every inputs[].text in one call - the caller
// chunks a longer scene into consecutive calls, not this function.
export const DIALOGUE_MAX_CHARS = 2000;
export const DIALOGUE_MAX_VOICES = 10;
// One scene's exchange in a single call, cut by the caller into one item per line using each segment's own timing.
// https://elevenlabs.io/docs/api-reference/text-to-dialogue/convert-with-timestamps — POST
// /v1/text-to-dialogue/with-timestamps, checked against the live docs: inputs (up to 10 unique voice
// ids, 2,000 chars total), model_id (default eleven_v3), response carries voice_segments (per input line: which
// voice, its start/end seconds, and which slice of the shared `alignment` it owns) plus that one alignment for
// the whole file.
export async function dialogueWithTimestamps(
  projectId: string,
  { inputs, model }: { inputs: DialogueInput[]; model: string },
) {
  if (FAKE) {
    const joined = inputs.map(i => i.text).join(" ");
    const buffer = silence(joined);
    const totalSecs = buffer.length > 44 ? (buffer.length - 44) / 2 / 8000 : 1;
    const totalChars = inputs.reduce((n, i) => n + i.text.length, 0) || 1;
    let at = 0;
    const lines: DialogueLine[] = inputs.map((inp, i) => {
      const dur = totalSecs * (inp.text.length / totalChars);
      const start = at;
      at = r3(at + dur);
      const words = inp.text.trim().split(/\s+/).filter(Boolean);
      const per = dur / Math.max(1, words.length);
      return {
        dialogueInputIndex: i,
        voiceId: inp.voiceId,
        startTimeSeconds: r3(start),
        endTimeSeconds: at,
        words: words.map((w, j) => ({ text: w, start: r3(j * per), end: r3((j + 1) * per) })),
      };
    });
    return { buffer, mime: "audio/wav", requestId: "mock" as string | null, lines };
  }
  const r = await call(
    "/v1/text-to-dialogue/with-timestamps?output_format=mp3_44100_128",
    { method: "POST", json: { inputs: inputs.map(i => ({ text: i.text, voice_id: i.voiceId })), model_id: model } },
    "dialogue",
    projectId,
  );
  const requestId = r.headers.get("request-id") || null;
  const j = outside(ElevenDialogueTimestamps, await r.json(), "elevenlabs", "the dialogue with timestamps");
  const buffer = Buffer.from(j.audio_base64, "base64");
  assertAudio(buffer, projectId, model, "dialogue", requestId);
  const lines: DialogueLine[] = j.voice_segments.map(seg => {
    const chars = j.alignment.characters.slice(seg.character_start_index, seg.character_end_index);
    const starts = j.alignment.character_start_times_seconds.slice(seg.character_start_index, seg.character_end_index);
    const ends = j.alignment.character_end_times_seconds.slice(seg.character_start_index, seg.character_end_index);
    const words = wordsFromAlignment(chars, starts, ends).map(w => ({
      text: w.text,
      start: r3(w.start - seg.start_time_seconds),
      end: r3(w.end - seg.start_time_seconds),
    }));
    return {
      dialogueInputIndex: seg.dialogue_input_index,
      voiceId: seg.voice_id,
      startTimeSeconds: seg.start_time_seconds,
      endTimeSeconds: seg.end_time_seconds,
      words,
    };
  });
  logCall(projectId, {
    provider: "elevenlabs",
    model,
    purpose: "dialogue",
    input: { voices: inputs.map(i => i.voiceId), chars: inputs.reduce((n, i) => n + i.text.length, 0) },
    status: r.status,
  });
  return { buffer, mime: "audio/mpeg", requestId, lines };
}

// One sound effect from a short description (rebuilt for the sound pass). Returns MP3 bytes.
// https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert — POST /v1/sound-generation,
// duration_seconds 0.5-30 (unset infers length from the text), prompt_influence 0-1 (default 0.3 - the caller
// always sends one explicitly instead: high and literal for an effect, lower for a designed room bed), loop (a
// background bed that repeats smoothly). model_id eleven_text_to_sound_v3 (checked against the live docs:
// a real, current value, not "coming soon" — v2 is the one being retired, by March 1 2027) — the old code path never set
// this at all, so every call before this landed silently on v2.
// Checked for real: unlike text-to-speech, this endpoint's response carries no request-id, history-item-id or
// any other header meant to identify the call (only character-cost is exposed) — genuinely nothing to key on, so
// requestId is always null here, not a guess.
const SOUND_MODEL = "eleven_text_to_sound_v3";
export async function soundEffect(
  projectId: string,
  {
    text,
    durationSeconds,
    promptInfluence,
    loop,
  }: { text: string; durationSeconds?: number; promptInfluence?: number; loop?: boolean },
) {
  // A sentinel for tests, same reasoning as speak()'s "mock-fail" voice: the only way to exercise a failed call here.
  if (FAKE && /\bmock-fail-test\b/.test(text))
    throw new ProviderError("ElevenLabs sent back only 0 bytes for the sound effect — too small to be real audio.", {
      provider: "elevenlabs",
      retryable: true,
    });
  if (FAKE) return { buffer: silence(text), mime: "audio/wav", requestId: null };
  const r = await call(
    "/v1/sound-generation?output_format=mp3_44100_128",
    {
      method: "POST",
      json: {
        text,
        model_id: SOUND_MODEL,
        ...(durationSeconds != null ? { duration_seconds: durationSeconds } : {}),
        ...(promptInfluence != null ? { prompt_influence: promptInfluence } : {}),
        ...(loop != null ? { loop } : {}),
      },
    },
    "sound effect",
    projectId,
  );
  const buffer = Buffer.from(await r.arrayBuffer());
  assertAudio(buffer, projectId, SOUND_MODEL, "sound effect");
  logCall(projectId, {
    provider: "elevenlabs",
    model: SOUND_MODEL,
    purpose: "sound effect",
    input: { chars: text.length, durationSeconds: durationSeconds ?? null, loop: !!loop },
    status: r.status,
  });
  return { buffer, mime: "audio/mpeg", requestId: null };
}

export interface TranscriptWord {
  text: string;
  start: number;
  end: number;
}
// Speech-to-text for captions (feature: auto-generate from the voiceover): word-level timestamps for one audio
// file, real or uploaded. ElevenLabs' Scribe model: https://elevenlabs.io/docs/api-reference/speech-to-text.
// Test mode has no real audio to recognize, so it returns one fake word per second, just for the timing shape -
// the caller (server/services/editor.ts transcribeCaptions) builds the caption item and its words from this either way.
export async function transcribe(
  projectId: string,
  { buffer, mime, durationSeconds = 3 }: { buffer: Buffer; mime: string; durationSeconds?: number },
): Promise<TranscriptWord[]> {
  if (FAKE) {
    const n = Math.max(1, Math.round(durationSeconds));
    return Array.from({ length: n }, (_, i) => ({
      text: `word${i + 1}`,
      start: i,
      end: Math.min(durationSeconds, i + 1),
    }));
  }
  const form = new FormData();
  form.append("model_id", "scribe_v1");
  form.append("file", new Blob([new Uint8Array(buffer)], { type: mime }), `audio${extFor(mime)}`);
  const r = await call("/v1/speech-to-text", { method: "POST", body: form }, "transcribe captions", projectId);
  const j = outside(ElevenTranscript, await r.json(), "elevenlabs", "the transcript");
  logCall(projectId, { provider: "elevenlabs", model: "scribe_v1", purpose: "transcribe captions", status: r.status });
  return j.words
    .filter(w => w.type !== "spacing" && w.text.trim())
    .map(w => ({ text: w.text.trim(), start: w.start, end: w.end }));
}

// Test mode: a second of silence per ~15 characters, so timing still looks right on the timeline.
export function silence(text: string) {
  const secs = Math.max(1, Math.round(text.length / 15)),
    rate = 8000,
    n = secs * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
}
