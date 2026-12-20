// Can what a model made train a model? The answer lives with the model (server/config.ts), never in the engine.
import { FAL, OUTPUT_TERMS, type TrainFlag } from "../config.js";

export interface Trainability {
  trainable: TrainFlag;
  note: string;
}

export function trainability(provider: string, model: string): Trainability {
  const video = Object.values(FAL.models).find(m => m.id === model);
  if (video) return { trainable: video.trainOnOutputs, note: video.trainNote };
  const p = OUTPUT_TERMS[provider];
  if (p) return { trainable: p.trainOnOutputs, note: p.note };
  return { trainable: "check", note: `No terms recorded for ${provider}; read them before training.` };
}
