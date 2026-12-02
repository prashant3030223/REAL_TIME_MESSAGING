import { formatMessageDateDivider } from "./time.js";

export type MessageClusterPosition = "single" | "first" | "middle" | "last";

export type ChatMessageLayoutInput = {
  type: "in" | "me" | "poll";
  senderId?: string;
  senderName?: string;
  createdAt?: string;
};

export type ChatMessageLayout = {
  dateDivider: string;
  isOutgoing: boolean;
  senderId: string;
  clusterPosition: MessageClusterPosition;
  showSenderName: boolean;
  showSenderAvatar: boolean;
  senderColorIndex: number;
};

const MESSAGE_CLUSTER_WINDOW_MS = 5 * 60 * 1000;

function getTimestamp(message: ChatMessageLayoutInput): number | null {
  if (!message.createdAt) return null;
  const timestamp = Date.parse(message.createdAt);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function isSameLocalDay(left: number, right: number): boolean {
  const leftDate = new Date(left);
  const rightDate = new Date(right);
  return leftDate.getFullYear() === rightDate.getFullYear() &&
    leftDate.getMonth() === rightDate.getMonth() &&
    leftDate.getDate() === rightDate.getDate();
}

function getSenderColorIndex(senderId: string): number {
  let hash = 0;
  for (let index = 0; index < senderId.length; index += 1) {
    hash = (hash * 31 + senderId.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 4;
}

export function selectChatMessageLayout(
  messages: readonly ChatMessageLayoutInput[],
  currentUserId: string | null,
  isGroup: boolean,
  now: Date,
): ChatMessageLayout[] {
  const timestamps = messages.map(getTimestamp);
  const senderIds = messages.map((message, index) => {
    if (message.senderId) return message.senderId;
    if (message.type === "me") return currentUserId || "me";
    return message.senderName || `unknown-${index}`;
  });
  const outgoing = messages.map((message) =>
    message.type === "me" || Boolean(currentUserId && message.senderId === currentUserId)
  );
  const dateDividers: string[] = [];
  let previousDate = "";

  for (const message of messages) {
    const dateDivider = formatMessageDateDivider(message.createdAt, now);
    dateDividers.push(dateDivider && dateDivider !== previousDate ? dateDivider : "");
    if (dateDivider) previousDate = dateDivider;
  }

  const connectedToPrevious = messages.map((message, index) => {
    if (index === 0 || outgoing[index] !== outgoing[index - 1]) return false;
    if (isGroup && senderIds[index] !== senderIds[index - 1]) return false;
    const timestamp = timestamps[index];
    const previousTimestamp = timestamps[index - 1];
    return timestamp !== null &&
      previousTimestamp !== null &&
      timestamp >= previousTimestamp &&
      timestamp - previousTimestamp <= MESSAGE_CLUSTER_WINDOW_MS &&
      isSameLocalDay(timestamp, previousTimestamp);
  });
  const connectedToNext = messages.map((_, index) =>
    index < messages.length - 1 && connectedToPrevious[index + 1]
  );

  return messages.map((_, index) => {
    const hasPrevious = connectedToPrevious[index] ?? false;
    const hasNext = connectedToNext[index] ?? false;
    const clusterPosition: MessageClusterPosition = hasPrevious
      ? hasNext ? "middle" : "last"
      : hasNext ? "first" : "single";
    const isOutgoing = outgoing[index] ?? false;
    const senderId = senderIds[index] ?? `unknown-${index}`;

    return {
      dateDivider: dateDividers[index] ?? "",
      isOutgoing,
      senderId,
      clusterPosition,
      showSenderName: isGroup && !isOutgoing && !hasPrevious,
      showSenderAvatar: isGroup && !isOutgoing && !hasNext,
      senderColorIndex: getSenderColorIndex(senderId),
    };
  });
}
