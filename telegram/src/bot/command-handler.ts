import { TelegramBotWrapper } from "./telegram-bot.js";
import { FileHandler } from "./file-handler.js";
import { ProjectExplorer } from "../explorer/project-explorer.js";
import { GitCommands } from "../explorer/git-commands.js";
import { Notifier } from "../notification/notifier.js";
import { DailyBrief } from "../scheduler/daily-brief.js";
import { PipelineCommands } from "../pipeline/pipeline-commands.js";
import { MainMenu } from "./keyboard.js";
import { logger } from "../utils/logger.js";
import type { HubEvent } from "../hub/events.js";

export class CommandHandler {
  private pipeline: PipelineCommands;

  constructor(
    private wrapper: TelegramBotWrapper,
    private fileHandler: FileHandler,
    private explorer: ProjectExplorer,
    private git: GitCommands,
    private notifier: Notifier,
    private dailyBrief: DailyBrief,
  ) {
    this.pipeline = new PipelineCommands(wrapper);
  }

  /** 허브 이벤트 하나를 처리한다. 사용자 확인은 접수 단계(hub/events.ts)에서 끝났다. */
  async dispatch(e: HubEvent): Promise<void> {
    try {
      if (e.type === "command") await this.handleCommand(e);
      else if (e.type === "callback") await this.handleCallback(e);
      else if (e.type === "file") await this.fileHandler.handleUpload(e);
      // 일반 글은 처리하지 않는다.
    } catch (err) {
      logger.error("Event handler error", { type: e.type, error: err });
      try {
        await this.wrapper.bot.sendMessage(e.chat, "❌ 명령 처리 중 오류가 발생했습니다.");
      } catch {
        // 허브에 연결할 수 없으면 에러 메시지도 보낼 수 없다
      }
    }
  }

  private async handleCommand(e: HubEvent): Promise<void> {
    const bot = this.wrapper.bot;
    const chat = e.chat;
    const arg = e.args.trim();

    switch (e.command) {
      // === Basic Commands ===
      case "start":
        await bot.sendMessage(
          chat,
          "🐝 *WaggleBot Telegram Bridge*\n\n" +
          "파일 관리 · Git · 알림 전용 모드\n" +
          "Claude Code 명령은 Termius에서 직접 수행하세요\\.\n\n" +
          "아래 메뉴에서 원하는 기능을 선택하세요\\.",
          { parse_mode: "MarkdownV2", reply_markup: MainMenu },
        );
        break;
      case "h":
      case "help":
        await bot.sendMessage(chat, HELP_TEXT);
        break;
      case "menu":
        await bot.sendMessage(chat, "메뉴를 선택하세요:", { reply_markup: MainMenu });
        break;

      // === File Commands ===
      case "rq":
        if (arg === "-d") await this.fileHandler.deleteRequestFiles(chat);
        else await this.fileHandler.listRequestFiles(chat);
        break;
      case "rs":
        if (arg === "-d") await this.fileHandler.deleteResultFiles(chat);
        else await this.fileHandler.listResultFiles(chat);
        break;
      case "f":
        await this.explorer.browse(chat, arg || ".");
        break;

      // === Git Commands ===
      case "git":
        await this.git.execute(chat, arg || "status");
        break;

      // === Briefing ===
      case "brief":
        await this.dailyBrief.sendBrief(chat);
        break;

      // === Pipeline Commands ===
      case "status":
        await this.pipeline.sendStatus(chat);
        break;
      case "posts":
        await this.pipeline.sendCollectedPosts(chat);
        break;
      case "approve":
      case "reject": {
        const postId = parseInt(arg, 10);
        if (isNaN(postId)) {
          await bot.sendMessage(chat, `사용법: /${e.command} <post_id>`);
        } else if (e.command === "approve") {
          await this.pipeline.handleApprove(chat, postId);
        } else {
          await this.pipeline.handleReject(chat, postId);
        }
        break;
      }
      case "crawl":
        await this.pipeline.handleCrawl(chat);
        break;
    }
  }

  private async handleCallback(e: HubEvent): Promise<void> {
    const data = e.callback?.data;
    const chatId = e.chat;
    if (!e.callback || !data) return;

    // 응답이 실패해도 눌린 동작은 실행한다.
    await this.wrapper.bot.answerCallbackQuery(e.callback.id).catch((err) => {
      logger.warn("answerCallbackQuery failed", { error: (err as Error).message });
    });

    const [prefix, ...rest] = data.split(":");
    const value = rest.join(":");

    switch (prefix) {
      case "cmd":
        await this.handleMenuCommand(chatId, value);
        break;
      case "approve": {
        const pid = parseInt(value, 10);
        if (!isNaN(pid)) await this.pipeline.handleApprove(chatId, pid);
        break;
      }
      case "reject": {
        const pid = parseInt(value, 10);
        if (!isNaN(pid)) await this.pipeline.handleReject(chatId, pid);
        break;
      }
      case "file":
        await this.fileHandler.sendFile(chatId, value);
        break;
      case "dir":
        await this.explorer.browse(chatId, value);
        break;
      case "dirpage": {
        const sep = value.indexOf(":");
        const dirPage = parseInt(value.substring(0, sep), 10) || 0;
        const dirPath = value.substring(sep + 1);
        await this.explorer.browse(chatId, dirPath, dirPage);
        break;
      }
      case "reqpage":
        await this.fileHandler.listRequestFiles(chatId, parseInt(value, 10) || 0);
        break;
      case "respage":
        await this.fileHandler.listResultFiles(chatId, parseInt(value, 10) || 0);
        break;
      case "noop":
        break;
      default:
        logger.warn("Unknown callback", { prefix, value });
    }
  }

  private async handleMenuCommand(chatId: string, cmd: string): Promise<void> {
    switch (cmd) {
      case "files":
        await this.explorer.browse(chatId, ".");
        break;
      case "request":
        await this.fileHandler.listRequestFiles(chatId);
        break;
      case "result":
        await this.fileHandler.listResultFiles(chatId);
        break;
      case "git":
        await this.git.execute(chatId, "status");
        break;
      case "brief":
        await this.dailyBrief.sendBrief(chatId);
        break;
      case "pipeline_status":
        await this.pipeline.sendStatus(chatId);
        break;
      case "pipeline_posts":
        await this.pipeline.sendCollectedPosts(chatId);
        break;
      case "pipeline_crawl":
        await this.pipeline.handleCrawl(chatId);
        break;
      case "back":
        await this.wrapper.bot.sendMessage(chatId, "메뉴:", { reply_markup: MainMenu });
        break;
    }
  }
}

const HELP_TEXT = `🐝 WaggleBot Telegram Bridge

🎬 파이프라인 제어
/status — 파이프라인 현황 (상태별 게시글 수)
/posts — 승인 대기 게시글 목록 (인라인 승인/거절 버튼)
/approve <id> — 게시글 승인
/reject <id> — 게시글 거절
/crawl — 수동 크롤링 시작

📂 파일 관리
/rq — 작업지시서 목록 (_request/)
/rq -d — 작업지시서 전체 삭제
/rs — 결과 보고서 목록 (_result/)
/rs -d — 결과 보고서 전체 삭제
/f [경로] — 디렉토리 탐색

🔧 Git (읽기전용)
/git [명령] — status, log, diff, branch

📊 기타
/brief — 프로젝트 브리핑
/menu — 메인 메뉴
/h — 이 도움말

📎 파일 업로드
파일을 전송하면 _request/에 저장됩니다.

🔔 자동 알림
• 파이프라인 상태 변경 알림
• Claude Code 작업 완료 시 결과 파일 전송
• 일일 브리핑 (설정 시)`;
