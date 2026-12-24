/**
 * 허브(telegram-hub) 발신 API 클라이언트. Telegram 토큰은 허브만 가진다.
 * 긴 글 분할과 429 재시도도 허브가 한다.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { InlineKeyboard } from "../bot/keyboard.js";

const TIMEOUT_MS = 5_000;
const FILE_TIMEOUT_MS = 60_000;

const FORMATS = { Markdown: "markdown", MarkdownV2: "markdown_v2", HTML: "html" } as const;

export interface SendOptions {
  parse_mode?: keyof typeof FORMATS;
  reply_markup?: InlineKeyboard;
  caption?: string;
}

export interface SendMeta {
  /** 기본 true(명령에 대한 답). 알림은 false여야 끄기·야간 무음이 적용된다. */
  interactive?: boolean;
  level?: string;
  category?: string;
}

export class HubClient {
  private base: string;

  constructor(url: string, private key: string) {
    this.base = url.replace(/\/+$/, "");
  }

  async sendMessage(chat: string, text: string, o?: SendOptions, meta?: SendMeta): Promise<void> {
    await this.post("/v1/messages", { chat, text, ...fields(o, meta) });
  }

  async sendFile(
    kind: "document" | "photo" | "video", chat: string, filePath: string, o?: SendOptions, meta?: SendMeta,
  ): Promise<void> {
    const form = new FormData();
    for (const [name, value] of Object.entries({ kind, chat, caption: o?.caption, ...fields(o, meta) })) {
      if (value === undefined) continue;
      form.set(name, typeof value === "object" ? JSON.stringify(value) : String(value));
    }
    form.set("file", new Blob([await readFile(filePath)]), path.basename(filePath));
    await this.request("/v1/files", { method: "POST", body: form }, FILE_TIMEOUT_MS);
  }

  async answerCallbackQuery(id: string, o?: { text?: string }): Promise<void> {
    await this.post(`/v1/callbacks/${encodeURIComponent(id)}/answer`, { text: o?.text });
  }

  async downloadFile(fileId: string): Promise<Buffer> {
    const res = await this.request(`/v1/files/${encodeURIComponent(fileId)}`, {}, FILE_TIMEOUT_MS);
    return Buffer.from(await res.arrayBuffer());
  }

  private async post(route: string, body: object): Promise<void> {
    await this.request(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, TIMEOUT_MS);
  }

  private async request(route: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const res = await fetch(this.base + route, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${this.key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`hub ${init.method ?? "GET"} ${route} → ${res.status}`);
    }
    return res;
  }
}

function fields(o?: SendOptions, meta?: SendMeta) {
  return {
    format: o?.parse_mode && FORMATS[o.parse_mode],
    buttons: o?.reply_markup?.inline_keyboard.map((row) =>
      row.map(({ text, callback_data, url }) => ({ text, data: callback_data, url })),
    ),
    interactive: meta?.interactive ?? true,
    level: meta?.level,
    category: meta?.category,
  };
}
