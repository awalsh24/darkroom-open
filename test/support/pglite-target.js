// Starts a fresh in-process Postgres (PGlite) for one test file, so unit tests never leave this machine or touch the
// Neon dev branch. A single shared instance across every file was tried first and reverted: node-postgres always
// talks to Postgres with the extended query protocol's unnamed prepared statement, which is a single slot per real
// backend connection — and PGlite only ever has one real backend behind pglite-socket's multiplexer. Two files'
// queries interleaving outside an explicit transaction corrupt each other's Parse/Bind pairing ("bind message
// supplies N parameters, but prepared statement requires M"), confirmed across unrelated test files once run
// concurrently. One instance per file has no other file's traffic to collide with.
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

// One file's own pool of connections (server/store/db.ts: POOL_MAX, plus one for the call-log queue) can still open
// more than one at once, queued onto PGlite's single real connection by the socket server itself.
const MAX_CONNECTIONS = 10;

export async function startPglite() {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: MAX_CONNECTIONS });
  await server.start();
  const port = server.getServerConn().split(":").pop();
  return {
    url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`,
    // Order matters: call this only after the schema using this database has been dropped (closeDb), or the drop
    // itself would run against an already-closed instance.
    stop: async () => {
      await server.stop();
      await db.close();
    },
  };
}
