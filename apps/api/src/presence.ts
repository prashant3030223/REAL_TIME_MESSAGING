import { createClient } from "redis";
import type { AppLogger } from "./logger.js";

const PRESENCE_TTL_SECONDS = 75;

export type RedisPresenceStore = {
  updateClient(userId: string, clientId: string, focusedConversationId: string | null): Promise<void>;
  removeClient(userId: string, clientId: string): Promise<void>;
  isUserFocused(userId: string, conversationId: string): Promise<boolean>;
  close(): Promise<void>;
};

export async function createRedisPresenceStore(
  redisUrl: string | undefined,
  logger: AppLogger,
): Promise<RedisPresenceStore | undefined> {
  if (!redisUrl) return undefined;

  const client = createClient({ url: redisUrl });
  client.on("error", (error: Error) => {
    logger.error({ errorName: error.name }, "Redis presence connection error");
  });
  await client.connect();

  const keyForUser = (userId: string) => `connectsphere:presence:${userId}`;
  return {
    async updateClient(userId, clientId, focusedConversationId) {
      const key = keyForUser(userId);
      await client.hSet(key, clientId, focusedConversationId ?? "");
      await client.expire(key, PRESENCE_TTL_SECONDS);
    },
    async removeClient(userId, clientId) {
      const key = keyForUser(userId);
      await client.hDel(key, clientId);
      if (await client.hLen(key) === 0) await client.del(key);
    },
    async isUserFocused(userId, conversationId) {
      const clients = await client.hGetAll(keyForUser(userId));
      return Object.values(clients).some((focusedId) => focusedId === conversationId);
    },
    async close() {
      if (client.isOpen) await client.quit();
    },
  };
}
