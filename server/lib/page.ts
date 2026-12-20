// The page itself. While working on Darkroom, Vite serves it live; DARKROOM_BUILT=1 serves the built copy in web/dist,
// which phone mode uses because that build has no development tools open to the network.
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import path from "node:path";
import { PATHS } from "../config.js";
import { sendFile, HttpError } from "./http.js";

function builtPage() {
  const dist = path.join(PATHS.web, "dist");
  return (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    const file = path.resolve(dist, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!file.startsWith(dist)) throw new HttpError(400, "Bad path.");
    return sendFile(res, file, req);
  };
}

async function livePage(server: Server) {
  const { createServer } = await import("vite");
  const vite = await createServer({ server: { middlewareMode: true, hmr: { server } }, appType: "spa" });
  return (req: IncomingMessage, res: ServerResponse) => vite.middlewares(req, res);
}

export const createPage = (server: Server) => (process.env.DARKROOM_BUILT === "1" ? builtPage() : livePage(server));
