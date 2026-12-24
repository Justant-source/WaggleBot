/**
 * 허브가 보내는 이벤트 접수: 서명 → JSON → 사용자 → 만료 → 중복 → 202 → 처리.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { logger } from "../utils/logger.js";

const MAX_SKEW_SECONDS = 300;
const MAX_BODY = 1024 * 1024;

export interface HubEvent {
  event_id: string;
  type: "command" | "text" | "callback" | "file";
  user: { id: number };
  chat: string;
  command: string | null;
  args: string;
  text: string | null;
  message_ref: string | null;
  callback: { id: string; data: string } | null;
  file: { file_id: string; name: string | null; size: number | null } | null;
  expires_at: string;
}

/** raw는 받은 바이트 그대로여야 한다(다시 직렬화하지 않는다). */
export function verifySignature(
  secret: string, ts: string | undefined, sig: string | undefined, raw: Buffer, nowMs: number,
): boolean {
  if (!secret || !sig || !ts || !/^\d+$/.test(ts)) return false;
  if (Math.abs(nowMs / 1000 - Number(ts)) > MAX_SKEW_SECONDS) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(`${ts}.`).update(raw).digest("hex"));
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** 처리한 event_id 목록. 재시작해도 같은 이벤트를 두 번 실행하지 않는다. */
export class EventInbox {
  private ids: string[] = [];

  constructor(private file: string, private max = 1000) {
    try {
      const saved: unknown = JSON.parse(readFileSync(file, "utf-8"));
      if (Array.isArray(saved)) this.ids = saved.filter((id) => typeof id === "string");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        logger.error("Event inbox unreadable, starting empty", { error: (err as Error).message });
      }
    }
  }

  /** 새 이벤트면 저장하고 true. 저장에 실패하면 throw 하고 접수하지 않는다. */
  accept(id: string): boolean {
    if (this.ids.includes(id)) return false;
    const next = [...this.ids, id].slice(-this.max);
    const temp = `${this.file}.tmp`;
    const fd = openSync(temp, "w");
    try {
      writeFileSync(fd, JSON.stringify(next));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, this.file);
    this.ids = next;
    return true;
  }
}

export interface EventHandlerOptions {
  secret: string;
  isAllowed: (userId: number) => boolean;
  inbox: EventInbox;
  dispatch: (e: HubEvent) => Promise<void>;
  now?: () => number;
}

export type RequestHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export function createEventHandler(o: EventHandlerOptions): RequestHandler {
  const now = o.now ?? Date.now;
  return async (req, res) => {
    const reply = (status: number) => {
      res.writeHead(status);
      res.end();
    };

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) return reply(413);
      chunks.push(chunk as Buffer);
    }
    const raw = Buffer.concat(chunks);

    const header = (name: string) => req.headers[name]?.toString();
    if (!verifySignature(o.secret, header("x-hub-timestamp"), header("x-hub-signature"), raw, now())) {
      return reply(401);
    }

    let event: HubEvent;
    try {
      event = JSON.parse(raw.toString("utf-8"));
      if (typeof event.event_id !== "string" || Number.isNaN(Date.parse(event.expires_at))) return reply(400);
    } catch {
      return reply(400);
    }

    if (!o.isAllowed(event.user?.id)) {
      logger.warn("Event from unauthorized user", { userId: event.user?.id });
      return reply(403);
    }
    if (now() >= Date.parse(event.expires_at)) {
      logger.warn("Expired event ignored", { eventId: event.event_id });
      return reply(200);
    }

    try {
      if (!o.inbox.accept(event.event_id)) return reply(200);
    } catch (err) {
      logger.error("Could not save event", { eventId: event.event_id, error: (err as Error).message });
      return reply(503);
    }

    reply(202);
    o.dispatch(event).catch((err) => {
      logger.error("Event handling failed", { eventId: event.event_id, error: (err as Error).message });
    });
  };
}
