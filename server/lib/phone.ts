// Phone mode: lets your phone use Darkroom over the same Wi-Fi without opening it to everyone on that network.
// A private key is created once and kept in .phone-key; the link printed in Terminal carries it. Opening the link
// stores a cookie on the phone, so later visits need no key. Requests from this Mac itself are always allowed.
import type { ServerResponse, IncomingMessage } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { PATHS } from "../config.js";

const file = path.join(PATHS.root, ".phone-key");
export function phoneKey() {
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const k = crypto.randomBytes(9).toString("base64url");
  fs.writeFileSync(file, k + "\n", { mode: 0o600 });
  return k;
}

const isLocal = (a?: string) => a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
const cookieOf = (req: IncomingMessage) =>
  Object.fromEntries(
    String(req.headers.cookie || "")
      .split(";")
      .map(c => c.trim().split("="))
      .filter(x => x[0]),
  );

// Returns true when the request may go on; otherwise it has already answered.
export function guard(req: IncomingMessage, res: ServerResponse, url: URL, key: string) {
  if (isLocal(req.socket.remoteAddress)) return true;
  const ok = (a?: string | null) =>
    typeof a === "string" && a.length === key.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(key));
  if (ok(url.searchParams.get("key"))) {
    url.searchParams.delete("key");
    res.writeHead(302, {
      "Set-Cookie": `dk=${key}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict`,
      Location: url.pathname + (url.search || ""),
    });
    res.end();
    return false;
  }
  if (ok(cookieOf(req).dk)) return true;
  res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Darkroom: open the phone link printed in Terminal on your Mac.");
  return false;
}

export function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === "IPv4" && !i.internal)
    .map(i => i.address);
}
