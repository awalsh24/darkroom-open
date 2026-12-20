// Run with: npm test
// A sheet's style from its prompt box: the film's style bible, a named style, its own text, or none at all.
process.env.DARKROOM_MOCK = "1";
import test from "node:test";
import assert from "node:assert/strict";
import { composeImage } from "../server/prompts/compose.js";
import { normalize, mergeFromPage } from "../server/services/projects.js";
import { pictureStyle } from "../shared/frames.js";

const BIBLE = "The main film bible.",
  DREAM = "A dream style text.";
const film = (char = {}, over = {}) =>
  normalize({
    id: "t",
    title: "T",
    format: "9:16",
    style: BIBLE,
    styles: { dream: { image: DREAM, motion: "" } },
    character: { name: "Ana", sheetPrompt: "Ana, tall.", ...char },
    props: [{ id: "cup", name: "Cup", sheetPrompt: "A cup." }],
    ...over,
  });
const sheet = p => composeImage(p, "sheet", p.character).prompt;

test("a sheet with no style of its own follows the style bible", () => {
  assert.match(sheet(film()), /Style bible, follow exactly: The main film bible\./);
  assert.equal(pictureStyle(film(), film().character), null);
});

test("a sheet's own text replaces the style bible", () => {
  const prompt = sheet(film({ ownStyle: "  Grainy 16mm.  " }));
  assert.match(prompt, /Style for this sheet, follow exactly: Grainy 16mm\./);
  assert.doesNotMatch(prompt, /The main film bible|Style bible/);
});

test("empty own text sends no style at all", () => {
  assert.doesNotMatch(sheet(film({ ownStyle: "" })), /Style bible|Style for this sheet|main film bible/);
});

test("a named style replaces the style bible, and own text wins over it", () => {
  assert.match(sheet(film({ style: "dream" })), /Style for this sheet, follow exactly: A dream style text\./);
  assert.match(sheet(film({ style: "dream", ownStyle: "Mine." })), /follow exactly: Mine\./);
});

test("a prop sheet's style is kept and used the same way", () => {
  const p = film({}, { props: [{ id: "cup", name: "Cup", sheetPrompt: "A cup.", style: "dream" }] });
  assert.equal(p.props[0].style, "dream");
  assert.match(composeImage(p, "prop", p.props[0]).prompt, /follow exactly: A dream style text\./);
});

test("the page saves a sheet's style, and Reset (null) clears it", () => {
  const cur = film({ ownStyle: "Mine." });
  const page = JSON.parse(JSON.stringify(cur));
  page.character.ownStyle = null;
  page.props[0].style = "dream";
  const next = mergeFromPage(cur, page);
  assert.equal(next.character.ownStyle, null);
  assert.equal(pictureStyle(next, next.character), null);
  assert.equal(next.props[0].style, "dream");
});

test("a sheet can't name a style the film doesn't have", () => {
  const cur = film();
  const page = JSON.parse(JSON.stringify(cur));
  page.character.style = "nope";
  assert.throws(() => mergeFromPage(cur, page), /Style "nope" is used by Ana's sheet/);
});

test("a style a sheet uses can't be deleted", () => {
  const cur = film({ style: "dream" });
  const page = JSON.parse(JSON.stringify(cur));
  page.styles = {};
  assert.throws(() => mergeFromPage(cur, page), /Style "dream" is used by Ana's sheet, so it stays/);
});

test("a new style and the sheet that uses it save together", () => {
  const cur = film();
  const page = JSON.parse(JSON.stringify(cur));
  page.styles = { ...page.styles, "Ana's style": { image: "Ink.", motion: "" } };
  page.character.style = "Ana's style";
  const next = mergeFromPage(cur, page);
  assert.match(sheet(next), /follow exactly: Ink\./);
});
