// Run with: npm test
// The offsite copy (Cloudflare R2, S3 API). Signing is checked against Amazon's published example; uploads, listing and
// downloads run for real against test mode's local stand-in, so a file is only ever called safe once it's really there.
import { root } from "./support/sandbox.js";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { signRequest } from "../server/lib/sigv4.js";
import * as r2 from "../server/providers/r2.js";

const sha = buf => crypto.createHash("sha256").update(buf).digest("hex");

// docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html, "Example: GET Object"
test("signing matches Amazon's published S3 example", () => {
  const h = signRequest({
    method: "GET",
    url: "https://examplebucket.s3.amazonaws.com/test.txt",
    headers: { range: "bytes=0-9" },
    payloadHash: sha(""),
    region: "us-east-1",
    service: "s3",
    keyId: "AKIAIOSFODNN7EXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    now: new Date("2013-05-24T00:00:00Z"),
  });
  assert.equal(
    h.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request," +
      "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date," +
      "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});

test("a key with spaces and unicode is signed with each path segment encoded once", () => {
  const h = signRequest({
    method: "PUT",
    url: "https://b.example.com/films/my film/é.png",
    headers: {},
    payloadHash: sha(""),
    region: "auto",
    service: "s3",
    keyId: "k",
    secret: "s",
    now: new Date("2026-11-16T00:00:00Z"),
  });
  assert.match(h.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date,/);
  assert.equal(r2.objectPath("films/my film/é.png"), "/films/my%20film/%C3%A9.png");
});

test("an upload's time limit is whole milliseconds, a minute at least, and longer for a big file", () => {
  for (const bytes of [0, 1, 17_335_559, 104_857_601]) assert.ok(Number.isInteger(r2.timeoutFor(bytes)), String(bytes));
  assert.equal(r2.timeoutFor(10), 60_000);
  assert.ok(r2.timeoutFor(100 * 1024 ** 2) > 500_000);
});

test("a listing page is read with sizes and its continuation token", () => {
  const xml = `<?xml version="1.0"?><ListBucketResult><IsTruncated>true</IsTruncated>
    <Contents><Key>blobs/sha256/ab</Key><Size>12</Size></Contents>
    <Contents><Key>a&amp;b</Key><Size>3</Size></Contents>
    <NextContinuationToken>tok/1=</NextContinuationToken></ListBucketResult>`;
  assert.deepEqual(r2.parseList(xml), {
    items: [
      { key: "blobs/sha256/ab", size: 12 },
      { key: "a&b", size: 3 },
    ],
    next: "tok/1=",
  });
});

test("a blob goes up under its hash, lists with its size, and comes back byte for byte", async () => {
  const buf = Buffer.from("a frame's bytes");
  const key = r2.blobKey(sha(buf));
  await r2.put(key, buf);
  const listed = [];
  for await (const x of r2.list("blobs/")) listed.push(x);
  assert.deepEqual(listed, [{ key, size: buf.length }]);
  assert.deepEqual(await r2.get(key), buf);
  assert.equal(r2.ready(), true);
  assert.ok(root);
});

test("an upload whose bytes don't match its hash is refused, so a damaged file is never called safe", async () => {
  await assert.rejects(r2.put(r2.blobKey(sha("one thing")), Buffer.from("another")), /didn't match/);
});

test("an object can be removed, and removing one that's gone is fine", async () => {
  const key = "backups/db/test-remove.json.gz";
  await r2.put(key, Buffer.from("x"));
  await r2.remove(key);
  const left = [];
  for await (const x of r2.list("backups/db/test-remove")) left.push(x);
  assert.deepEqual(left, []);
  await r2.remove(key);
});

test("a big file goes up as a stream, under its hash, and comes back byte for byte", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const file = path.join(root, "big.bin");
  const buf = crypto.randomBytes(3 * 1024 * 1024);
  fs.writeFileSync(file, buf);
  const { sha256, bytes } = await r2.hashFile(file);
  assert.equal(sha256, sha(buf));
  assert.equal(bytes, buf.length);
  await r2.putFile(r2.blobKey(sha256), file, sha256, bytes);
  assert.deepEqual(await r2.get(r2.blobKey(sha256)), buf);
  await assert.rejects(r2.putFile(r2.blobKey(sha("other")), file, sha("other"), bytes), /didn't match/);
});
