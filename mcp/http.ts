// The MCP tools served by the running Darkroom at /mcp. Claude Desktop can't read the Downloads folder Darkroom lives
// in (macOS blocks it), but Darkroom itself can, so Desktop starts mcp/bridge.mjs from outside Downloads and the bridge
// passes each message here. Only this Mac may call it, and never a web page: a request with an Origin header is
// refused, so a site open in the browser can't reach the tools.
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { HttpError, readJson } from "../server/lib/http.js";
import { createMcpServer } from "./tools.js";

const LOCAL = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export async function serveMcp(req: IncomingMessage, res: ServerResponse) {
  if (!LOCAL.has(req.socket.remoteAddress || "")) throw new HttpError(403, "The Darkroom tools only answer this Mac.");
  if (req.headers.origin) throw new HttpError(403, "The Darkroom tools don't answer web pages.");
  if (req.method !== "POST") throw new HttpError(405, "Send MCP messages with POST.");
  const body = await readJson(req);
  // Stateless: a fresh server and transport per message, answered as plain JSON.
  const server = createMcpServer(),
    transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
