import { root } from "./env.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CommandHandler } from "../src/bot/command-handler.js";
import { FileHandler } from "../src/bot/file-handler.js";
import type { HubEvent } from "../src/hub/events.js";

const event = (over: Partial<HubEvent>): HubEvent => ({
  event_id: "waggle:1", type: "command", user: { id: 42 }, chat: "owner", command: "", args: "", text: "",
  message_ref: "r", callback: null, file: null, expires_at: "2099-01-01T00:00:00Z", ...over,
});

function setup(upload = Buffer.from("content")) {
  const calls: unknown[][] = [];
  const spy = (name: string) => async (...a: unknown[]) => { calls.push([name, ...a]); };
  const wrapper = {
    bot: {
      sendMessage: spy("send"), answerCallbackQuery: spy("answer"),
      downloadFile: async (id: string) => { calls.push(["download", id]); return upload; },
    },
    sendLong: spy("sendLong"),
  };
  const files = {
    listRequestFiles: spy("listRq"), deleteRequestFiles: spy("deleteRq"),
    listResultFiles: spy("listRs"), deleteResultFiles: spy("deleteRs"), sendFile: spy("sendFile"),
    handleUpload: (e: HubEvent) => new FileHandler(wrapper as never).handleUpload(e),
  };
  const handler = new CommandHandler(
    wrapper as never, files as never, { browse: spy("browse") } as never, { execute: spy("git") } as never,
    {} as never, { sendBrief: spy("brief") } as never,
  );
  const pipeline = (handler as unknown as { pipeline: Record<string, unknown> }).pipeline;
  for (const m of ["sendStatus", "sendCollectedPosts", "handleApprove", "handleReject", "handleCrawl"]) {
    pipeline[m] = spy(m);
  }
  const run = async (over: Partial<HubEvent>) => {
    calls.length = 0;
    await handler.dispatch(event(over));
    return calls;
  };
  return { run, pipeline };
}

test("/files is not /f", async () => {
  const { run } = setup();
  assert.deepEqual(await run({ command: "files" }), []);
  assert.deepEqual(await run({ command: "f" }), [["browse", "owner", "."]]);
  assert.deepEqual(await run({ command: "f", args: " worker " }), [["browse", "owner", "worker"]]);
});

test("/rq -d and /approve 12 pass args", async () => {
  const { run } = setup();
  assert.deepEqual(await run({ command: "rq", args: "-d" }), [["deleteRq", "owner"]]);
  assert.deepEqual(await run({ command: "rq" }), [["listRq", "owner"]]);
  assert.deepEqual(await run({ command: "rs", args: "-d" }), [["deleteRs", "owner"]]);
  assert.deepEqual(await run({ command: "approve", args: "12" }), [["handleApprove", "owner", 12]]);
  assert.deepEqual(await run({ command: "reject", args: "3" }), [["handleReject", "owner", 3]]);
  assert.equal((await run({ command: "approve", args: "x" }))[0][2], "사용법: /approve <post_id>");
  assert.deepEqual(await run({ command: "git" }), [["git", "owner", "status"]]);
  assert.deepEqual(await run({ command: "git", args: "log -n 3" }), [["git", "owner", "log -n 3"]]);
});

test("every command name has a handler", async () => {
  const { run } = setup();
  for (const command of ["start", "h", "help", "menu", "rq", "rs", "f", "git", "brief", "status", "posts",
    "approve", "reject", "crawl"]) {
    assert.equal((await run({ command })).length, 1, command);
  }
});

test("callbacks are answered then dispatched; plain text is ignored", async () => {
  const { run } = setup();
  const press = (data: string) => run({ type: "callback", callback: { id: "c1", data } });
  assert.deepEqual(await press("approve:5"), [["answer", "c1"], ["handleApprove", "owner", 5]]);
  assert.deepEqual(await press("dirpage:2:/a:b"), [["answer", "c1"], ["browse", "owner", "/a:b", 2]]);
  assert.deepEqual(await press("cmd:brief"), [["answer", "c1"], ["brief", "owner"]]);
  assert.deepEqual(await run({ type: "text", text: "see /status" }), []);
});

test("a failing handler tells the user and does not reject", async () => {
  const { run, pipeline } = setup();
  pipeline.sendStatus = async () => { throw new Error("boom"); };
  assert.equal((await run({ command: "status" }))[0][2], "❌ 명령 처리 중 오류가 발생했습니다.");
});

const doc = (name: string, size: number) =>
  ({ type: "file" as const, file: { file_id: "f1", name, size } });

test("upload name ../../x.md is saved as _request/x.md", async () => {
  const { run } = setup();
  for (const name of ["../../x.md", "..\\..\\x.md"]) {
    fs.rmSync(path.join(root, "_request"), { recursive: true, force: true });
    const calls = await run(doc(name, 7));
    assert.equal(fs.readFileSync(path.join(root, "_request", "x.md"), "utf-8"), "content");
    assert.deepEqual(fs.readdirSync(path.join(root, "_request")), ["x.md"]);
    assert.match(String(calls.at(-1)![2]), /_request\/x\.md/);
  }
  await run(doc("..", 7));
  assert.ok(fs.existsSync(path.join(root, "_request", "unknown")));
});

test("upload over 20MB is refused with message", async () => {
  const { run } = setup();
  const calls = await run(doc("big.bin", 20 * 1024 * 1024 + 1));
  assert.equal(calls.length, 1);
  assert.match(String(calls[0][2]), /너무 큽니다.*20\.0MB/);
  assert.equal(fs.existsSync(path.join(root, "_request", "big.bin")), false);
});
