// Google Gemini: text, JSON, image generation and video understanding through one call shape.
import { GEMINI, MOCK } from "../config.js";
import { ProviderError, isRetryableStatus, withRetry } from "../lib/retry.js";
import { logCall } from "../lib/log.js";
import { mockImage } from "./mock.js";
import { errorText } from "../lib/errors.js";
import { GeminiReply, outside } from "../lib/outside.js";
import type { Media, ProviderJson } from "../lib/types.js";

const URL = (model: string) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

interface CallOptions {
  model: string;
  parts: ProviderJson[];
  system?: string;
  config?: ProviderJson;
  projectId?: string | null;
  purpose?: string;
}
interface TextRequest {
  prompt: string;
  parts?: ProviderJson[];
  system?: string;
  projectId?: string | null;
  purpose?: string;
}

async function call({ model, parts, system, config, projectId, purpose }: CallOptions): Promise<ProviderJson> {
  if (!GEMINI.key && !MOCK)
    throw new ProviderError("No Gemini key. Add GEMINI_API_KEY to the .env file, then restart the server.", {
      provider: "gemini",
    });
  const body: ProviderJson = { contents: [{ role: "user", parts }] };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (config) body.generationConfig = config;
  let attempts = 0;
  try {
    const json = await withRetry(async () => {
      attempts++;
      if (MOCK) return mockResponse(config, purpose);
      const r = await fetch(URL(model), {
        signal: AbortSignal.timeout(180000),
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": GEMINI.key },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg = (j.error && j.error.message) || r.statusText;
        throw new ProviderError(`Gemini ${r.status}: ${msg}`, {
          status: r.status,
          retryable: isRetryableStatus(r.status),
          provider: "gemini",
        });
      }
      return outside(GeminiReply, j, "Gemini", "a reply");
    });
    logCall(projectId, {
      provider: "gemini",
      model,
      purpose,
      attempts,
      system,
      sent: parts,
      received: partsOf(json),
    });
    return json;
  } catch (e) {
    logCall(projectId, {
      provider: "gemini",
      model,
      purpose,
      attempts,
      system,
      sent: parts,
      error: errorText(e),
    });
    throw e;
  }
}

const partsOf = (j: ProviderJson): ProviderJson[] => (((j || {}).candidates || [])[0] || {}).content?.parts || [];
const textOf = (j: ProviderJson): string =>
  partsOf(j)
    .map(p => p.text || "")
    .join("")
    .trim();

export async function text({ prompt, parts = [], system, projectId, purpose }: TextRequest) {
  const j = await call({ model: GEMINI.textModel, parts: [{ text: prompt }, ...parts], system, projectId, purpose });
  return textOf(j);
}

export async function json({
  prompt,
  parts = [],
  system,
  projectId,
  purpose,
  model = GEMINI.textModel,
}: TextRequest & { model?: string }): Promise<ProviderJson> {
  const j = await call({
    model,
    parts: [{ text: prompt }, ...parts],
    system,
    config: { responseMimeType: "application/json" },
    projectId,
    purpose,
  });
  const raw = textOf(j).replace(/^```(?:json)?\s*|\s*```$/g, "");
  try {
    return JSON.parse(raw);
  } catch {
    throw new ProviderError("The model returned malformed JSON. Try again.", { provider: "gemini" });
  }
}

// refs: [{ mime, buffer }] in the order the prompt names them.
interface ImageRequest {
  prompt: string;
  refs?: Media[];
  projectId?: string | null;
  purpose?: string;
  aspect?: string;
}

// Darkroom's own id for this call: checked for real against the live API, body and response
// headers both (no header carries one; the body's top-level responseId does, on every successful reply, even one
// with no image). A reply that never came back as JSON (an HTTP error status) has no id to give.
export interface GeneratedImage extends Media {
  requestId: string | null;
}

export async function image({
  prompt,
  refs = [],
  projectId,
  purpose,
  aspect = "16:9",
}: ImageRequest): Promise<GeneratedImage> {
  const parts = [
    { text: prompt },
    ...refs.map(r => ({ inline_data: { mime_type: r.mime, data: r.buffer.toString("base64") } })),
  ];
  let j;
  try {
    j = await call({
      model: GEMINI.imageModel,
      parts,
      config: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: aspect } },
      projectId,
      purpose,
    });
  } catch (e) {
    if (!/imageConfig|aspect|Unknown name|Invalid JSON payload/i.test(errorText(e))) throw e;
    j = await call({
      model: GEMINI.imageModel,
      parts: [{ text: `${prompt}\nAspect ratio: ${aspect}.` }, ...parts.slice(1)],
      config: { responseModalities: ["IMAGE"] },
      projectId,
      purpose,
    });
  }
  const requestId = (j as { responseId?: string }).responseId ?? null;
  const img = partsOf(j).find(p => p.inlineData || p.inline_data);
  if (!img) {
    const why = textOf(j) || (j.promptFeedback && j.promptFeedback.blockReason) || "no image in the response";
    throw new ProviderError(`Gemini returned no image: ${why}`, { provider: "gemini", requestId });
  }
  const d = img.inlineData || img.inline_data;
  return { mime: d.mimeType || d.mime_type || "image/png", buffer: Buffer.from(d.data, "base64"), requestId };
}

export const ready = () => MOCK || !!GEMINI.key;

// Test mode: answers shaped like the real thing for each kind of request.
function mockResponse(config: ProviderJson, purpose = ""): ProviderJson {
  const text = (t: unknown) => ({
    candidates: [{ content: { parts: [{ text: typeof t === "string" ? t : JSON.stringify(t) }] } }],
  });
  if (config && config.responseModalities) {
    // A real content-blocked reply has no image but still has a responseId (checked for real): test mode
    // stands in for that case too when a test's own purpose string asks for it, so the "no image in the response"
    // failure can be checked to carry the id it really would, not null.
    if (/\bno-image-test\b/.test(purpose))
      return { promptFeedback: { blockReason: "SAFETY" }, responseId: "mock-blocked-response-id" };
    return {
      candidates: [
        {
          content: {
            parts: [
              {
                inlineData: {
                  mimeType: "image/png",
                  data: (config.imageConfig && config.imageConfig.aspectRatio === "9:16"
                    ? mockImage(360, 640)
                    : mockImage()
                  ).toString("base64"),
                },
              },
            ],
          },
        },
      ],
      // The real API always hands one back; test mode stands in with a fixed id, so a test can check it's carried
      // through to the generation row like fal's "mock" request id.
      responseId: "mock-gemini-response-id",
    };
  }
  if (config && config.responseMimeType === "application/json") {
    if (/captions/.test(purpose))
      return text({
        tiktok: "He didn't want success. #animation #shortfilm #greatness",
        instagram: "What you really want.\n\n#animation #shortfilm",
        youtube_title: "Greatness Comes From Within",
        youtube_description: "An original animated short. #animation #shortfilm #greatness",
        tags: ["animation", "short film"],
      });
    return text({});
  }
  return text("Mock description written in test mode.");
}
