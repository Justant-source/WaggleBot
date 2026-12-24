// Import first: src/config.ts reads the environment when it is loaded.
import { root } from "./env.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { FileHandler } from "../src/bot/file-handler.js";
import { TelegramBotWrapper } from "../src/bot/telegram-bot.js";
import { HubClient } from "../src/hub/client.js";
import { HookServer } from "../src/notification/hooks.js";
import { Notifier } from "../src/notification/notifier.js";

/** Hook server wired to a fake hub that answers every request with `held`. */
async function bridge(t: TestContext) {
  const seen: { url: string; body: string }[] = [];
  const hub = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ url: req.url!, body: Buffer.concat(chunks).toString() });
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end('{"id":1,"status":"held"}');
    });
  });
  await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
  t.after(() => hub.close());

  const url = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`;
  const wrapper = Object.assign(new TelegramBotWrapper(), { bot: new HubClient(url, "test-key") });
  const server = new HookServer(new Notifier(wrapper), new FileHandler(wrapper), (async () => {}) as never);
  const { port } = await server.start(0, 0);
  t.after(() => server.stop());

  const hook = async (event: string, data: object) => {
    const res = await fetch(`http://127.0.0.1:${port}/hook`, { method: "POST", body: JSON.stringify({ event, data }) });
    assert.equal(res.status, 200);
  };
  return { seen, hook };
}

for (const event of ["permission_request", "user_input_needed"]) {
  test(`${event.replace(/_/g, " ")} uses claude-wait`, async (t) => {
    const { seen, hook } = await bridge(t);
    await hook(event, { description: "Bash" });
    assert.equal(seen.length, 1);
    const body = JSON.parse(seen[0].body);
    assert.equal(body.category, "claude-wait");
    assert.equal(body.level, "warning");
    assert.equal(body.interactive, false);
  });
}

test("a held answer to a message and to a file upload is not an error or a resend", async (t) => {
  const { seen, hook } = await bridge(t);
  const file = path.join(root, "held.md");
  fs.writeFileSync(file, "result");
  await hook("task_complete", { message: "done", resultFiles: [file] });
  // One message and one upload: a failed upload would add a "파일 전송 실패" message.
  assert.deepEqual(seen.map((r) => r.url), ["/v1/messages", "/v1/files"]);
});
