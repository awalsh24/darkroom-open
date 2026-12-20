// Run with: npm test
// The Gemini kit's "Save all, in order": saved names sort in the order the pictures go into Gemini.
import test from "node:test";
import assert from "node:assert/strict";
import { kitFileName, kitPrefix } from "../web/js/components/kitFiles.ts";

test("each kind of card names its files after the item", () => {
  assert.equal(kitPrefix("kf:3"), "shot-3");
  assert.equal(kitPrefix("end:3"), "shot-3-end");
  assert.equal(kitPrefix("fix:kf:3"), "shot-3-fix");
  assert.equal(kitPrefix("loc:room"), "room");
  assert.equal(kitPrefix("fix:loc:Old Room"), "old-room-fix");
  assert.equal(kitPrefix("sheet:main"), "sheet-main");
  assert.equal(kitPrefix("prop:toy"), "prop-toy");
});

test("names are numbered from 01 with the label and the picture's own extension", () => {
  assert.equal(
    kitFileName("kf:3", 0, 3, { label: "Room (the setting)", file: "settings/room.png" }),
    "shot-3-gemini-01-room-the-setting.png",
  );
  assert.equal(
    kitFileName("kf:3", 1, 3, { label: "Ren's sheet", file: "refs/ren.JPG" }),
    "shot-3-gemini-02-ren-s-sheet.jpg",
  );
  assert.equal(kitFileName("kf:3", 2, 3, { label: "", file: "refs/x" }), "shot-3-gemini-03-picture.png");
});

test("names sort in the kit's order, past nine pictures too", () => {
  const pics = Array.from({ length: 12 }, (_, i) => ({ label: `Z picture ${12 - i}`, file: `refs/${i}.png` }));
  const names = pics.map((p, i) => kitFileName("kf:1", i, pics.length, p));
  assert.deepEqual([...names].sort(), names);
  assert.equal(new Set(names).size, names.length);
});

test("long labels are cut short and never end in a dash", () => {
  const n = kitFileName("kf:1", 0, 1, { label: "a ".repeat(60), file: "x.png" });
  assert.ok(n.length < 70, n);
  assert.match(n, /[a-z0-9]\.png$/);
});

test("accented labels keep their letters", () => {
  assert.equal(kitFileName("kf:1", 0, 2, { label: "Résumé café", file: "x.png" }), "shot-1-gemini-01-resume-cafe.png");
});
