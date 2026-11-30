export type ConversationType = "direct" | "group";

export interface IncomingConversationMessage {
  id: string;
  conversationId: string;
  conversationType: ConversationType;
  text: string;
}

interface ConversationMessage {
  id: string;
}

interface ConversationRow<Message extends ConversationMessage> {
  conversationId?: string;
  type: string;
  unlockedType?: string;
  msgs: Message[];
  last: string;
  t: string;
  lastMessageAt?: string;
  u: number;
}

export function updateConversationForIncomingMessage<
  Row extends ConversationRow<Message>,
  Message extends ConversationMessage,
>(
  conversations: Row[],
  event: IncomingConversationMessage,
  message: Message,
  options: {
    currentConversationId?: string;
    isVisible: boolean;
    unreadIncrement: number;
    timestamp: string;
    timestampLabel: string;
  },
): Row[] {
  if (!event.id || !event.conversationId || message.id !== event.id) return conversations;
  const index = conversations.findIndex((conversation) =>
    conversation.conversationId === event.conversationId
  );
  if (index < 0) return conversations;

  const conversation = conversations[index]!;
  const actualType = conversation.type === "group" ||
    (conversation.type === "locked" && conversation.unlockedType === "group")
    ? "group"
    : "direct";
  if (actualType !== event.conversationType || conversation.msgs.some((item) => item.id === event.id)) {
    return conversations;
  }

  const isCurrentConversation = options.isVisible &&
    options.currentConversationId === event.conversationId;
  const updatedConversation = {
    ...conversation,
    last: event.text,
    t: options.timestampLabel,
    lastMessageAt: options.timestamp,
    u: isCurrentConversation
      ? 0
      : conversation.u + options.unreadIncrement,
    msgs: [...conversation.msgs, message],
  };
  return [
    updatedConversation,
    ...conversations.slice(0, index),
    ...conversations.slice(index + 1),
  ];
}
