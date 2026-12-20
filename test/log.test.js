// Run with: npm test
// A call's log keeps every picture, once: whichever way the part spells it (requests inline_data, Gemini's replies
// inlineData), the picture goes to R2 under its hash and the log keeps a reference with its type and size.
import { root } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import * as r2 from "../server/providers/r2.js";
import { extractMedia } from "../server/store/calls.js";

const bytes = Buffer.alloc(3000, 7);
const data = bytes.toString("base64");
const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");

test("a picture is logged as a reference to its bytes, whichever way the part spells it", async () => {
  assert.deepEqual(
    await extractMedia([
      { text: "Draw the room." },
      { inline_data: { mime_type: "image/png", data } },
      { inlineData: { mimeType: "image/jpeg", data } },
    ]),
    [
      { text: "Draw the room." },
      { media: "image/png", sha256, bytes: 3000 },
      { media: "image/jpeg", sha256, bytes: 3000 },
    ],
  );
  assert.deepEqual(await r2.get(r2.blobKey(sha256)), bytes);
  assert.ok(root);
});

test("anything else in a part is kept exactly", async () => {
  assert.deepEqual(await extractMedia([{ thought: true, text: "hm" }, { functionCall: { name: "x" } }]), [
    { thought: true, text: "hm" },
    { functionCall: { name: "x" } },
  ]);
});
