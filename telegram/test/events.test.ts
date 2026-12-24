import { root } from "./env.js";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import path from "node:path";
import { createEventHandler, EventInbox, verifySignature, type HubEvent } from "../src/hub/events.js";
import { HookServer } from "../src/notification/hooks.js";

const NOW = 1766556000_000;
const SIG = "sha256=e7192b278432e9350c88176d91bd414dd3c28050baa014833381d670198c798b";
const RAW = Buffer.from('{"event_id":"b:1"}');

let n = 0;
const inboxFile = () => path.join(root, `inbox-${n++}.json`);

const event = (over: Partial<HubEvent> = {}): HubEvent => ({
  event_id: "waggle:1", type: "command", user: { id: 42 }, chat: "owner", command: "status", args: "",
  text: "/status", message_ref: "r", callback: null, file: null,
  expires_at: "2025-12-24T06:01:00Z", ...over,
});

async function serve(t: TestContext, dispatch: (e: HubEvent) => Promise<void>, inbox = new EventInbox(inboxFile()),
  notifier: object = {}) {
  const events = createEventHandler({
    secret: "test-secret", isAllowed: (id) => id === 42, inbox, dispatch, now: () => NOW,
  });
  const server = new HookServer(notifier as never, {} as never, events);
  const ports = await server.start(0, 0);
  t.after(() => server.stop());
  const post = (body: string, port = ports.eventPort, url = "/telegram/event", secret = "test-secret") => {
    const ts = String(NOW / 1000);
    return fetch(`http://127.0.0.1:${port}${url}`, {
      method: "POST",
      body,
      headers: {
        "X-Hub-Timestamp": ts,
        "X-Hub-Signature": "sha256=" + createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex"),
      },
    });
  };
  return { ports, post };
}

test("signature vector", () => {
  assert.equal(verifySignature("test-secret", "1766556000", SIG, RAW, NOW), true);
  assert.equal(verifySignature("test-secret", "1766556000", SIG, Buffer.from('{"event_id": "b:1"}'), NOW), false);
  assert.equal(verifySignature("other", "1766556000", SIG, RAW, NOW), false);
  assert.equal(verifySignature("test-secret", undefined, SIG, RAW, NOW), false);
  assert.equal(verifySignature("test-secret", "1766556000", undefined, RAW, NOW), false);
  assert.equal(verifySignature("", "1766556000", SIG, RAW, NOW), false);
});

test("rejects 301s old timestamp", () => {
  assert.equal(verifySignature("test-secret", "1766556000", SIG, RAW, NOW + 300_000), true);
  assert.equal(verifySignature("test-secret", "1766556000", SIG, RAW, NOW + 301_000), false);
  assert.equal(verifySignature("test-secret", "1766556000", SIG, RAW, NOW - 301_000), false);
});

test("bad signature is 401, bad JSON or shape is 400", async (t) => {
  const seen: string[] = [];
  const { post, ports } = await serve(t, async (e) => { seen.push(e.event_id); });
  assert.equal((await post(JSON.stringify(event()), ports.eventPort, "/telegram/event", "wrong")).status, 401);
  assert.equal((await post("not json")).status, 400);
  assert.equal((await post('{"event_id":"x"}')).status, 400);
  assert.equal((await post("null")).status, 400);
  assert.deepEqual(seen, []);
});

test("duplicate event dispatched once, also after restart", async (t) => {
  const seen: string[] = [];
  const file = inboxFile();
  const { post } = await serve(t, async (e) => { seen.push(e.event_id); }, new EventInbox(file));
  assert.equal((await post(JSON.stringify(event()))).status, 202);
  assert.equal((await post(JSON.stringify(event()))).status, 200);
  assert.deepEqual(seen, ["waggle:1"]);
  assert.equal(new EventInbox(file).accept("waggle:1"), false);
  assert.equal(new EventInbox(file).accept("waggle:2"), true);
});

test("inbox keeps only the newest ids", () => {
  const file = inboxFile();
  const inbox = new EventInbox(file, 2);
  for (const id of ["a", "b", "c"]) inbox.accept(id);
  const again = new EventInbox(file, 2);
  assert.equal(again.accept("c"), false);
  assert.equal(again.accept("a"), true);
});

test("an event that cannot be saved is 503 and not dispatched", async (t) => {
  const seen: string[] = [];
  const inbox = new EventInbox(path.join(root, "no-such-dir", "inbox.json"));
  const { post } = await serve(t, async (e) => { seen.push(e.event_id); }, inbox);
  assert.equal((await post(JSON.stringify(event()))).status, 503);
  assert.equal((await post(JSON.stringify(event()))).status, 503);
  assert.deepEqual(seen, []);
});

test("expired event is acked but not dispatched", async (t) => {
  const seen: string[] = [];
  const { post } = await serve(t, async (e) => { seen.push(e.event_id); });
  const res = await post(JSON.stringify(event({ expires_at: "2025-12-24T05:59:59Z" })));
  assert.equal(res.status, 200);
  assert.deepEqual(seen, []);
});

test("unknown user gets 403 and is not dispatched", async (t) => {
  const seen: string[] = [];
  const { post } = await serve(t, async (e) => { seen.push(e.event_id); });
  assert.equal((await post(JSON.stringify(event({ user: { id: 7 } })))).status, 403);
  assert.deepEqual(seen, []);
});

test("ack before slow handler finishes", async (t) => {
  let release!: () => void;
  let done = false;
  const gate = new Promise<void>((r) => { release = r; });
  const { post } = await serve(t, async () => { await gate; done = true; });
  assert.equal((await post(JSON.stringify(event()))).status, 202);
  assert.equal(done, false);
  release();
});

test("/hook still accepts existing events", async (t) => {
  const calls: unknown[][] = [];
  const notifier = {
    notify: async (...a: unknown[]) => { calls.push(a); },
    notifyError: async (...a: unknown[]) => { calls.push(a); },
    notifyFileCreated: async (...a: unknown[]) => { calls.push(a); },
  };
  const { ports } = await serve(t, async () => {}, undefined, notifier);
  for (const name of ["stop", "task_complete", "error", "file_created", "permission_request", "user_input_needed",
    "notification", "something_else"]) {
    const res = await fetch(`http://127.0.0.1:${ports.port}/hook`, {
      method: "POST", body: JSON.stringify({ event: name, data: { message: "m" } }),
    });
    assert.equal(res.status, 200, name);
  }
  assert.equal(calls.length, 8);
});

test("the published event port does not serve the unsigned /hook", async (t) => {
  const { ports, post } = await serve(t, async () => {});
  assert.equal((await post('{"event":"notification"}', ports.eventPort, "/hook")).status, 404);
  assert.equal((await post(JSON.stringify(event()), ports.port)).status, 202);
});
