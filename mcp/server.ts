// Darkroom's MCP over stdio, for a client that starts it as a command from a folder it may read (Claude Code, tests).
// Claude Desktop can't read Downloads, so it reaches the same tools through the running Darkroom (mcp/bridge.mjs).
// Run: node --import tsx mcp/server.ts
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PATHS, MOCK, REAL_PROVIDER_VERIFY } from "../server/config.js";
import { createMcpServer } from "./tools.js";

// stdout is the protocol: anything Darkroom logs goes to stderr instead.
console.log = (...a: unknown[]) => console.error(...a);

console.error(`Darkroom MCP: films in ${PATHS.projects}`);
if (MOCK && REAL_PROVIDER_VERIFY)
  console.error("DARKROOM_REAL_PROVIDER_VERIFY=1: ElevenLabs calls are real and spend money, even in test mode.");
await createMcpServer().connect(new StdioServerTransport());
