export type MessageSyncCursor = {
  id: string;
  createdAt: string;
};

export function encodeMessageSyncCursor(cursor: MessageSyncCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify(cursor));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeMessageSyncCursor(value: string): MessageSyncCursor | null {
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (
      parsed &&
      typeof parsed === "object" &&
      "id" in parsed &&
      typeof parsed.id === "string" &&
      "createdAt" in parsed &&
      typeof parsed.createdAt === "string" &&
      Number.isFinite(Date.parse(parsed.createdAt))
    ) {
      return { id: parsed.id, createdAt: parsed.createdAt };
    }
  } catch {
    return null;
  }
  return null;
}

export function getMessageSyncCursor(
  messages: Array<{ id: string; createdAt?: string }>,
  fallbackTimestamp?: string,
): MessageSyncCursor | null {
  const latest = messages
    .filter((message) => message.createdAt && Number.isFinite(Date.parse(message.createdAt)))
    .reduce<typeof messages[number] | null>((current, message) => {
      if (
        !current ||
        Date.parse(message.createdAt ?? "") > Date.parse(current.createdAt ?? "") ||
        (
          Date.parse(message.createdAt ?? "") === Date.parse(current.createdAt ?? "") &&
          message.id.localeCompare(current.id) > 0
        )
      ) {
        return message;
      }
      return current;
    }, null);

  if (latest?.createdAt) {
    return { id: latest.id, createdAt: latest.createdAt };
  }
  if (!fallbackTimestamp || !Number.isFinite(Date.parse(fallbackTimestamp))) return null;
  return {
    id: "00000000-0000-0000-0000-000000000000",
    createdAt: fallbackTimestamp,
  };
}
