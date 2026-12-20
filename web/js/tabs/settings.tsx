// Settings: what's connected, where things live, and how to change it. Keys are read from .env and
// never shown here; this page only says whether each one is set.
import type { ReactNode } from "react";
import { copyText, toast } from "../util.js";
import { state } from "../store.js";
import { BUILD } from "../api.js";
import { useStore } from "../react/useFilm.js";
import { AccountList, Setup } from "../steps/post/Accounts.js";

export function open() {
  state.accounts = null;
}

function Service({ name, ok, what, fix }: { name: string; ok?: boolean; what: string; fix: ReactNode }) {
  return (
    <tr>
      <td>
        <b>{name}</b>
        <br />
        <span className="note">{what}</span>
      </td>
      <td>
        <span className={`chip ${ok ? "ok" : "bad"}`}>{ok ? "✓ Set up" : "Not set up"}</span>
      </td>
      <td className="note">{ok ? "" : fix}</td>
    </tr>
  );
}

async function copyPath(path: string) {
  toast((await copyText(path)) ? "Path copied." : "Couldn't copy; select it instead.");
}

function Folder({ name, path, what }: { name: string; path?: string; what: string }) {
  if (!path) return null;
  return (
    <div className="folder-row">
      <div>
        <b>{name}</b>
        <br />
        <span className="note">{what}</span>
        <br />
        <code>{path}</code>
      </div>
      <button className="btn sm ghost" onClick={() => copyPath(path)}>
        Copy path
      </button>
    </div>
  );
}

export function Page() {
  const h = useStore().health || {},
    f = h.folders || {},
    ps = h.postingSetup || {};
  return (
    <>
      <div className="head">
        <div>
          <h1>Settings</h1>
          <p>
            Keys live in the <code>.env</code> file in the Darkroom folder. Change it, then restart the server (Ctrl+C,
            then <code>npm start</code>).
          </p>
        </div>
      </div>
      <section className="panel pad stack">
        <h3>Services</h3>
        <div className="tablewrap">
          <table className="set-table">
            <tbody>
              <Service
                name="Gemini"
                ok={h.gemini}
                what="images, character sheet descriptions, captions"
                fix={
                  <>
                    Add <code>GEMINI_API_KEY</code> to .env.
                  </>
                }
              />
              <Service
                name="fal"
                ok={h.fal}
                what="video clips"
                fix={
                  <>
                    Add <code>FAL_KEY</code> to .env.
                  </>
                }
              />
              {h.publishing && (
                <>
                  <Service
                    name="Buffer"
                    ok={ps.buffer}
                    what="posting to TikTok, Instagram and YouTube, and post stats"
                    fix={
                      <>
                        Add <code>BUFFER_API_KEY</code> to .env (publish.buffer.com/settings/api).
                      </>
                    }
                  />
                  <Service
                    name="Cloudinary"
                    ok={ps.hosting}
                    what="holds the video while it posts"
                    fix={
                      ps.hostingInvalid ? (
                        <>
                          <code>CLOUDINARY_URL</code> isn't in the form cloudinary://key:secret@cloud.
                        </>
                      ) : (
                        <>
                          Add <code>CLOUDINARY_URL</code> to .env (the Root key's API environment variable).
                        </>
                      )
                    }
                  />
                </>
              )}
              <Service
                name="ffmpeg"
                ok={h.ffmpeg}
                what="Still shots, the animatic file, video lengths"
                fix={
                  <>
                    Install it: <code>brew install ffmpeg</code>.
                  </>
                }
              />
            </tbody>
          </table>
        </div>
        {h.mock && <p className="note">Test mode is on: nothing is sent to the services and nothing is spent.</p>}
      </section>
      {h.publishing && (ps.buffer ? <AccountList /> : <Setup />)}
      <section className="panel pad stack">
        <h3>Folders</h3>
        {h.publishing && (
          <Folder
            name="Ready to post"
            path={f.readyToPost}
            what="Set CapCut's export location here; the Post step picks new exports up from it."
          />
        )}
        <Folder name="Projects" path={f.projects} what="Every film: its frames, clips, exports and history." />
        <Folder name="Darkroom" path={f.root} what="The app itself, with the .env file." />
      </section>
      <p className="note">
        Darkroom {BUILD}
        {h.models ? ` · images ${h.models.image} · text ${h.models.text}` : ""}
      </p>
    </>
  );
}
