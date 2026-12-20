// npm run mcp:install: sets Claude Desktop up to use the Darkroom tools. Copies mcp/bridge.mjs to
// ~/Library/Application Support/Darkroom (outside Downloads, which macOS keeps Desktop out of) and adds "darkroom" to
// Desktop's config, keeping everything else in it. The old config is saved beside it first. Quit and reopen Desktop after.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir(),
  dir = path.join(HOME, "Library", "Application Support", "Darkroom"),
  bridge = path.join(dir, "mcp-bridge.mjs"),
  config = path.join(HOME, "Library", "Application Support", "Claude", "claude_desktop_config.json");

fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(new URL("./bridge.mjs", import.meta.url), bridge);
const cur = fs.existsSync(config) ? JSON.parse(fs.readFileSync(config, "utf8")) : {};
if (fs.existsSync(config)) fs.copyFileSync(config, `${config}.before-darkroom`);
const next = {
  ...cur,
  mcpServers: { ...(cur.mcpServers || {}), darkroom: { command: process.execPath, args: [bridge] } },
};
fs.mkdirSync(path.dirname(config), { recursive: true });
fs.writeFileSync(config, JSON.stringify(next, null, 2));
console.log(`Claude Desktop will start ${process.execPath} ${bridge}`);
console.log(
  "Now quit Claude Desktop (⌘Q) and open it again. Darkroom must be running (npm start) for the tools to work.",
);
