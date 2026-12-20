// Usage: npm run r2:check
// One real round trip to R2 before trusting it with the films (playbook: make one real request first):
// upload a small file with its checksum, list it, download it and compare, and show that R2 refuses an upload whose
// checksum doesn't match its bytes. Leaves one small test file in the bucket under checks/.
import crypto from "node:crypto";
import { R2 } from "../server/config.js";
import { signRequest } from "../server/lib/sigv4.js";
import * as r2 from "../server/providers/r2.js";

const sha = (b: Buffer) => crypto.createHash("sha256").update(b);

async function refusesBadChecksum(key: string): Promise<boolean> {
  const body = Buffer.from("these bytes");
  const url = `${R2.endpoint.replace(/\/$/, "")}/${encodeURIComponent(R2.bucket)}${r2.objectPath(key)}`;
  const headers = signRequest({
    method: "PUT",
    url,
    headers: { "x-amz-checksum-sha256": sha(Buffer.from("other bytes")).digest("base64") },
    payloadHash: sha(body).digest("hex"),
    region: "auto",
    service: "s3",
    keyId: R2.keyId,
    secret: R2.secret,
  });
  delete headers.host;
  const r = await fetch(url, { method: "PUT", headers, body: new Uint8Array(body) });
  return !r.ok;
}

async function main() {
  if (!r2.ready()) {
    console.error("R2 isn't set up: add R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET to .env.");
    process.exit(1);
  }
  console.log(`Bucket "${R2.bucket}" at ${new URL(R2.endpoint).host}`);
  const body = crypto.randomBytes(256 * 1024);
  const hash = sha(body).digest("hex");
  const key = `checks/${new Date().toISOString().replace(/[:.]/g, "-")}-${hash.slice(0, 12)}`;

  let t = Date.now();
  await r2.put(key, body);
  console.log(`✓ upload 256 KB with its sha256 (${Date.now() - t} ms)`);

  t = Date.now();
  const listed = [];
  for await (const x of r2.list(key)) listed.push(x);
  if (listed.length !== 1 || listed[0].size !== body.length)
    throw new Error(`Listing showed ${JSON.stringify(listed)}`);
  console.log(`✓ list shows it at ${listed[0].size} bytes (${Date.now() - t} ms)`);

  t = Date.now();
  const back = await r2.get(key);
  if (sha(back).digest("hex") !== hash) throw new Error("The download's hash doesn't match the upload's.");
  console.log(`✓ download matches byte for byte (${Date.now() - t} ms)`);

  const refused = await refusesBadChecksum(`${key}-bad`);
  console.log(refused ? "✓ R2 refused an upload whose checksum didn't match" : "✗ R2 accepted a wrong checksum");
  if (!refused) process.exit(1);
}

main().catch(e => {
  console.error(`✗ ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
