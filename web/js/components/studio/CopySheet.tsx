// Copy for Gemini: after Copy prompt, a sheet over the page (never in it, so the page doesn't move) lists what
// goes into Gemini, in order: the prompt (already copied), then each picture to attach, each with its own Copy. A
// browser clipboard holds one picture at a time, so it's copy, paste in Gemini, next. Pictures can also be dragged into
// Gemini, or all saved, numbered in order. Esc, ✕ or a click outside closes it.
import { useEffect, useState } from "react";
import { assetUrl } from "../../store.js";
import { useStore } from "../../react/useFilm.js";
import { copyImage, copyText, toast } from "../../util.js";
import { closeKit, type GeminiKit } from "../frameActions.js";
import { KitSaveAll } from "../KitSaveAll.js";
import type { KitPicture } from "../kitFiles.js";

function CopyBtn({ done, onCopy, what }: { done: boolean; onCopy: () => Promise<boolean>; what: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={`btn sm cs-copy ${done ? "is-done" : ""}`}
      disabled={busy}
      aria-label={done ? `${what} copied. Copy again` : `Copy ${what}`}
      onClick={async () => {
        setBusy(true);
        await onCopy();
        setBusy(false);
      }}
    >
      {done ? "✓ Copied" : "Copy"}
    </button>
  );
}

function Sheet({ kit }: { kit: GeminiKit }) {
  const pics = kit.files.filter((f): f is KitPicture => !!f.file),
    zoomCrop = kit.files.some(f => !f.file),
    // Which rows are on the clipboard now: "prompt" or a picture's place. Only the last copy is, so one at a time.
    [copied, setCopied] = useState<string | null>(kit.copied ? "prompt" : null),
    [done, setDone] = useState<Set<string>>(new Set(kit.copied ? ["prompt"] : []));
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && closeKit();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []);
  const mark = (row: string, ok: boolean, what: string) => {
    if (!ok) {
      toast(`The browser blocked copying ${what}. Drag it into Gemini instead.`, { error: true });
      return false;
    }
    setCopied(row);
    setDone(d => new Set(d).add(row));
    return true;
  };
  return (
    <div className="dr-confirm-scrim" onClick={closeKit}>
      <div className="cs" role="dialog" aria-modal="true" aria-labelledby="cs-title" onClick={e => e.stopPropagation()}>
        <header className="cs-head">
          <h2 id="cs-title">Copy for Gemini</h2>
          <button className="fs-close" onClick={closeKit} aria-label="Close">
            ✕
          </button>
        </header>
        <ol className="cs-list">
          <li className={copied === "prompt" ? "on" : ""}>
            <span className="cs-n">1</span>
            <span className="cs-what">
              <b>Prompt</b>
            </span>
            <CopyBtn
              what="the prompt"
              done={done.has("prompt")}
              onCopy={async () => mark("prompt", await copyText(kit.prompt), "the prompt")}
            />
          </li>
          {pics.map((f, i) => {
            const row = String(i);
            return (
              <li key={f.file} className={copied === row ? "on" : ""}>
                <span className="cs-n">{i + 2}</span>
                <img src={assetUrl(f.file)} alt="" draggable title="Drag into Gemini" />
                <span className="cs-what">{f.label}</span>
                <CopyBtn
                  what={f.label}
                  done={done.has(row)}
                  onCopy={async () => mark(row, await copyImage(assetUrl(f.file)), f.label)}
                />
              </li>
            );
          })}
        </ol>
        <p className="note">
          {pics.length ? "Paste each into Gemini, in this order." : "Nothing to attach: the prompt alone."}
        </p>
        {zoomCrop && <p className="note">The zoom crop is made in Darkroom; use Generate here for zooms.</p>}
        {pics.length > 1 && (
          <footer className="cs-foot">
            <KitSaveAll kitKey={kit.key} pics={pics} />
          </footer>
        )}
      </div>
    </div>
  );
}

// Mounted once in the Studio; shows whenever a Copy prompt has filled state.geminiKit.
export function CopySheet() {
  const kit = useStore().geminiKit as GeminiKit | null;
  // A new copy starts fresh: what was ticked for the last item doesn't carry over.
  return kit ? <Sheet key={`${kit.key}:${kit.prompt}`} kit={kit} /> : null;
}
