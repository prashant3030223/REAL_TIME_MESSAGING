export type MessageListScrollChange = {
  previousMessageCount: number;
  messageCount: number;
  previousLastMessageId?: string;
  lastMessageId?: string;
  isNearBottom: boolean;
};

export function shouldFollowMessageListChange({
  previousMessageCount,
  messageCount,
  previousLastMessageId,
  lastMessageId,
  isNearBottom,
}: MessageListScrollChange): boolean {
  const messageListChanged =
    messageCount !== previousMessageCount || lastMessageId !== previousLastMessageId;
  const olderMessagesPrepended =
    messageCount > previousMessageCount && lastMessageId === previousLastMessageId;

  return isNearBottom && messageListChanged && !olderMessagesPrepended;
}
