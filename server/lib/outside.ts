// What the paid services send back, checked where it arrives. A reply missing what a job depends on stops with a plain
// message here, instead of surfacing later as a broken clip that was already paid for.
import { z } from "zod";
import { ProviderError } from "./retry.js";

export function outside<S extends z.ZodType>(schema: S, data: unknown, provider: string, what: string): z.infer<S> {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  throw new ProviderError(`${provider} sent back ${what} Darkroom can't read.`, { provider: provider.toLowerCase() });
}

export const FalSubmission = z.looseObject({
  request_id: z.string().min(1),
  status_url: z.string().optional(),
  response_url: z.string().optional(),
});
// fal's status reply. "error" is only there when something went wrong: required, it made every real reply unreadable
// once, so every clip was dropped while fal went on to finish and bill it.
export const FalStatus = z.looseObject({
  status: z.string(),
  queue_position: z.number().nullish(),
  error: z.unknown().optional(),
});
export const FalResult = z.looseObject({ video: z.looseObject({ url: z.string().min(1) }) });
export const FalUpload = z.looseObject({ upload_url: z.string().min(1), file_url: z.string().min(1) });

// The image-editing jobs for moving things inside a picture send through the same queue: segment (SAM 3), erase (Bria) and fill
// (FLUX Fill), each reading fal's own pages.
export const FalImage = z.looseObject({ url: z.string().min(1) });
export const FalSegmentResult = z.looseObject({ masks: z.array(FalImage).min(1) });
export const FalEraseResult = z.looseObject({ image: FalImage });
export const FalFillResult = z.looseObject({ images: z.array(FalImage).min(1) });

// Mirelo SFX 2.0 (video-conditioned foley): one or more samples per call, each a plain {url} file -
// read against the model's own live page Dec 2026 (mirelo-ai/sfx2.0/video-to-audio/llms.txt). MMAudio v2 reuses
// FalResult above unchanged: it mixes its generated sound back into a video container, `{ video: { url } }`.
export const FalFoleyResult = z.looseObject({ audio: z.array(FalImage).min(1) });

const GeminiPart = z.looseObject({
  text: z.string().optional(),
  inlineData: z.looseObject({ data: z.string(), mimeType: z.string().optional() }).optional(),
  inline_data: z.looseObject({ data: z.string(), mime_type: z.string().optional() }).optional(),
});
export const GeminiReply = z.looseObject({
  candidates: z
    .array(z.looseObject({ content: z.looseObject({ parts: z.array(GeminiPart).optional() }).optional() }))
    .optional(),
  promptFeedback: z.looseObject({ blockReason: z.string().optional() }).optional(),
  // Checked for real against the live API (body and headers both): every successful reply carries this,
  // including a blocked one with no image and no error. An HTTP-level error body never has it.
  responseId: z.string().optional(),
});

export const CloudinaryUpload = z.looseObject({
  secure_url: z.string().min(1),
  public_id: z.string().optional(),
  bytes: z.number().optional(),
});

// ElevenLabs (voiceover): the voices list, the shared voice library, and the month's character count.
export const ElevenVoices = z.looseObject({
  voices: z.array(z.looseObject({ voice_id: z.string().min(1), name: z.string() })),
});
export const ElevenShared = z.looseObject({
  voices: z.array(z.looseObject({ voice_id: z.string().min(1), name: z.string(), public_owner_id: z.string() })),
});
export const ElevenSubscription = z.looseObject({
  character_count: z.number(),
  character_limit: z.number(),
});
// Speech-to-text (captions, feature: auto-transcribe from the voiceover track): word-level timestamps, seconds
// from the start of the audio sent. "spacing" entries (gaps/punctuation some models return) are filtered by type.
export const ElevenTranscript = z.looseObject({
  words: z.array(z.looseObject({ text: z.string(), start: z.number(), end: z.number(), type: z.string().optional() })),
});
// Text-to-speech with-timestamps (Claude's voiceover drafts keep word timing): character-level
// alignment, grouped into words by server/providers/elevenlabs.ts.
export const ElevenSpeakTimestamps = z.looseObject({
  audio_base64: z.string().min(1),
  alignment: z.looseObject({
    characters: z.array(z.string()),
    character_start_times_seconds: z.array(z.number()),
    character_end_times_seconds: z.array(z.number()),
  }),
});
// Text-to-dialogue with-timestamps: one audio file for a whole scene's exchange, cut back
// into one item per line using each segment's own character range and timing - checked against the live API
// reference (elevenlabs.io/docs/api-reference/text-to-dialogue/convert-with-timestamps).
export const ElevenDialogueTimestamps = z.looseObject({
  audio_base64: z.string().min(1),
  voice_segments: z.array(
    z.looseObject({
      voice_id: z.string(),
      start_time_seconds: z.number(),
      end_time_seconds: z.number(),
      character_start_index: z.number(),
      character_end_index: z.number(),
      dialogue_input_index: z.number(),
    }),
  ),
  alignment: z.looseObject({
    characters: z.array(z.string()),
    character_start_times_seconds: z.array(z.number()),
    character_end_times_seconds: z.array(z.number()),
  }),
});
