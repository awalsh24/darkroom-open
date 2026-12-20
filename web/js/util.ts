// Small helpers used everywhere in the page.
import { track } from "./events.js";
export const $ = (s: string) => document.querySelector(s) as HTMLElement;
export const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );
export const money = (n: unknown) => "$" + (Number(n) || 0).toFixed(2);
export const pad = (n: number) => String(n).padStart(2, "0");
export const fmtT = (s: number) => Math.floor(s / 60) + ":" + pad(Math.round(s % 60));
export const time = (t?: string | number | null) =>
  t ? new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";

// Toasts confirm actions. Errors stay until dismissed, so a failure is never missed.
// A toast can carry an Undo button: the last undoable change can be taken back for a few seconds.
let timer: ReturnType<typeof setTimeout>,
  undoFn: (() => unknown) | null = null;
export function toast(
  msg: string,
  { error = false, undo = null }: { error?: boolean; undo?: (() => unknown) | null } = {},
) {
  const t = $("#toast");
  track("toast_shown", { label: msg, data: { error } });
  undoFn = undo;
  const text = document.createElement("span");
  text.textContent = msg;
  t.replaceChildren(text);
  if (undo) {
    const b = document.createElement("button");
    b.className = "toast-undo";
    b.textContent = "Undo";
    b.onclick = () => runUndo();
    t.append(b);
  }
  const x = document.createElement("button");
  x.className = "toast-x";
  x.setAttribute("aria-label", "Close");
  x.textContent = "✕";
  x.onclick = () => hideToast();
  t.append(x);
  t.classList.toggle("error", error);
  t.hidden = false;
  clearTimeout(timer);
  if (!error) timer = setTimeout(hideToast, undo ? 7000 : 2600);
}
export function hideToast() {
  $("#toast").hidden = true;
  undoFn = null;
}
export function runUndo() {
  const f = undoFn;
  hideToast();
  if (f) return f();
}

export const readFile = (file: File, as = "dataURL") =>
  new Promise<string>((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result as string);
    r.onerror = () => rej(new Error("Could not read that file."));
    as === "dataURL" ? r.readAsDataURL(file) : r.readAsText(file);
  });

// Puts one picture on the clipboard, as PNG (the one picture type browsers write). A browser clipboard holds one
// picture at a time, and Gemini takes a pasted picture as an attachment (testing showed a paste holding text and a
// picture, or HTML with several pictures, keeps only one of them), so pictures are copied one by one.
async function pngOf(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const blob = await res.blob();
  if (blob.type === "image/png") return blob;
  const bmp = await createImageBitmap(blob),
    c = Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height });
  c.getContext("2d")?.drawImage(bmp, 0, 0);
  return new Promise((res2, rej) => c.toBlob(b => (b ? res2(b) : rej(new Error("couldn't make a PNG"))), "image/png"));
}
export async function copyImage(url: string): Promise<boolean> {
  try {
    // The picture is handed over as a promise, so the click still counts while it loads.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngOf(url) })]);
    return true;
  } catch {
    return false;
  }
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// Copy text that is still being fetched. Call it inside the click, before any await: browsers only allow a clipboard
// write during the click, so writeText after a save and a fetch gets blocked. A ClipboardItem holding a promise claims
// the clipboard now and fills it when the text arrives. Resolves false if the copy was blocked or the text failed.
export async function copyWhenReady(text: Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return await copyText(await text);
    const blob = text.then(t => new Blob([t], { type: "text/plain" }));
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return true;
  } catch {
    return false;
  }
}
