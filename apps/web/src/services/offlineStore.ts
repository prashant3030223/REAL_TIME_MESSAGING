export type QueuedMessage = {
  messageId: string;
  userId: string;
  localChatId: number;
  conversationId?: string;
  peerUserId?: string;
  peerUsername?: string;
  conversationName: string;
  conversationType: "direct" | "group";
  senderName: string;
  senderUsername: string;
  senderAvatar: string;
  text: string;
  createdAt: string;
  pollData?: {
    question: string;
    options: Array<{ id: string; text: string; votes: string[] }>;
    multiple?: boolean;
  };
  linkPreviewDisabled?: boolean;
};

export type StartupSnapshot<T> = {
  userId: string;
  chats: T[];
  lastConversationId: string | null;
  savedAt: number;
};

const DATABASE_NAME = "connect-sphere-offline-v1";
const DATABASE_VERSION = 1;
const SNAPSHOTS_STORE = "snapshots";
const OUTBOX_STORE = "outbox";

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("This browser does not support offline storage."));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(SNAPSHOTS_STORE)) {
        database.createObjectStore(SNAPSHOTS_STORE, { keyPath: "userId" });
      }
      if (!database.objectStoreNames.contains(OUTBOX_STORE)) {
        database.createObjectStore(OUTBOX_STORE, { keyPath: "messageId" });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        databasePromise = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => {
      databasePromise = undefined;
      reject(request.error ?? new Error("Could not open offline storage."));
    };
    request.onblocked = () => {
      databasePromise = undefined;
      reject(new Error("Offline storage is blocked by another open app tab."));
    };
  });
  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Offline storage request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Offline storage transaction failed."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Offline storage transaction was aborted."));
  });
}

export async function saveStartupSnapshot<T>(
  userId: string,
  chats: T[],
  lastConversationId: string | null,
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(SNAPSHOTS_STORE, "readwrite");
  transaction.objectStore(SNAPSHOTS_STORE).put({
    userId,
    chats,
    lastConversationId,
    savedAt: Date.now(),
  } satisfies StartupSnapshot<T>);
  await transactionDone(transaction);
}

export async function loadStartupSnapshot<T>(userId: string): Promise<StartupSnapshot<T> | null> {
  const database = await openDatabase();
  const transaction = database.transaction(SNAPSHOTS_STORE, "readonly");
  const result = await requestResult<StartupSnapshot<T> | undefined>(
    transaction.objectStore(SNAPSHOTS_STORE).get(userId),
  );
  await transactionDone(transaction);
  return result ?? null;
}

export async function enqueueMessage(message: QueuedMessage): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(OUTBOX_STORE, "readwrite");
  transaction.objectStore(OUTBOX_STORE).put(message);
  await transactionDone(transaction);
}

export async function getQueuedMessages(userId: string): Promise<QueuedMessage[]> {
  const database = await openDatabase();
  const transaction = database.transaction(OUTBOX_STORE, "readonly");
  const result = await requestResult<QueuedMessage[]>(transaction.objectStore(OUTBOX_STORE).getAll());
  await transactionDone(transaction);
  return result
    .filter((message) => message.userId === userId)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export async function removeQueuedMessage(messageId: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(OUTBOX_STORE, "readwrite");
  transaction.objectStore(OUTBOX_STORE).delete(messageId);
  await transactionDone(transaction);
}
