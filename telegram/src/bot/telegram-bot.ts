import { config } from "../config.js";
import { HubClient, type SendMeta, type SendOptions } from "../hub/client.js";

export class TelegramBotWrapper {
  readonly bot = new HubClient(config.hub.url, config.hub.key);

  isAuthorized(userId: number): boolean {
    return config.telegram.allowedUserIds.includes(userId);
  }

  /** 4096자를 넘는 글은 허브가 나눠 보낸다. */
  async sendLong(chat: string, text: string, options?: SendOptions, meta?: SendMeta): Promise<void> {
    await this.bot.sendMessage(chat, text, options, meta);
  }
}
