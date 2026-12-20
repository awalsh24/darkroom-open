// Getting Posting set up, and which accounts Buffer can post to. The Settings tab shows the same two panels.
import { useEffect } from "react";
import { state, render } from "../../store.js";
import { get } from "../../api.js";
import { useStore } from "../../react/useFilm.js";
import { NAMES, PLATFORMS } from "./shared.js";

interface Accounts {
  error?: string;
  platforms: Record<string, { connected?: boolean; reauth?: boolean; handle?: string }>;
}

const Link = ({ to, children }: { to: string; children: string }) => (
  <a href={to} target="_blank" rel="noopener">
    {children}
  </a>
);
const Done = ({ ok }: { ok?: boolean }) => (ok ? <span className="chip ok">done</span> : null);

// One-time setup: Buffer posts (free: 3 channels, 10 queued posts each), Cloudinary holds the video while it posts.
export function Setup() {
  const st = useStore().health?.postingSetup || {};
  return (
    <section className="panel pad stack setup">
      <b>One-time setup (about 15 minutes, free)</b>
      <p className="note">
        TikTok and YouTube don't approve posting tools built for one person, so Darkroom posts through Buffer's API (its
        apps are approved). Buffer only takes a video by public link, so Darkroom puts the file on Cloudinary while it
        posts and deletes it there once every platform has it. Both free plans cover posting every day.
      </p>
      <ol className="steps-txt">
        <li>
          <b>Buffer</b> <Done ok={st.buffer} />: sign up at <Link to="https://buffer.com">buffer.com</Link> (Free plan)
          and connect your TikTok, Instagram and YouTube channels. Then open{" "}
          <Link to="https://publish.buffer.com/settings/api">publish.buffer.com/settings/api</Link> and create an API
          key.
        </li>
        <li>
          <b>Cloudinary</b> <Done ok={st.hosting} />: sign up at{" "}
          <Link to="https://cloudinary.com/users/register_free">cloudinary.com</Link> (Free plan). On the dashboard,
          copy the <b>API environment variable</b>; it starts with <code>cloudinary://</code>.{" "}
          {st.hostingInvalid && (
            <>
              <br />
              <span className="note bad">
                CLOUDINARY_URL is in .env but isn't in the form <code>cloudinary://key:secret@cloud-name</code>. The
                dashboard copies it with <code>CLOUDINARY_URL=</code> in front; the line in .env should have that only
                once.
              </span>
            </>
          )}
        </li>
        <li>
          Add both to the <code>.env</code> file, then restart the server (Ctrl+C, then <code>npm start</code>):
          <br />
          <code>BUFFER_API_KEY=your-buffer-key</code>
          <br />
          <code>CLOUDINARY_URL=cloudinary://…</code>
        </li>
      </ol>
    </section>
  );
}

async function loadAccounts() {
  state.accountsLoading = true;
  try {
    state.accounts = await get("/api/posting/accounts");
  } catch (e) {
    state.accounts = { error: e instanceof Error ? e.message : String(e), platforms: {} };
  }
  state.accountsLoading = false;
  render();
}

function Channels({ accounts: a }: { accounts: Accounts }) {
  return (
    <>
      <ul className="plist">
        {Object.entries(NAMES).map(([k, n]) => {
          const x = a.platforms[k] || {};
          return (
            <li key={k}>
              <span className={`chip ${x.connected ? "ok" : "bad"}`}>
                {n}: {x.connected ? "connected" : x.reauth ? "reconnect in Buffer" : "not connected"}
              </span>
              {x.handle && (
                <>
                  {" "}
                  <span className="note">{x.handle}</span>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {PLATFORMS.some(k => !a.platforms[k]?.connected) && (
        <p className="note">
          Connect the missing ones at <Link to="https://publish.buffer.com">publish.buffer.com</Link> (Channels →
          Connect), then check again.
        </p>
      )}
    </>
  );
}

// Which accounts Buffer can post to, checked once per visit (and on demand).
export function AccountList() {
  const s = useStore(),
    a = s.accounts as Accounts | null | undefined;
  useEffect(() => {
    if (!state.accounts && !state.accountsLoading) loadAccounts();
  }, [a]);
  return (
    <section className="panel pad stack accounts">
      <div className="row-between">
        <h3>Accounts</h3>
        <button
          className="btn sm ghost"
          disabled={!!s.accountsLoading}
          onClick={() => {
            state.accounts = null;
            render();
          }}
        >
          Check again
        </button>
      </div>
      {!a ? (
        <span className="note">
          <span className="spin"></span> Checking your Buffer channels…
        </span>
      ) : a.error ? (
        <span className="note bad">{a.error}</span>
      ) : (
        <Channels accounts={a} />
      )}
    </section>
  );
}
