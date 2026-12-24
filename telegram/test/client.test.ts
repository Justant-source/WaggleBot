import { root } from "./env.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { HubClient } from "../src/hub/client.js";

interface Seen { method: string; url: string; auth: string; body: Buffer }

async function fakeHub(status = 202, reply: string | Buffer = '{"status":"queued"}') {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization!, body: Buffer.concat(chunks) });
      res.writeHead(status);
      res.end(reply);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const client = new HubClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, "test-key");
  return { client, seen, close: () => server.close() };
}

test("sendMessage converts callback_data to data", async (t) => {
  const hub = await fakeHub();
  t.after(hub.close);
  await hub.client.sendMessage("owner", "hi", {
    parse_mode: "MarkdownV2",
    reply_markup: { inline_keyboard: [[{ text: "A", callback_data: "a:1" }, { text: "B", url: "https://x.test" }]] },
  });
  assert.equal(hub.seen[0].url, "/v1/messages");
  assert.equal(hub.seen[0].auth, "Bearer test-key");
  assert.deepEqual(JSON.parse(hub.seen[0].body.toString()), {
    chat: "owner", text: "hi", format: "markdown_v2", interactive: true,
    buttons: [[{ text: "A", data: "a:1" }, { text: "B", url: "https://x.test" }]],
  });
});

test("sendMessage passes level, category and interactive=false", async (t) => {
  const hub = await fakeHub();
  t.after(hub.close);
  await hub.client.sendMessage("owner", "hi", undefined, { interactive: false, level: "warning", category: "pipeline" });
  assert.deepEqual(JSON.parse(hub.seen[0].body.toString()), {
    chat: "owner", text: "hi", interactive: false, level: "warning", category: "pipeline",
  });
});

test("sendFile uploads multipart with kind, caption and file name", async (t) => {
  const hub = await fakeHub();
  t.after(hub.close);
  const file = path.join(root, "r.md");
  fs.writeFileSync(file, "report-body");
  await hub.client.sendFile("document", "owner", file, { caption: "cap" }, { interactive: false, category: "claude-code" });
  assert.equal(hub.seen[0].url, "/v1/files");
  const body = hub.seen[0].body.toString();
  for (const part of ['name="kind"\r\n\r\ndocument', 'name="caption"\r\n\r\ncap', 'name="chat"\r\n\r\nowner',
    'name="interactive"\r\n\r\nfalse', 'name="category"\r\n\r\nclaude-code', 'filename="r.md"', "report-body"]) {
    assert.ok(body.includes(part), part);
  }
});

test("answerCallbackQuery and downloadFile", async (t) => {
  const hub = await fakeHub(200, "bytes");
  t.after(hub.close);
  await hub.client.answerCallbackQuery("c/1", { text: "ok" });
  assert.equal(hub.seen[0].url, "/v1/callbacks/c%2F1/answer");
  assert.deepEqual(JSON.parse(hub.seen[0].body.toString()), { text: "ok" });
  assert.equal((await hub.client.downloadFile("f1")).toString(), "bytes");
  assert.equal(hub.seen[1].url, "/v1/files/f1");
});

test("a hub error rejects without leaking the key", async (t) => {
  const hub = await fakeHub(503, "x");
  t.after(hub.close);
  await assert.rejects(hub.client.sendMessage("owner", "hi"), (err: Error) =>
    err.message.includes("503") && !err.message.includes("test-key"));
});
