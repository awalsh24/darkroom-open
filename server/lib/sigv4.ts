// AWS Signature Version 4, header form: what an S3-compatible store (Cloudflare R2) needs on every request.
// Spec: docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
// Only Node's own crypto, so the backup adds no dependency. Path segments must already be encoded once by the caller.
import crypto from "node:crypto";

export interface SignInput {
  method: string;
  url: string;
  headers: Record<string, string>; // extra headers to sign (lower-case names), e.g. range, x-amz-checksum-sha256
  payloadHash: string; // hex sha256 of the body ("" body included)
  region: string;
  service: string;
  keyId: string;
  secret: string;
  now?: Date;
}

const hmac = (key: crypto.BinaryLike, s: string) => crypto.createHmac("sha256", key).update(s).digest();
const hex = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

// RFC 3986: everything but unreserved characters is percent-encoded (encodeURIComponent leaves !'()* alone).
export const rfc3986 = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());

// The query string in the one form the signature uses. Build request URLs with it, so what is sent is what is signed.
export function canonicalQuery(params: URLSearchParams | Record<string, string>): string {
  const entries = params instanceof URLSearchParams ? [...params.entries()] : Object.entries(params);
  return entries
    .map(([k, v]) => [rfc3986(k), rfc3986(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

// The headers to send: the caller's, plus host, x-amz-date, x-amz-content-sha256 and authorization.
export function signRequest(i: SignInput): Record<string, string> {
  const u = new URL(i.url);
  const amzDate = (i.now || new Date())
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(i.headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])),
    host: u.host,
    "x-amz-content-sha256": i.payloadHash,
    "x-amz-date": amzDate,
  };
  const names = Object.keys(headers).sort();
  const canonical = [
    i.method.toUpperCase(),
    u.pathname || "/",
    canonicalQuery(u.searchParams),
    names.map(n => `${n}:${headers[n]}\n`).join(""),
    names.join(";"),
    i.payloadHash,
  ].join("\n");
  const scope = `${day}/${i.region}/${i.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${i.secret}`, day), i.region), i.service), "aws4_request");
  const signature = crypto.createHmac("sha256", key).update(toSign).digest("hex");
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${i.keyId}/${scope},SignedHeaders=${names.join(";")},Signature=${signature}`,
  };
}
