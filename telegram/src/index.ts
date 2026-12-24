import { config } from "./config.js";
import { logger } from "./utils/logger.js";
import { TelegramBotWrapper } from "./bot/telegram-bot.js";
import { CommandHandler } from "./bot/command-handler.js";
import { FileHandler } from "./bot/file-handler.js";
import { Notifier } from "./notification/notifier.js";
import { HookServer } from "./notification/hooks.js";
import { ProjectExplorer } from "./explorer/project-explorer.js";
import { GitCommands } from "./explorer/git-commands.js";
import { CronManager } from "./scheduler/cron-manager.js";
import { DailyBrief } from "./scheduler/daily-brief.js";
import { createEventHandler, EventInbox } from "./hub/events.js";
import path from "path";

async function main(): Promise<void> {
  logger.info("=== WaggleBot Telegram Bridge starting ===");
  logger.info(`WaggleBot root: ${config.paths.wagglebotRoot}`);

  // Core
  const wrapper = new TelegramBotWrapper();
  const notifier = new Notifier(wrapper);

  // Feature modules
  const fileHandler = new FileHandler(wrapper);
  const explorer = new ProjectExplorer(wrapper);
  const git = new GitCommands(wrapper);
  const cronManager = new CronManager();
  const dailyBrief = new DailyBrief(wrapper);

  // Commands
  const commandHandler = new CommandHandler(
    wrapper, fileHandler, explorer, git, notifier, dailyBrief,
  );

  // 허브 이벤트와 Claude Code 훅을 받는 서버
  const events = createEventHandler({
    secret: config.hub.eventSecret,
    isAllowed: (userId) => wrapper.isAuthorized(userId),
    inbox: new EventInbox(path.join(config.paths.dataDir, "hub-events.json")),
    dispatch: (e) => commandHandler.dispatch(e),
  });
  const hookServer = new HookServer(notifier, fileHandler, events);
  await hookServer.start();

  // Schedule daily briefing
  if (config.scheduler.dailyBriefEnabled) {
    cronManager.addJob("daily-brief", config.scheduler.dailyBriefCron, async () => {
      await dailyBrief.sendToAll();
    });
  }

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down...`);
    cronManager.stopAll();
    hookServer.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  logger.info("=== WaggleBot Telegram Bridge ready ===");

  try {
    await wrapper.bot.sendMessage(
      config.hub.chat,
      "🐝 WaggleBot Bridge 시작됨\n파일 관리 · Git · 알림 전용 모드\n/help 로 사용법 확인",
      undefined,
      { interactive: false, category: "lifecycle" },
    );
  } catch (err) {
    logger.warn("Start message not sent", { error: (err as Error).message });
  }
}

main().catch((err) => {
  logger.error("Fatal error", { error: err });
  process.exit(1);
});
