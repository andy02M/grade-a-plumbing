import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const valid = { name: "Quote test", phone: "(02) 5837 5457", email: "test@example.com", suburb: "Coburg VIC 3058", service: "Blocked drains", message: "Automated test only." };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(12)]);
function fixture({ status = 200, env = { RESEND_API_KEY: "mock-key", NODE_ENV: "production" } } = {}) {
  const calls = [];
  const cache = new Map();
  const load = file => {
    const filename = resolve(file);
    if (cache.has(filename)) return cache.get(filename);
    const module = { exports: {} };
    cache.set(filename, module.exports);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    runInNewContext(output, {
      module, exports: module.exports, Buffer, Request, Response, File, AbortSignal, crypto, console: { info() {}, error() {} },
      process: { env },
      fetch: async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body) });
        return Response.json(status === 200 ? { id: "mock-notification" } : { message: "private provider error" }, { status });
      },
      require(specifier) {
        if (specifier === "next/server") return { NextResponse: { json: Response.json } };
        if (specifier === "@/lib/site") return { site: { phone: "(02) 5837 5457", email: "support@gradeaplumbing.store" } };
        if (specifier === "@/lib/measurement") return { measurementContext: () => null };
        if (specifier.startsWith("@/")) return load(specifier.slice(2) + ".ts");
        if (specifier.startsWith(".")) return load(resolve(dirname(filename), specifier + ".ts"));
        throw Error("Unexpected import: " + specifier);
      },
    }, { filename });
    return module.exports;
  };
  return { POST: load("app/api/quote/route.ts").POST, calls, readQuote: load("lib/quote-request.ts").readQuoteRequest };
}
function jsonRequest(data) {
  return new Request("https://gradeaplumbing.store/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
}
function formRequest(files = [], overrides = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...valid, ...overrides })) form.set(key, value);
  for (const file of files) form.append("attachments", file);
  return new Request("https://gradeaplumbing.store/api/quote", { method: "POST", body: form });
}

test("phone and email are mandatory for JSON and multipart clients", async () => {
  const { POST, calls } = fixture();
  for (const field of ["phone", "email"]) {
    for (const value of ["", "  ", null, 123]) {
      for (const request of [jsonRequest({ ...valid, [field]: value }), formRequest([], { [field]: value })]) {
        assert.equal((await POST(request)).status, 400);
      }
    }
  }
  assert.equal(calls.length, 0);
});
test("existing JSON quote clients retain their path and recipient routing", async () => {
  const { POST, calls } = fixture();
  const response = await POST(jsonRequest(valid));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.deepEqual(calls[0].body.to, ["support@gradeaplumbing.store", "zenn@gradeaplumbing.store"]);
  assert.equal(calls[0].body.reply_to, valid.email);
  assert.equal(calls[0].body.attachments, undefined);
  assert.ok(calls[0].body.text.includes(valid.suburb));
});
test("photo and video bytes arrive unchanged in the notification attachments", async () => {
  const { POST, calls } = fixture();
  const response = await POST(formRequest([
    new File([png], "photo.png", { type: "image/png" }),
    new File([mp4], "clip.mp4", { type: "video/mp4" }),
  ]));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  const attachments = calls[0].body.attachments;
  assert.equal(attachments.length, 2);
  assert.deepEqual(Buffer.from(attachments[0].content, "base64"), png);
  assert.deepEqual(Buffer.from(attachments[1].content, "base64"), mp4);
  assert.equal(attachments[1].filename, "2-clip.mp4");
});
test("invalid types, renamed files, empty files and over-limit counts are rejected", async () => {
  const { POST, calls } = fixture();
  const sets = [
    [new File(["bad"], "photo.svg", { type: "image/svg+xml" })],
    [new File(["<script>bad</script>"], "photo.png", { type: "image/png" })],
    [new File([png], "photo.png", { type: "video/mp4" })],
    [new File([], "empty.png", { type: "image/png" })],
    Array.from({ length: 6 }, () => new File([png], "photo.png", { type: "image/png" })),
  ];
  for (const files of sets) assert.equal((await POST(formRequest(files))).status, 400);
  assert.equal(calls.length, 0);
});
test("upload size is checked with and without a trustworthy content-length header", async () => {
  const { POST, calls } = fixture();
  const oversized = new File([Buffer.alloc(4 * 1024 * 1024 + 1)], "clip.mp4", { type: "video/mp4" });
  assert.equal((await POST(formRequest([oversized]))).status, 413);
  const declared = jsonRequest(valid);
  declared.headers.set("content-length", String(8 * 1024 * 1024));
  assert.equal((await POST(declared)).status, 413);
  const streamed = new Request("https://gradeaplumbing.store/api/quote", {
    method: "POST", headers: { "content-type": "application/json" },
    body: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(5 * 1024 * 1024)); controller.close(); } }), duplex: "half",
  });
  assert.equal((await POST(streamed)).status, 413);
  assert.equal(calls.length, 0);
});
test("provider failure never reports success or returns provider details", async () => {
  const { POST } = fixture({ status: 429, env: { RESEND_API_KEY: "mock-key", NODE_ENV: "development" } });
  const response = await POST(formRequest([new File([png], "photo.png", { type: "image/png" })]));
  assert.equal(response.status, 502);
  assert.equal((await response.json()).ok, undefined);
});
test("production requires configured email delivery, including for attachments", async () => {
  const { POST, calls } = fixture({ env: { NODE_ENV: "production" } });
  assert.equal((await POST(jsonRequest(valid))).status, 500);
  assert.equal((await POST(formRequest([new File([png], "photo.png", { type: "image/png" })]))).status, 503);
  assert.equal(calls.length, 0);
});
test("malformed bodies receive a usable validation response", async () => {
  const { POST, calls } = fixture();
  for (const body of ["{", "null", "[]"]) {
    assert.equal((await POST(new Request("https://gradeaplumbing.store/api/quote", { method: "POST", headers: { "content-type": "application/json" }, body }))).status, 400);
  }
  assert.equal(calls.length, 0);
});

