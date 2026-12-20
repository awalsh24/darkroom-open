// Prompt templates live in /prompts as plain text so they can be tuned without touching code.
// Syntax: {{name}} inserts a value; {{#name}}...{{/name}} keeps the block only when name is set.
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../config.js";

export function template(name: string, vars: Record<string, unknown> = {}) {
  const file = path.join(PATHS.prompts, name);
  let t = fs.readFileSync(file, "utf8"); // read every time: edits apply without a restart
  t = t.replace(/\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, k: string, body: string) => (vars[k] ? body : ""));
  t = t.replace(/\{\{(\w+)\}\}/g, (_, k: string) => (vars[k] == null ? "" : String(vars[k])));
  return t.replace(/\n{3,}/g, "\n\n").trim();
}
