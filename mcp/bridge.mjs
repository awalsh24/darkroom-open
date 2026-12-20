// Claude Desktop's way into the Darkroom tools. macOS keeps Desktop out of the Downloads folder Darkroom lives in, so
// `npm run mcp:install` copies this file outside it and points Desktop at the copy. It passes each MCP message from
// Desktop (stdin, one JSON message per line) to the running Darkroom (POST /mcp) and writes the answer to stdout.
// No dependencies, and it reads no files: everything goes through Darkroom. Darkroom must be running (npm start).
import readline from "node:readline";

const URL_ = `http://127.0.0.1:${process.env.DARKROOM_PORT || 4747}/mcp`;
const NOT_RUNNING = "Darkroom isn't running. Start it (npm start in the darkroom folder), then ask again.";
const out = msg => process.stdout.write(`${JSON.stringify(msg)}\n`);
const fail = (id, message) => id != null && out({ jsonrpc: "2.0", id, error: { code: -32000, message } });

async function pass(msg) {
  let r;
  try {
    r = await fetch(URL_, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify(msg),
    });
  } catch {
    // Darkroom is off. Still say hello, so Desktop keeps the connection and the tools work once Darkroom is started.
    if (msg.method === "initialize")
      return out({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion || "2025-06-18",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "darkroom", version: "1.0.0" },
          instructions: NOT_RUNNING,
        },
      });
    return fail(msg.id, NOT_RUNNING);
  }
  const body = await r.text();
  if (!body.trim()) return; // a notification: nothing to answer
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return fail(msg.id, `Darkroom answered something unexpected (${r.status}).`);
  }
  if (!r.ok && !data.jsonrpc) return fail(msg.id, data.error || `Darkroom answered ${r.status}.`);
  for (const m of Array.isArray(data) ? data : [data]) out(m);
}

readline.createInterface({ input: process.stdin }).on("line", line => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return console.error("darkroom bridge: not JSON:", line.slice(0, 200));
  }
  pass(msg).catch(e => {
    console.error("darkroom bridge:", e);
    fail(msg.id, String(e?.message || e));
  });
});
console.error(`darkroom bridge: passing messages to ${URL_}`);
