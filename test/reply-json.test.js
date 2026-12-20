// Run with: npm test
// A reply with an unfinished promise inside is a bug (the films list sent {} because listProjects() wasn't
// awaited, so the page kept making "My first film"). Turning it into JSON fails loudly instead of sending {}.
import test from "node:test";
import assert from "node:assert/strict";
import { replyJson } from "../server/lib/http.js";

test("a reply is plain JSON", () => {
  assert.equal(replyJson({ projects: [{ id: "a" }], n: 1 }), '{"projects":[{"id":"a"}],"n":1}');
});

test("a promise anywhere in a reply is refused, naming where it sits", () => {
  assert.throws(() => replyJson({ projects: Promise.resolve([]) }), /unfinished promise at "projects"/);
  assert.throws(() => replyJson({ a: { b: [1, Promise.resolve(2)] } }), /unfinished promise at "a.b.1"/);
});
