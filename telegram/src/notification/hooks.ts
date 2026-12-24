import http from "http";
import type { AddressInfo } from "net";
import { config } from "../config.js";
import { logger } from "../utils/logger.js";
import { Notifier } from "./notifier.js";
import { FileHandler } from "../bot/file-handler.js";
import type { RequestHandler } from "../hub/events.js";

interface HookPayload {
  event: string;
  data?: Record<string, unknown>;
}

/**
 * HTTP 훅 서버 — Claude Code 이벤트를 수신하여 Telegram으로 전달
 *
 * Stop hook: scripts/stop-notify.mjs 가 last_assistant_message + _result/ 파일 목록 전송
 * Notification hook: permission_prompt 시 Termius 확인 알림
 *
 * POST /telegram/event 는 허브가 보내는 서명된 명령·버튼·파일이다.
 * eventPort 는 이 경로만 열어, 호스트 밖으로 게시해도 /hook 이 노출되지 않는다.
 */
export class HookServer {
  private servers: http.Server[] = [];

  constructor(
    private notifier: Notifier,
    private fileHandler: FileHandler,
    private events: RequestHandler,
  ) {}

  async start(
    port: number = config.hooks.port,
    eventPort: number = config.hooks.eventPort,
  ): Promise<{ port: number; eventPort: number }> {
    return {
      port: await this.listen(port, true),
      eventPort: await this.listen(eventPort, false),
    };
  }

  private listen(port: number, withHook: boolean): Promise<number> {
    const server = http.createServer(async (req, res) => {
      if (req.method === "POST" && req.url === "/telegram/event") {
        await this.events(req, res).catch((err) => {
          logger.error("Event request failed", { error: err });
          res.destroy();
        });
        return;
      }

      if (!withHook || req.method !== "POST" || req.url !== "/hook") {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }

      try {
        const body = await readBody(req);
        const payload = JSON.parse(body) as HookPayload;

        await this.handleHook(payload);

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        logger.error("Hook processing error", { error: err });
        res.writeHead(400);
        res.end("Bad Request");
      }
    });
    this.servers.push(server);

    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, () => {
        const bound = (server.address() as AddressInfo).port;
        logger.info(`${withHook ? "Hook" : "Event"} server listening on port ${bound}`);
        resolve(bound);
      });
    });
  }

  private async handleHook(payload: HookPayload): Promise<void> {
    logger.info("Hook received", { event: payload.event });

    switch (payload.event) {
      // Claude Code 작업 완료 — 상세 메시지 + 결과 파일 전송
      case "stop":
      case "task_complete": {
        const message = String(payload.data?.message || "Claude Code 작업이 완료되었습니다.");
        const resultFiles = (payload.data?.resultFiles as string[]) || [];

        // 상세 알림 메시지 전송
        let body = message;
        if (resultFiles.length > 0) {
          const fileNames = resultFiles.map((f) => {
            const name = f.split("/").pop() || f;
            return `  - ${name}`;
          });
          body += `\n\n📎 결과 파일 (${resultFiles.length}개):\n${fileNames.join("\n")}`;
        }
        await this.notifier.notify("success", "작업 완료", body, undefined, "claude-code");

        // 결과 파일들 다운로드 가능한 문서로 전송
        for (const filePath of resultFiles) {
          try {
            await this.fileHandler.sendFile(config.hub.chat, filePath, true, {
              interactive: false,
              category: "claude-code",
            });
          } catch (err) {
            logger.error("Failed to send result file", { filePath, error: err });
          }
        }
        break;
      }

      // 에러 발생
      case "error":
        await this.notifier.notifyError(
          String(payload.data?.source || "Claude Code"),
          String(payload.data?.message || "알 수 없는 오류"),
        );
        break;

      // 새 파일 생성
      case "file_created":
        await this.notifier.notifyFileCreated(
          String(payload.data?.path || "unknown"),
        );
        break;

      // Claude Code가 사용자 입력/승인 대기 중
      case "permission_request":
      case "user_input_needed":
        await this.notifier.notify(
          "warning",
          "Termius 확인 필요",
          `Claude Code가 응답을 기다리고 있습니다.\n${String(payload.data?.description || payload.data?.message || "tmux 세션을 확인하세요.")}`,
          undefined,
          "claude-code",
        );
        break;

      // 일반 알림
      case "notification":
        await this.notifier.notify(
          "info",
          String(payload.data?.title || "알림"),
          String(payload.data?.message || ""),
        );
        break;

      default:
        logger.warn("Unknown hook event", { event: payload.event });
        await this.notifier.notify(
          "info",
          `Hook: ${payload.event}`,
          JSON.stringify(payload.data || {}).slice(0, 500),
        );
    }
  }

  stop(): void {
    for (const server of this.servers) server.close();
    this.servers = [];
    logger.info("Hook server stopped");
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}
