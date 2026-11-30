export function findLocalConversation<T>(
  localByConversationId: ReadonlyMap<string, T>,
  localByPeerUserId: ReadonlyMap<string, T>,
  conversationId: string,
  peerUserId?: string | null,
): T | undefined {
  return localByConversationId.get(conversationId) ??
    (peerUserId ? localByPeerUserId.get(peerUserId) : undefined);
}
