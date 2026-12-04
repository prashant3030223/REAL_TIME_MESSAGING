import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { ChevronDown, Clock3, Copy, Download, Eye, MessageCircle, Phone, PhoneOff, Plus, Send, SkipForward, Trash2, Video, Volume2, VolumeX, X } from "lucide-react";
import { soundFx, triggerHaptic } from "./services/soundFx.js";
import { realtime } from "./services/realtime.js";
import { apiFetch as fetch } from "./services/api.js";
import {
  formatCallTimestamp,
  formatConversationTimestamp,
  formatLastSeen,
} from "./services/time.js";
import { selectChatMessageLayout } from "./services/chatMessageLayout.js";
import { shouldFollowMessageListChange } from "./services/messageScroll.js";
import { clearWorkspaceDeepLink, isWorkspaceDeepLink } from "./services/workspaceLinks.js";
import { getLinkPreviews, LinkPreviewCard, renderMessageLinks } from "./components/LinkPreview.js";
import { getBrowserPushStatus } from "./services/pushNotifications.js";
import { hasVisibleNotes } from "./services/notesContent.js";
import { createUuid } from "./services/ids.js";
import {
  STORY_BGS,
  getStoryPhotoFilter,
  normalizeStoryCrop,
} from "./services/storyEditor.js";
import type {
  StoryAudience,
  StoryEditorSlide,
  StorySticker,
  StoryTextLayer,
} from "./services/storyEditor.js";
import { WhatsAppAuth } from "./views/WhatsAppAuth.js";
import type {
  GameInvitation,
  GameZonePlayer,
  TicTacToeGame,
  TicTacToeScore,
} from "./views/GameZone.js";
import { getSafeAvatar, MEMOJI_AVATARS } from "./services/avatars.js";
import {
  ACCENT_COLORS as ACCENTS,
  DEFAULT_ACCENT,
  getAccentColor,
  getAccentId,
  getStoredAccentColor,
} from "./services/accentColors.js";
import { createCompressedProfileAvatar } from "./services/avatarImage.js";
import { DEFAULT_AVATAR_CONFIG } from "./services/avatarConfig.js";
import { storage } from "./services/storage.js";
import { isRemoteReaction } from "./services/reactions.js";
import { restorePollVote, togglePollVote } from "./services/pollVotes.js";
import { updateConversationForIncomingMessage } from "./services/conversationMessages.js";
import { findLocalConversation } from "./services/chatIdentity.js";
import {
  enqueueMessage,
  getQueuedMessages,
  loadStartupSnapshot,
  removeQueuedMessage,
  saveStartupSnapshot,
} from "./services/offlineStore.js";
import {
  decodeMessageSyncCursor,
  encodeMessageSyncCursor,
  getMessageSyncCursor,
} from "./services/messageCursor.js";
import type { AvatarConfig } from "./services/avatarConfig.js";
import type {
  Attachment,
  CallParticipant,
  Conversation,
  ConversationMember,
  GroupPermissions,
  User,
} from "./services/types.js";

const DocumentViewer = React.lazy(() => import("./components/DocumentViewer.js"));
const CallModal = React.lazy(() =>
  import("./components/CallModal.js").then((module) => ({ default: module.CallModal }))
);
const QrModal = React.lazy(() =>
  import("./components/QrModal.js").then((module) => ({ default: module.QrModal }))
);
const PushNotificationSettings = React.lazy(() =>
  import("./components/BrowserPushSettings.js").then((module) => ({ default: module.PushNotificationSettings }))
);
const StoryEditor = React.lazy(() =>
  import("./components/StoryEditor.js").then((module) => ({ default: module.StoryEditor }))
);
const WorkspaceNotesEditor = React.lazy(() => import("./components/WorkspaceNotesEditor.js"));
const GameZone = React.lazy(() =>
  import("./views/GameZone.js").then((module) => ({ default: module.GameZone }))
);
type WorkspaceNotesEditorHandle = import("./components/WorkspaceNotesEditor.js").WorkspaceNotesEditorHandle;

// --- Types ---
export type TabType = "chats" | "calls" | "people" | "spaces" | "workspace" | "games" | "settings";

export interface PollOptionItem {
  id: string;
  text: string;
  votes: string[];
}

export interface PollDataItem {
  question: string;
  options: PollOptionItem[];
  multiple?: boolean;
}

export interface ChatMessage {
  id: string;
  type: "in" | "me" | "poll";
  senderId?: string;
  senderName?: string;
  senderAvatar?: string;
  text: string;
  time: string;
  createdAt?: string;
  status?: "queued" | "sent" | "delivered" | "read";
  reactions?: Record<string, string>;
  replyTo?: string | null;
  starred?: boolean;
  image?: string;
  imageName?: string;
  doc?: { name: string; size: string; dataUrl?: string };
  contact?: { name: string; username: string };
  audioUrl?: string;
  audioName?: string;
  audioDuration?: string;
  attachments?: Attachment[];
  pollData?: PollDataItem;
  linkPreviewDisabled?: boolean;
  isForwarded?: boolean;
  forwardingCaption?: string;
  expiresAt?: number;
  scheduledFor?: number;
  isEdited?: boolean;
  isDeleted?: boolean;
}

type ChatMessageListContext = {
  isTyping: boolean;
  typingLabel: string;
};

function ChatMessageListFooter({ context }: { context: ChatMessageListContext }) {
  return (
    <div className="chat-message-list-footer">
      {context.isTyping && (
        <div className="typing" role="status" aria-label={context.typingLabel}>
          <i />
          <i />
          <i />
        </div>
      )}
      <div className="chat-message-bottom-space" aria-hidden="true" />
    </div>
  );
}

const CHAT_MESSAGE_LIST_COMPONENTS = { Footer: ChatMessageListFooter };

type MessageHistoryPage = {
  messages?: Array<{
    id?: string;
    senderId?: string;
    senderName?: string;
    senderAvatar?: string;
    text?: string;
    timestamp?: string;
    status?: "pending" | "sent" | "delivered" | "read" | "scheduled";
    scheduledFor?: string;
    replyTo?: string | { text?: string };
    image?: string;
    doc?: ChatMessage["doc"];
    audioUrl?: string;
    audioDuration?: string;
    voiceNote?: { audioUrl?: string; durationSec?: number };
    metadata?: { isForwarded?: boolean; forwardingCaption?: string };
    isForwarded?: boolean;
    forwardingCaption?: string;
    pollData?: PollDataItem;
    poll?: { question?: string; options?: PollOptionItem[]; multipleAnswers?: boolean };
    reactions?: Record<string, string[]>;
    linkPreviewDisabled?: boolean;
    isEdited?: boolean;
    isDeleted?: boolean;
    expiresAt?: string;
    attachments?: Array<Attachment & { sizeBytes?: number }>;
  }>;
  hasMore?: boolean;
  nextCursor?: string | null;
};

type DocumentViewerTarget = {
  conversationId: string;
  attachmentId: string;
  url: string;
  fileName: string;
};

function formatFileSize(sizeBytes: number): string {
  if (sizeBytes >= 1024 * 1024) return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  if (sizeBytes >= 1024) return `${Math.round(sizeBytes / 1024)} KB`;
  return `${sizeBytes} B`;
}

function DocumentAttachmentCard({
  doc,
  onPreviewPdf,
}: {
  doc: NonNullable<ChatMessage["doc"]>;
  onPreviewPdf?: (doc: NonNullable<ChatMessage["doc"]>) => void;
}) {
  const contents = (
    <>
      <span style={{ fontSize: 20 }}>📄</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <b style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {doc.name}
        </b>
        <small style={{ opacity: 0.75 }}>{doc.size}</small>
      </div>
      <span style={{ fontSize: 18 }} aria-hidden="true">↗</span>
    </>
  );

  if (doc.dataUrl && doc.name.toLowerCase().endsWith(".pdf") && onPreviewPdf) {
    return (
      <button
        type="button"
        className="m-doc m-doc-button"
        aria-label={`Preview PDF ${doc.name}`}
        onClick={(event) => {
          event.stopPropagation();
          onPreviewPdf(doc);
        }}
      >
        {contents}
      </button>
    );
  }

  return doc.dataUrl ? (
    <a
      className="m-doc"
      href={doc.dataUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open document ${doc.name}`}
      onClick={(event) => event.stopPropagation()}
    >
      {contents}
    </a>
  ) : (
    <div className="m-doc">{contents}</div>
  );
}

export interface ScheduledMessageItem {
  id: string;
  conversationId: number;
  serverConversationId: string;
  chatName: string;
  text: string;
  scheduledTime: number;
  createdAt: number;
}

const SCHEDULE_TIME_OPTIONS = [
  "In 10 seconds",
  "In 30 seconds",
  "In 1 minute",
  "In 5 minutes",
  "Tomorrow at 9:00 AM",
] as const;

export interface ChatItem {
  id: number;
  conversationId?: string;
  peerUserId?: string;
  peerUsername?: string;
  n: string;
  nick?: string;
  avatar?: string;
  c: string;
  i: string;
  on: number;
  last: string;
  t: string;
  lastMessageAt?: string;
  u: number;
  type: "dm" | "group" | "locked";
  stat: string;
  lastSeen?: string;
  pin: string;
  msgs: ChatMessage[];
  blocked?: number;
  mute?: boolean;
  muteUntil?: string;
  accentColorId?: string;
  unlockedType?: "dm" | "group";
  disappearingTimerHours?: number;
  members?: ConversationMember[];
  currentUserRole?: ConversationMember["role"];
  groupPermissions?: GroupPermissions;
  description?: string;
}

function isChatMuted(chat: ChatItem): boolean {
  return Boolean(
    chat.mute &&
    (!chat.muteUntil || Date.parse(chat.muteUntil) > Date.now())
  );
}

const ConversationListRow = React.memo(function ConversationListRow({
  chat,
  selected,
  online,
  typing,
  onSelect,
}: {
  chat: ChatItem;
  selected: boolean;
  online: boolean;
  typing: boolean;
  onSelect: (chat: ChatItem) => void;
}) {
  return (
    <button
      className={`row ${selected ? "on" : ""}`}
      onClick={() => onSelect(chat)}
    >
      <div className="av" style={{ background: chat.avatar ? "transparent" : chat.c }}>
        {chat.avatar ? <img className="nav-profile-photo" src={getSafeAvatar(chat.avatar, chat.n)} alt="" /> : chat.i}
        {online ? <span className="dot" /> : null}
      </div>
      <div className="rb">
        <div className="rt">
          <b className={`rn ${chat.u ? "bold" : ""}`}>{chat.nick || chat.n}</b>
          <small>{chat.t}</small>
        </div>
        <div className={`sub ${chat.type !== "locked" && chat.u ? "bold" : ""}`}>
          {chat.type === "locked" && "🔒 "}
          <span className={`ell ${chat.type !== "locked" && typing ? "typing-preview" : ""}`}>
            {chat.type === "locked" ? "Locked chat" : chat.blocked ? "Blocked" : typing ? "typing…" : chat.last}
          </span>
        </div>
      </div>
      {chat.mute && <span className="mu" aria-label="Muted">🔕</span>}
      {chat.type !== "locked" && chat.u > 0 && !isChatMuted(chat) && (
        <span className="unread">{chat.u}</span>
      )}
    </button>
  );
});

const DEFAULT_GROUP_PERMISSIONS: GroupPermissions = {
  sendMessages: "everyone",
  sendMedia: "everyone",
  addMembers: "admins",
  editGroupInfo: "admins",
  pinMessages: "everyone",
  createPolls: "everyone",
};

const GROUP_PERMISSION_SETTINGS: Array<{ key: keyof GroupPermissions; label: string }> = [
  { key: "sendMessages", label: "Send messages" },
  { key: "sendMedia", label: "Send media" },
  { key: "addMembers", label: "Add members" },
  { key: "editGroupInfo", label: "Edit group info" },
  { key: "pinMessages", label: "Pin messages" },
  { key: "createPolls", label: "Create polls" },
];

export interface StoryViewerActivity {
  id?: string;
  name: string;
  username?: string;
  avatar?: string;
  avatarGradient?: string;
  time: string;
  reaction?: string;
  replyText?: string;
}

export interface StorySlide extends Omit<StoryEditorSlide, "id" | "textLayers" | "stickers"> {
  id?: string;
  audience?: StoryAudience;
  textLayers?: StoryTextLayer[];
  stickers?: StorySticker[];
  ago: string;
  viewers?: StoryViewerActivity[];
}

export interface StoryUser {
  n: string;
  userId?: string;
  username?: string;
  avatar?: string;
  me?: boolean;
  seen?: boolean;
  sl: StorySlide[];
}

function normalizeStoryOwner(value?: string | null): string {
  return value?.trim().toLowerCase().replace(/^@/, "") ?? "";
}

function getStoryPlaybackUrl(
  slide: StorySlide | undefined,
  playbackUrls: Record<string, string>,
): string | undefined {
  return slide?.id ? playbackUrls[slide.id] ?? slide.video : slide?.video;
}

export interface CallItem {
  id?: string;
  callId?: string;
  peerUserId?: string;
  conversationId?: string;
  name: string;
  dir: "in" | "out";
  status?: "completed" | "missed" | "declined";
  type: "voice" | "video";
  time: string;
  duration?: string;
}

type CallRecordResponse = {
  id: string;
  callId: string | null;
  peerName: string;
  peerUserId: string | null;
  conversationId: string | null;
  type: "voice" | "video";
  direction: "incoming" | "outgoing";
  status: "completed" | "missed" | "declined";
  durationSeconds: number;
  createdAt: string;
};

type CallRecordInput = {
  callId: string;
  peerName: string;
  peerUserId?: string;
  conversationId?: string;
  initiatorUserId?: string;
  type: "voice" | "video";
  direction: "incoming" | "outgoing";
  status: "completed" | "missed" | "declined";
  durationSeconds: number;
};

function mapCallRecordToItem(call: CallRecordResponse): CallItem {
  const minutes = Math.floor(call.durationSeconds / 60);
  const seconds = call.durationSeconds % 60;
  return {
    id: call.id,
    ...(call.callId ? { callId: call.callId } : {}),
    ...(call.peerUserId ? { peerUserId: call.peerUserId } : {}),
    ...(call.conversationId ? { conversationId: call.conversationId } : {}),
    name: call.peerName,
    dir: call.direction === "incoming" ? "in" : "out",
    status: call.status,
    type: call.type,
    time: formatCallTimestamp(call.createdAt),
    ...(call.durationSeconds > 0
      ? { duration: `${minutes}:${String(seconds).padStart(2, "0")}` }
      : {}),
  };
}

const DISAPPEARING_TIMER_CHOICES = [
  { label: "Off", hours: 0 },
  { label: "1 hour", hours: 1 },
  { label: "24 hours", hours: 24 },
  { label: "7 days", hours: 168 },
  { label: "30 days", hours: 720 },
] as const;

function formatDisappearingTimerBadge(hours = 0): string {
  if (hours <= 0) return "Off";
  if (hours === 168) return "7d";
  if (hours === 720) return "30d";
  return `${hours}h`;
}

export interface StickyCard {
  id: number;
  x: number;
  y: number;
  text: string;
  bg: string;
}

export interface FloatingStoryEmoji {
  id: number;
  emoji: string;
  xStart: number;
  xMid: number;
  xEnd: number;
  xFar: number;
  rotStart: number;
  rotMid: number;
  rotEnd: number;
  rotFar: number;
  leftPercent: number;
  delay: number;
}

// --- Constants & Gradients ---
const GRADIENTS = [
  "linear-gradient(135deg,#e0a53a,#c27a1a)",
  "linear-gradient(135deg,#5b6cf0,#8a6cf0)",
  "linear-gradient(135deg,#12a67a,#0b7d5c)",
  "linear-gradient(135deg,#ef5a5a,#b83a6a)",
];

const AVATAR_GRADIENTS = [
  "#4aa3f0,#2b5db8",
  "#a78bfa,#6d3fd1",
  "#e08ae8,#a23fc0",
  "#d9dde3,#7b8794",
  "#f0c36a,#b8742a",
  "#7cc7f0,#3a86c8",
  "#f0a65a,#c0612a",
  "#f08a9c,#b8324f",
  "#c9a27a,#7a5230",
  "#8f9cf0,#4a4fc0",
  "#f3d36a,#c8892a",
  "#e0a066,#a8602a",
  "#7fd8a0,#2f8a58",
  "#c9a0f0,#8a3fc8",
];

const STATUS_LIST: [string, string][] = [
  ["Available", "#34c98b"],
  ["Busy", "#ef5a5a"],
  ["Away", "#e0a53a"],
];

function getNow(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function addMinutes(t: string, n: number): string {
  const parts = t.split(":").map(Number);
  let h = parts[0] ?? 0;
  let m = (parts[1] ?? 0) + n;
  h = (h + Math.floor(m / 60)) % 24;
  m = m % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// LocalStorage Helper
function getStored<T>(key: string, defaultVal: T): T {
  try {
    const item = localStorage.getItem(key);
    return item ? (JSON.parse(item) as T) : defaultVal;
  } catch {
    return defaultVal;
  }
}

function getStoredPaneWidth(key: string, defaultWidth: number, minWidth: number, maxWidth: number): number {
  const width = getStored<unknown>(key, defaultWidth);
  return typeof width === "number" && Number.isFinite(width)
    ? Math.round(Math.min(maxWidth, Math.max(minWidth, width)))
    : defaultWidth;
}

function getStoredAccent(): string {
  return getStoredAccentColor(getStored<string | null>("cs_accent", null));
}

function getCleanStored<T>(key: string, isMock: (item: any) => boolean, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const filtered = parsed.filter((item) => !isMock(item));
      if (filtered.length !== parsed.length) {
        localStorage.setItem(key, JSON.stringify(filtered));
      }
      return filtered as unknown as T;
    }
    return parsed;
  } catch {
    return fallback;
  }
}

const LEGACY_MOCK_NAMES = new Set([
  "king",
  "ajaja",
  "mr don",
  "guest user",
  "dev team",
  "campus guild",
]);

function isLegacyMockName(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  return LEGACY_MOCK_NAMES.has(normalized);
}

function getOnlineGroupMemberCount(members: ConversationMember[] | undefined, onlineUsers: Set<string>): number {
  return (members ?? []).filter((member) =>
    onlineUsers.has(member.id.toLowerCase().trim()) ||
    onlineUsers.has(member.name.toLowerCase().trim())
  ).length;
}

function formatGroupOnlineCount(count: number): string {
  return `${count} online`;
}

function normalizePollData(value: unknown): PollDataItem | undefined {
  if (!value || typeof value !== "object") return undefined;
  const poll = value as Record<string, unknown>;
  if (typeof poll["question"] !== "string" || !Array.isArray(poll["options"])) return undefined;

  const options = poll["options"].filter((option): option is PollOptionItem =>
    Boolean(
      option &&
      typeof option === "object" &&
      "id" in option &&
      typeof option.id === "string" &&
      "text" in option &&
      typeof option.text === "string" &&
      "votes" in option &&
      Array.isArray(option.votes) &&
      option.votes.every((vote) => typeof vote === "string")
    )
  );
  if (options.length < 2 || options.length !== poll["options"].length) return undefined;

  const multiple = typeof poll["multipleAnswers"] === "boolean"
    ? poll["multipleAnswers"]
    : typeof poll["multiple"] === "boolean"
      ? poll["multiple"]
      : undefined;
  return {
    question: poll["question"],
    options,
    ...(multiple === undefined ? {} : { multiple }),
  };
}

function mapHistoryMessage(
  message: NonNullable<MessageHistoryPage["messages"]>[number],
  currentUserId: string,
): ChatMessage | null {
  if (typeof message.id !== "string" || message.status === "scheduled") return null;
  const timestamp = message.timestamp ? new Date(message.timestamp) : new Date();
  const attachment = message.attachments?.[0];
  const replyTo = typeof message.replyTo === "string"
    ? message.replyTo
    : message.replyTo?.text ?? null;
  const reactions = Object.fromEntries(
    Object.entries(message.reactions ?? {}).flatMap(([emoji, userIds]) =>
      userIds
        .filter((userId): userId is string => typeof userId === "string")
        .map((userId) => [userId === currentUserId ? "me" : userId, emoji])
    )
  );
  const status: ChatMessage["status"] = message.status === "delivered" || message.status === "read"
    ? message.status
    : message.status === "pending"
      ? "queued"
      : "sent";
  const pollData = normalizePollData(message.pollData ?? message.poll);
  return {
    id: message.id,
    type: pollData ? "poll" : message.senderId === currentUserId ? "me" : "in",
    ...(message.senderId ? { senderId: message.senderId } : {}),
    ...(message.senderName ? { senderName: message.senderName } : {}),
    ...(message.senderAvatar ? { senderAvatar: message.senderAvatar } : {}),
    text: message.text ?? "",
    time: Number.isNaN(timestamp.getTime())
      ? getNow()
      : `${String(timestamp.getHours()).padStart(2, "0")}:${String(timestamp.getMinutes()).padStart(2, "0")}`,
    ...(message.timestamp && !Number.isNaN(timestamp.getTime())
      ? { createdAt: timestamp.toISOString() }
      : {}),
    status,
    replyTo,
    attachments: message.attachments,
    image: message.image || (attachment?.type === "image" ? attachment.url : undefined),
    imageName: attachment?.type === "image" ? attachment.name : undefined,
    doc: message.doc || (attachment?.type === "file" && attachment.url
      ? {
          name: attachment.name || "File",
          size: attachment.size || (
            typeof attachment.sizeBytes === "number" ? formatFileSize(attachment.sizeBytes) : ""
          ),
          dataUrl: attachment.url,
        }
      : undefined),
    audioUrl: message.audioUrl || message.voiceNote?.audioUrl ||
      (attachment?.type === "audio" ? attachment.url : undefined),
    audioName: attachment?.type === "audio" ? attachment.name : undefined,
    audioDuration: message.audioDuration || (
      message.voiceNote?.durationSec !== undefined ? `${message.voiceNote.durationSec}s` : undefined
    ),
    pollData,
    linkPreviewDisabled: message.linkPreviewDisabled,
    isForwarded: message.isForwarded === true || message.metadata?.isForwarded === true,
    forwardingCaption: message.forwardingCaption ?? message.metadata?.forwardingCaption,
    ...(Object.keys(reactions).length > 0 ? { reactions } : {}),
    isEdited: message.isEdited,
    isDeleted: message.isDeleted,
    expiresAt: message.expiresAt ? Date.parse(message.expiresAt) : undefined,
  };
}

function setStored<T>(key: string, val: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {}
}

export interface PlatformUser {
  id?: string;
  displayName: string;
  username: string;
  email?: string;
  avatar?: string;
  bio?: string;
  statusText?: string;
}

interface WorkspaceMember {
  id: string;
  role: "owner" | "member";
  displayName: string;
  username: string;
  avatar?: string | null;
}

interface WorkspaceSeed {
  notes: string;
  tasks: [string, boolean][];
  stickyCards: StickyCard[];
  whiteboardSnapshot: string | null;
}

type ActiveCallState = {
  callId: string;
  name: string;
  type: "voice" | "video";
  status: "ringing" | "connected";
  duration: number;
  isInitiator: boolean;
  ownerUserId: string;
  peerUserId?: string;
  conversationId?: string;
  initiatorUserId?: string;
  peerAvatar?: string;
  resumePending?: boolean;
};

type StoredActiveCallSession = {
  activeCall: ActiveCallState;
  callParticipants: CallParticipant[];
};

function isCallParticipant(value: unknown): value is CallParticipant {
  if (!value || typeof value !== "object") return false;
  const participant = value as Record<string, unknown>;
  return typeof participant.id === "string" &&
    typeof participant.displayName === "string" &&
    typeof participant.avatar === "string";
}

function readActiveCallSession(): StoredActiveCallSession | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.sessionStorage.getItem("cs_active_call_session");
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const session = parsed as Record<string, unknown>;
    const call = session.activeCall;
    if (!call || typeof call !== "object") return null;
    const savedCall = call as Record<string, unknown>;
    if (
      typeof savedCall.callId !== "string" ||
      typeof savedCall.name !== "string" ||
      (savedCall.type !== "voice" && savedCall.type !== "video") ||
      (savedCall.status !== "ringing" && savedCall.status !== "connected") ||
      typeof savedCall.duration !== "number" ||
      !Number.isFinite(savedCall.duration) ||
      typeof savedCall.isInitiator !== "boolean" ||
      typeof savedCall.ownerUserId !== "string"
    ) {
      return null;
    }

    const activeCall: ActiveCallState = {
      callId: savedCall.callId,
      name: savedCall.name,
      type: savedCall.type,
      status: savedCall.status,
      duration: Math.max(0, Math.floor(savedCall.duration)),
      isInitiator: savedCall.isInitiator,
      ownerUserId: savedCall.ownerUserId,
      resumePending: true,
      ...(typeof savedCall.peerUserId === "string" ? { peerUserId: savedCall.peerUserId } : {}),
      ...(typeof savedCall.conversationId === "string" ? { conversationId: savedCall.conversationId } : {}),
      ...(typeof savedCall.initiatorUserId === "string" ? { initiatorUserId: savedCall.initiatorUserId } : {}),
      ...(typeof savedCall.peerAvatar === "string" ? { peerAvatar: savedCall.peerAvatar } : {}),
    };
    const callParticipants = Array.isArray(session.callParticipants)
      ? session.callParticipants.filter(isCallParticipant)
      : [];
    return { activeCall, callParticipants };
  } catch (error) {
    console.warn("Could not restore the active call session.", error);
    return null;
  }
}

export function App() {
  const queryClient = useQueryClient();
  // Navigation & View
  const [activeTab, setActiveTabState] = useState<TabType>(() => {
    if (
      typeof window !== "undefined" &&
      isWorkspaceDeepLink(window.location.search, window.location.hash)
    ) {
      return "workspace";
    }
    return storage.getActiveTab();
  });
  const setActiveTab = useCallback((tab: TabType) => {
    if (tab !== "workspace" && typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (clearWorkspaceDeepLink(url)) {
        window.history.replaceState(
          window.history.state,
          "",
          `${url.pathname}${url.search}${url.hash}`,
        );
      }
    }
    setActiveTabState(tab);
  }, []);
  useEffect(() => {
    storage.saveActiveTab(activeTab);
  }, [activeTab]);
  const [infoOpen, setInfoOpen] = useState(false);
  const [showAllSharedItems, setShowAllSharedItems] = useState(false);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"profile" | "appear" | "sec" | "acc">("profile");
  const [settingsDetailOpen, setSettingsDetailOpen] = useState(false);

  const nativeBackState = useRef({ activeTab, infoOpen, mobileChatOpen, settingsDetailOpen });
  nativeBackState.current = { activeTab, infoOpen, mobileChatOpen, settingsDetailOpen };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let active = true;
    let removeListener: (() => void) | undefined;
    void CapacitorApp.addListener("backButton", ({ canGoBack }) => {
      const state = nativeBackState.current;
      if (state.infoOpen) {
        setInfoOpen(false);
      } else if (state.settingsDetailOpen) {
        setSettingsDetailOpen(false);
      } else if (state.mobileChatOpen) {
        setMobileChatOpen(false);
      } else if (state.activeTab !== "chats") {
        setActiveTab("chats");
      } else if (canGoBack) {
        window.history.back();
      } else {
        void CapacitorApp.exitApp();
      }
    }).then((listener) => {
      if (active) {
        removeListener = () => void listener.remove();
      } else {
        void listener.remove();
      }
    }).catch((error: unknown) => {
      console.error("Could not register the native back-button handler:", error);
    });

    return () => {
      active = false;
      removeListener?.();
    };
  }, []);

  // Filter & Search
  const [chatFilter, setChatFilter] = useState<"all" | "unread" | "groups" | "locked">("all");
  const [searchQuery, setSearchQuery] = useState("");

  // People sub-tab & Search
  const [peopleSubTab, setPeopleSubTab] = useState<"connections" | "spaces" | "blocked">("connections");
  const [peopleSearch, setPeopleSearch] = useState("");

  // Toast
  const [toastText, setToastText] = useState("");
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [appUpdateAvailable, setAppUpdateAvailable] = useState(false);

  useEffect(() => {
    const showUpdate = () => setAppUpdateAvailable(true);
    window.addEventListener("connectsphere:update-available", showUpdate);
    return () => window.removeEventListener("connectsphere:update-available", showUpdate);
  }, []);

  const showToast = useCallback((text: string) => {
    setToastText(text);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = setTimeout(() => {
      setToastText("");
    }, 2200);
  }, []);

  // Theme & Appearance State with persistence
  const [currentTheme, setCurrentTheme] = useState<"light" | "dark" | "system">(() =>
    getStored("cs_theme", "dark")
  );
  const [chatListPaneWidth, setChatListPaneWidth] = useState(() =>
    getStoredPaneWidth("cs_chat_list_width", 330, 260, 520)
  );
  const [chatInfoPaneWidth, setChatInfoPaneWidth] = useState(() =>
    getStoredPaneWidth("cs_chat_info_width", 290, 240, 460)
  );
  const paneResizeRef = useRef<{
    pane: "list" | "info";
    startX: number;
    startWidth: number;
  } | null>(null);
  const [accentColor, setAccentColor] = useState(getStoredAccent);
  const [wallpaper, setWallpaper] = useState<"aurora" | "mesh" | "plain">(() =>
    getStored("cs_wallpaper", "mesh")
  );
  const [highContrast, setHighContrast] = useState(() => getStored("cs_hc", false));
  const [reducedMotion, setReducedMotion] = useState(() => getStored("cs_rm", false));
  const [tts, setTts] = useState(() => getStored("cs_tts", false));
  const [captions, setCaptions] = useState(() => getStored("cs_captions", false));

  useEffect(() => {
    setStored("cs_chat_list_width", chatListPaneWidth);
  }, [chatListPaneWidth]);

  useEffect(() => {
    setStored("cs_chat_info_width", chatInfoPaneWidth);
  }, [chatInfoPaneWidth]);

  const setPaneWidth = (pane: "list" | "info", width: number) => {
    const minWidth = pane === "list" ? 260 : 240;
    const maxWidth = pane === "list" ? 520 : 460;
    const boundedWidth = Math.round(Math.min(maxWidth, Math.max(minWidth, width)));
    if (pane === "list") setChatListPaneWidth(boundedWidth);
    else setChatInfoPaneWidth(boundedWidth);
  };

  const startPaneResize = (pane: "list" | "info", event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || window.innerWidth <= 820 || (pane === "info" && window.innerWidth <= 1180)) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    paneResizeRef.current = {
      pane,
      startX: event.clientX,
      startWidth: pane === "list" ? chatListPaneWidth : chatInfoPaneWidth,
    };
  };

  const movePaneResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const resize = paneResizeRef.current;
    if (!resize) return;
    const delta = event.clientX - resize.startX;
    setPaneWidth(resize.pane, resize.startWidth + (resize.pane === "list" ? delta : -delta));
  };

  const stopPaneResize = () => {
    paneResizeRef.current = null;
  };

  const handlePaneResizeKeyDown = (
    pane: "list" | "info",
    event: React.KeyboardEvent<HTMLDivElement>
  ) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const paneDirection = pane === "list" ? direction : -direction;
    const width = pane === "list" ? chatListPaneWidth : chatInfoPaneWidth;
    setPaneWidth(pane, width + paneDirection * 16);
  };

  const [appPin, setAppPin] = useState(false);
  const [legacyAppPin, setLegacyAppPin] = useState(() => {
    try {
      const savedPin = localStorage.getItem("cs_pin") || "";
      localStorage.removeItem("cs_pin");
      return savedPin;
    } catch (error) {
      console.error("Could not clear the legacy local PIN.", error);
      return "";
    }
  });
  const [isAppLocked, setIsAppLocked] = useState(false);
  const [pinEntry, setPinEntry] = useState("");
  const [pinError, setPinError] = useState(false);

  // User Profile
  const [userProfile, setUserProfile] = useState<{
    name: string;
    user: string;
    username: string;
    email: string;
    statusIndex: number;
    avatarIndex: number;
    avatar: string;
    avatarConfig: AvatarConfig;
  }>(() => {
    const storedProfile = getStored("cs_profile", {
      name: "",
      user: "",
      username: "",
      email: "",
      statusIndex: 0,
      avatarIndex: 0,
      avatar: "",
      avatarConfig: DEFAULT_AVATAR_CONFIG,
    });
    const userStr = storedProfile.user || (storedProfile.username ? `@${storedProfile.username}` : "");
    return {
      ...storedProfile,
      user: userStr,
      username: (storedProfile.username || userStr).replace(/^@/, ""),
      avatar: storedProfile.avatar || "",
      avatarConfig: storedProfile.avatarConfig || DEFAULT_AVATAR_CONFIG,
    };
  });
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const [isSavingAvatar, setIsSavingAvatar] = useState(false);
  const [avatarUploadError, setAvatarUploadError] = useState<string | null>(null);
  const [profileAvatarPickerOpen, setProfileAvatarPickerOpen] = useState(false);
  useEffect(() => {
    if (!settingsDetailOpen || settingsSection !== "profile") {
      setProfileAvatarPickerOpen(false);
    }
  }, [settingsDetailOpen, settingsSection]);

  // Authentication State
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isAuthChecking, setIsAuthChecking] = useState(true);
  const [authMode, setAuthMode] = useState<"signin" | "signup">("signin");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authFullName, setAuthFullName] = useState("");
  const [authUsername, setAuthUsername] = useState("");
  const [authShowPassword, setAuthShowPassword] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [serverAppPinGrant, setServerAppPinGrant] = useState<{
    userId: string;
    expiresAt: number;
  } | null>(null);

  useEffect(() => {
    if (!isLoggedIn) {
      setAppPin(false);
      setLegacyAppPin("");
      setServerAppPinGrant(null);
      return;
    }

    let cancelled = false;
    void fetch("/api/auth/app-pin")
      .then(async (response) => {
        const result = await response.json() as {
          userId?: string;
          hasPin?: boolean;
          expiresAt?: string;
          error?: { message?: string };
        };
        if (!response.ok) throw new Error(result.error?.message || "Could not load app lock settings.");
        if (cancelled) return;
        const grantExpiresAt = typeof result.expiresAt === "string" ? Date.parse(result.expiresAt) : NaN;
        setServerAppPinGrant(
          result.userId && Number.isFinite(grantExpiresAt) && grantExpiresAt > Date.now()
            ? { userId: result.userId, expiresAt: grantExpiresAt }
            : null,
        );
        if (result.hasPin) {
          setAppPin(true);
          return;
        }
        if (/^\d{4}$/.test(legacyAppPin) && legacyAppPin !== "1234") {
          const migrateResponse = await fetch("/api/auth/app-pin", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ newPin: legacyAppPin }),
          });
          const migrated = await migrateResponse.json() as { error?: { message?: string } };
          if (!migrateResponse.ok) {
            throw new Error(migrated.error?.message || "Could not securely migrate the saved app PIN.");
          }
          if (cancelled) return;
          setAppPin(true);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error("Could not load secure app PIN settings:", error);
          showToast(error instanceof Error ? error.message : "Could not load app lock settings.");
        }
      })
      .finally(() => {
        if (!cancelled) setLegacyAppPin("");
      });

    return () => {
      cancelled = true;
    };
  }, [isLoggedIn, showToast]);

  // Edit Username Modal & Live Check State
  const [editUsernameModalOpen, setEditUsernameModalOpen] = useState(false);
  const [newUsernameInput, setNewUsernameInput] = useState("");
  const [usernameCheckStatus, setUsernameCheckStatus] = useState<"idle" | "checking" | "available" | "unavailable">("idle");
  const [usernameCheckMessage, setUsernameCheckMessage] = useState("");

  // Signup Username Live Check State
  const [signupUserCheckStatus, setSignupUserCheckStatus] = useState<"idle" | "checking" | "available" | "unavailable">("idle");
  const [signupUserCheckMessage, setSignupUserCheckMessage] = useState("");

  const handleDeleteAccount = async (confirmation: string) => {
    if (confirmation !== "DELETE") {
      showToast("Type DELETE exactly to confirm account removal.");
      return;
    }
    setIsDeletingAccount(true);
    showToast("Deleting your account…");
    try {
      const response = await fetch("/api/auth/account", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation }),
      });
      if (!response.ok) {
        const result = await response.json() as { error?: { message?: string }; message?: string };
        if (response.status === 401) {
          setIsLoggedIn(false);
          throw new Error("Your session expired. You have been signed out. Sign in again, then retry account deletion.");
        }
        throw new Error(result.error?.message || result.message || "Could not delete your account.");
      }

      setIsLoggedIn(false);
      try {
        Object.keys(localStorage)
          .filter((key) => key.startsWith("cs_"))
          .forEach((key) => localStorage.removeItem(key));
        window.location.reload();
      } catch {
        showToast("Account deleted. Reload this page to finish clearing local data.");
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not delete your account.");
    } finally {
      setIsDeletingAccount(false);
    }
  };

  const verifyAccountDeletionOtp = async (otp: string) => {
    try {
      const response = await fetch("/api/auth/account/delete-otp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otp: otp.trim() }),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not verify the deletion code.");

      setDialogState({
        open: true,
        title: "Confirm permanent deletion",
        description: "This permanently removes your account and data. Type DELETE to confirm.",
        inputPlaceholder: "Type DELETE",
        okLabel: "Delete permanently",
        isDanger: true,
        onOk: (confirmation) => void handleDeleteAccount(confirmation.trim()),
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not verify the deletion code.");
    }
  };

  const beginAccountDeletion = async () => {
    try {
      const response = await fetch("/api/auth/account/delete-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not send an account deletion code.");

      setDialogState({
        open: true,
        title: "Verify account deletion",
        description: "A one-time code was sent to your registered phone. Enter it to continue.",
        inputPlaceholder: "6-digit code",
        inputType: "password",
        okLabel: "Verify code",
        onOk: (otp) => void verifyAccountDeletionOtp(otp),
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not start account deletion.");
    }
  };

  const handleSignOut = async () => {
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as {
          error?: { message?: string };
          message?: string;
        };
        throw new Error(
          result.error?.message || result.message || "Could not sign out. Please try again."
        );
      }
    } catch (error) {
      console.error("Could not sign out:", error);
      showToast(error instanceof Error ? error.message : "Could not sign out. Please try again.");
      return;
    }

    setIsLoggedIn(false);
    setCurrentUserId(null);
    setUserProfile((previous) => ({
      ...previous,
      name: "",
      user: "",
      username: "",
      email: "",
      avatar: "",
      avatarConfig: DEFAULT_AVATAR_CONFIG,
    }));
    showToast("Signed out successfully");
    soundFx.playReaction();
    triggerHaptic([20, 40]);
  };

  const handleSignIn = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!authEmail.trim() || !authPassword.trim()) {
      showToast("Please enter email and password");
      return;
    }
    setAuthLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: authEmail.trim(), password: authPassword.trim() }),
      });
      const data = await res.json() as {
        user?: { displayName?: string; username?: string; email?: string; avatar?: string };
        error?: { message?: string };
      };
      if (!res.ok || !data.user) {
        throw new Error(data.error?.message || "Could not sign in. Check your credentials and try again.");
      }
      setUserProfile((prev) => {
        const uName = data.user?.username ? data.user.username.replace("@", "") : prev.username;
        return {
          ...prev,
          name: data.user?.displayName || data.user?.username || prev.name,
          user: uName ? `@${uName}` : prev.user,
          username: uName,
          email: data.user?.email || prev.email,
          avatar: data.user?.avatar || prev.avatar,
        };
      });
      setCurrentUserId(null);
      setIsLoggedIn(true);
      showToast("Welcome back to ConnectSphere!");
      soundFx.playSent();
      triggerHaptic(15);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not sign in.");
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignUp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!authEmail.trim() || !authPassword.trim() || !authFullName.trim()) {
      showToast("Please fill in all required fields");
      return;
    }
    if (signupUserCheckStatus === "unavailable") {
      showToast(signupUserCheckMessage || "Please choose an available username");
      return;
    }
    setAuthLoading(true);
    const cleanUser = authUsername.trim() || authFullName.trim().toLowerCase().replace(/\s+/g, "_");
    try {
      const regRes = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: authEmail.trim(),
          password: authPassword.trim(),
          displayName: authFullName.trim(),
          username: cleanUser.replace("@", ""),
        }),
      });
      if (!regRes.ok) {
        const err = await regRes.json() as { error?: { message?: string }; message?: string };
        throw new Error(err.error?.message || err.message || "Failed to create account. Username might be taken.");
      }
      setUserProfile((prev) => {
        const uName = cleanUser.replace("@", "");
        return {
          ...prev,
          name: authFullName.trim(),
          user: `@${uName}`,
          username: uName,
          email: authEmail.trim(),
        };
      });
      setIsLoggedIn(true);

      // Apply required default appearance for new users: Dark Theme, Pink Accent (#e0527a), Mesh Wallpaper
      setCurrentTheme("dark");
      setAccentColor(DEFAULT_ACCENT);
      setWallpaper("mesh");
      setStored("cs_theme", "dark");
      setStored("cs_accent", DEFAULT_ACCENT);
      setStored("cs_wallpaper", "mesh");
      document.documentElement.dataset.theme = "dark";
      document.documentElement.style.setProperty("--acc", DEFAULT_ACCENT);
      document.documentElement.style.setProperty("--out", DEFAULT_ACCENT);
      document.documentElement.style.setProperty(
        "--acc2",
        `color-mix(in srgb, ${DEFAULT_ACCENT} 75%, #000)`
      );
      document.body.dataset.wp = "mesh";

      showToast("Account created! Welcome to ConnectSphere.");
      soundFx.playSent();
      triggerHaptic(15);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to create account.");
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSaveUsername = async () => {
    const clean = newUsernameInput.trim().toLowerCase().replace(/^@/, "");
    const currentClean = userProfile.user.trim().toLowerCase().replace(/^@/, "");
    if (!clean || usernameCheckStatus === "unavailable" || usernameCheckStatus === "checking") return;

    if (clean === currentClean) {
      setEditUsernameModalOpen(false);
      return;
    }

    try {
      const res = await fetch("/api/auth/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: clean }),
      });
      if (!res.ok) {
        const errData = await res.json() as { error?: { message?: string }; message?: string };
        throw new Error(errData.error?.message || errData.message || "Failed to update username.");
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Failed to update username.");
      return;
    }

    const updatedUser = `@${clean}`;
    setUserProfile((prev) => ({ ...prev, user: updatedUser, username: clean }));
    setPlatformUsers((prev) =>
      prev.map((u) =>
        u.username.toLowerCase() === currentClean ? { ...u, username: clean } : u
      )
    );
    realtime.send("profile:update", {
      name: userProfile.name,
      username: clean,
    });
    setEditUsernameModalOpen(false);
    showToast(`Username updated to ${updatedUser}`);
    soundFx.playSent();
  };

  const persistProfileAvatar = async (avatar: string, avatarIndex?: number, avatarConfig?: AvatarConfig) => {
    const response = await fetch("/api/auth/profile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ avatar, ...(avatarConfig ? { avatarConfig } : {}) }),
    });
    const result = await response.json() as {
      user?: { avatar?: string; avatarConfig?: AvatarConfig };
      error?: { message?: string };
      message?: string;
    };
    if (!response.ok) {
      throw new Error(result.error?.message || result.message || "Could not save your avatar.");
    }
    const savedAvatar = result.user?.avatar;
    if (typeof savedAvatar !== "string" || !savedAvatar) {
      throw new Error("The server did not confirm the saved avatar.");
    }

    setUserProfile((previous) => ({
      ...previous,
      avatar: savedAvatar,
      avatarConfig: result.user?.avatarConfig || avatarConfig || previous.avatarConfig,
      ...(avatarIndex === undefined ? {} : { avatarIndex }),
    }));
    setPlatformUsers((previous) => previous.map((user) =>
      user.id === currentUserId ? { ...user, avatar: savedAvatar } : user
    ));
    setChats((previous) => previous.map((chat) =>
      chat.peerUserId === currentUserId ? { ...chat, avatar: savedAvatar } : chat
    ));
    realtime.send("profile:update", { avatar: savedAvatar });
  };

  const handleCustomAvatarUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;

    setIsSavingAvatar(true);
    setAvatarUploadError(null);
    try {
      const avatar = await createCompressedProfileAvatar(file);
      await persistProfileAvatar(avatar);
      setProfileAvatarPickerOpen(false);
      showToast("Custom avatar uploaded and saved.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not upload your avatar.";
      setAvatarUploadError(message);
      showToast(message);
    } finally {
      setIsSavingAvatar(false);
    }
  };

  const handlePresetAvatarSelect = async (index: number) => {
    setIsSavingAvatar(true);
    setAvatarUploadError(null);
    try {
      const avatar = MEMOJI_AVATARS[index];
      if (!avatar) throw new Error("That avatar is no longer available.");
      await persistProfileAvatar(avatar.url, index);
      setProfileAvatarPickerOpen(false);
      showToast("Avatar updated.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not update your avatar.";
      setAvatarUploadError(message);
      showToast(message);
    } finally {
      setIsSavingAvatar(false);
    }
  };

  // Real-time online presence state (set of lowercase online names & usernames)
  const [onlineUsersSet, setOnlineUsersSet] = useState<Set<string>>(new Set());
  const [lastSeenClock, setLastSeenClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setLastSeenClock(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const now = new Date(lastSeenClock);
    setChats((previous) => previous.map((chat) => {
      if (!chat.lastMessageAt) return chat;
      const timestamp = formatConversationTimestamp(chat.lastMessageAt, now);
      return chat.t === timestamp ? chat : { ...chat, t: timestamp };
    }));
  }, [lastSeenClock]);

  // Real browser network connection state
  const [isOffline, setIsOffline] = useState(typeof navigator !== "undefined" ? !navigator.onLine : false);
  const syncOfflineMessagesRef = useRef<() => void>(() => {});
  const offlineFlushInProgressRef = useRef(false);
  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      realtime.reconnect();
      syncOfflineMessagesRef.current();
    };
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const isContactOnline = (name?: string) => {
    if (!name) return false;
    const lower = name.toLowerCase().trim();
    return onlineUsersSet.has(lower) || onlineUsersSet.has(lower.replace("@", ""));
  };

  const EMPTY_CHAT: ChatItem = {
    id: 0,
    n: "No Conversation",
    c: GRADIENTS[0] || "linear-gradient(135deg,#12a67a,#0b7d5c)",
    i: "💬",
    on: 0,
    last: "No messages yet",
    t: "",
    u: 0,
    type: "dm",
    stat: "Offline",
    pin: "",
    msgs: [],
  };

  // Initial Chats Data (Cleaned of mock data)
  const [chats, setChats] = useState<ChatItem[]>(() =>
    getCleanStored<ChatItem[]>(
      "cs_chats",
      (c) => isLegacyMockName(c?.n) || isLegacyMockName(c?.peerUsername),
      []
    ).filter((chat) => chat.type !== "locked").map((chat) => ({
      ...chat,
      msgs: (chat.msgs ?? []).slice(-30),
    }))
  );
  const [cachedLastConversationId, setCachedLastConversationId] = useState<string | null>(null);
  const [isConversationListLoading, setIsConversationListLoading] = useState(true);
  const [loadingMessagesConversationId, setLoadingMessagesConversationId] = useState<string | null>(null);
  const [pendingPollVoteIds, setPendingPollVoteIds] = useState<Set<string>>(() => new Set());
  const pendingPollVotesRef = useRef(new Set<string>());
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [showOlderMessagesSkeleton, setShowOlderMessagesSkeleton] = useState(false);
  const [firstMessageItemIndex, setFirstMessageItemIndex] = useState(1_000_000);
  const messageHistoryCursorsRef = useRef(new Map<string, string | null>());
  const messageHistoryInitializedConversationRef = useRef<string | null>(null);
  const olderMessagesLoadingRef = useRef(new Set<string>());
  const olderMessagesSentinelRef = useRef<HTMLDivElement | null>(null);
  const [unlockedChatId, setUnlockedChatId] = useState<number | null>(null);
  const [appPinVerifiedUntil, setAppPinVerifiedUntil] = useState(0);
  useEffect(() => {
    if (!appPinVerifiedUntil) return;
    const timer = window.setTimeout(() => {
      setUnlockedChatId(null);
      setAppPinVerifiedUntil(0);
    }, Math.max(0, appPinVerifiedUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [appPinVerifiedUntil]);

  const [currentChatId, setCurrentChatId] = useState<number>(1);
  const currentChat: ChatItem = (chats.length > 0 && (chats.find((c) => c.id === currentChatId) || chats[0])) || EMPTY_CHAT;
  useEffect(() => {
    if (!cachedLastConversationId || isConversationListLoading) return;
    const url = new URL(window.location.href);
    if (
      url.searchParams.has("conversation") ||
      url.searchParams.has("tab") ||
      isWorkspaceDeepLink(url.search, url.hash)
    ) return;
    const cachedChat = chats.find((chat) =>
      chat.conversationId === cachedLastConversationId && chat.type !== "locked"
    );
    if (!cachedChat) return;
    setActiveTab("chats");
    setCurrentChatId(cachedChat.id);
    if (window.matchMedia("(max-width: 820px)").matches) setMobileChatOpen(true);
    setCachedLastConversationId(null);
  }, [cachedLastConversationId, chats, isConversationListLoading]);
  useEffect(() => {
    if (isConversationListLoading) return;
    const url = new URL(window.location.href);
    if (isWorkspaceDeepLink(url.search, url.hash)) {
      setActiveTab("workspace");
      return;
    }
    const conversationId = url.searchParams.get("conversation");
    if (conversationId) {
      const target = chats.find((chat) => chat.conversationId === conversationId);
      if (!target) return;
      setActiveTab("chats");
      setCurrentChatId(target.id);
      setMobileChatOpen(true);
      url.searchParams.delete("conversation");
    } else {
      const requestedTab = url.searchParams.get("tab");
      if (
        requestedTab === "chats" || requestedTab === "calls" ||
        requestedTab === "people" || requestedTab === "spaces" ||
        requestedTab === "workspace" || requestedTab === "games" ||
        requestedTab === "settings"
      ) {
        setActiveTab(requestedTab);
        url.searchParams.delete("tab");
      } else {
        return;
      }
    }
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [chats, isConversationListLoading]);
  const isCurrentChatGroup = currentChat.type === "group" ||
    (currentChat.type === "locked" && currentChat.unlockedType === "group");
  const isCurrentChatMessagesLoading = Boolean(
    currentChat.conversationId &&
    loadingMessagesConversationId === currentChat.conversationId
  );
  const isCurrentChatRestricted = currentChat.type === "locked" && unlockedChatId !== currentChat.id;
  const currentGroupOnlineCount = currentChat.type === "group"
    ? getOnlineGroupMemberCount(currentChat.members, onlineUsersSet)
    : 0;
  const currentUserIsGroupAdmin = currentChat.currentUserRole === "owner" || currentChat.currentUserRole === "admin";
  const currentGroupPermissions: GroupPermissions = {
    ...DEFAULT_GROUP_PERMISSIONS,
    ...currentChat.groupPermissions,
  };
  const canSendGroupMessages = currentChat.type !== "group" ||
    currentGroupPermissions.sendMessages === "everyone" ||
    currentUserIsGroupAdmin;
  const canSendGroupMedia = currentChat.type !== "group" ||
    currentGroupPermissions.sendMedia === "everyone" ||
    currentUserIsGroupAdmin;
  const canCreateGroupPoll = currentChat.type !== "group" ||
    currentGroupPermissions.createPolls === "everyone" ||
    currentUserIsGroupAdmin;
  const canAddGroupMembers = currentGroupPermissions.addMembers === "everyone" || currentUserIsGroupAdmin;
  const canEditGroupInfo = currentGroupPermissions.editGroupInfo === "everyone" || currentUserIsGroupAdmin;
  const resolveReactionProfile = (userId: string) => {
    const isCurrentUser = userId === "me" || userId === currentUserId;
    if (isCurrentUser) {
      return {
        name: "You",
        avatar: getSafeAvatar(userProfile.avatar, userProfile.name),
        isCurrentUser: true,
      };
    }

    const member = currentChat.members?.find((candidate) => candidate.id === userId);
    const platformUser = platformUsers.find((candidate) => candidate.id === userId);
    const peerChat = chats.find((chat) => chat.peerUserId === userId);
    const isCurrentPeer = currentChat.peerUserId === userId;
    const name = member?.name ||
      platformUser?.displayName ||
      (isCurrentPeer ? currentChat.nick || currentChat.n : peerChat?.nick || peerChat?.n) ||
      "Unknown user";
    const photo = member?.avatar ||
      platformUser?.avatar ||
      (isCurrentPeer ? currentChat.avatar : peerChat?.avatar);
    return {
      name,
      avatar: getSafeAvatar(photo, name),
      isCurrentUser: false,
    };
  };
  const sharedMediaMessages = currentChat.msgs.filter((message) =>
    Boolean(message.image || message.doc || message.audioUrl)
  );
  const sharedImagePreviews = sharedMediaMessages.filter((message) => message.image).slice(-2);
  const visibleSharedItems = showAllSharedItems
    ? sharedMediaMessages
    : sharedImagePreviews.length > 0
    ? sharedImagePreviews
    : sharedMediaMessages.slice(-2);

  // Input & Reply state
  const [inputText, setInputText] = useState("");
  const [replyToText, setReplyToText] = useState<string | null>(null);
  const [dismissedComposerLinkUrl, setDismissedComposerLinkUrl] = useState<string | null>(null);
  const composerLinks = getLinkPreviews(inputText);
  const composerLinkPreviews = composerLinks.some((link) => link.url === dismissedComposerLinkUrl)
    ? []
    : composerLinks;
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const attachToggleRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!attachMenuOpen) return;

    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !attachMenuRef.current?.contains(target) &&
        !attachToggleRef.current?.contains(target)
      ) {
        setAttachMenuOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAttachMenuOpen(false);
    };

    document.addEventListener("pointerdown", handleOutsidePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [attachMenuOpen]);
  const [isTyping, setIsTyping] = useState(false);
  const [typingConversationIds, setTypingConversationIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setDismissedComposerLinkUrl(null);
  }, [currentChatId]);

  // Hidden file inputs
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);

  // Lightbox Image Preview
  const [lightboxImg, setLightboxImg] = useState<{ url: string; name?: string } | string | null>(null);
  const [documentPreview, setDocumentPreview] = useState<DocumentViewerTarget | null>(null);

  useEffect(() => {
    if (!lightboxImg) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightboxImg(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [lightboxImg]);

  // Voice Note Recording
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const voiceMediaRecorder = useRef<MediaRecorder | null>(null);
  const voiceAudioChunks = useRef<Blob[]>([]);
  const voiceRecordingStartedAtRef = useRef<number | null>(null);
  const recordingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Playing Voice Note
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null);
  const [voicePlaybackRate, setVoicePlaybackRate] = useState<1 | 1.5 | 2>(1);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);

  // Message Context Menu
  const [contextMenu, setContextMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
    msgIndex: number;
    extended: boolean;
  } | null>(null);
  const [activeMessageOptionsId, setActiveMessageOptionsId] = useState<string | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const menu = contextMenuRef.current;
    if (!contextMenu?.visible || !menu) return;
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - menu.offsetWidth - margin);
    const maxTop = Math.max(margin, window.innerHeight - menu.offsetHeight - margin - 48);
    const left = Math.max(margin, Math.min(contextMenu.x, maxLeft));
    const top = Math.max(margin, Math.min(contextMenu.y, maxTop));
    if (left !== contextMenu.x || top !== contextMenu.y) {
      setContextMenu((previous) =>
        previous ? { ...previous, x: left, y: top } : null
      );
    }
  }, [contextMenu?.extended, contextMenu?.msgIndex, contextMenu?.visible, contextMenu?.x, contextMenu?.y]);
  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
  const [editedMessageText, setEditedMessageText] = useState("");
  const [isSavingMessageEdit, setIsSavingMessageEdit] = useState(false);

  // Chat Options Menu (3 dots)
  const [chatOptionMenu, setChatOptionMenu] = useState<{
    visible: boolean;
    x: number;
    y: number;
  } | null>(null);
  const chatOptionMenuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const menu = chatOptionMenuRef.current;
    if (!chatOptionMenu?.visible || !menu || window.matchMedia("(max-width: 820px)").matches) return;

    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - menu.offsetWidth - margin);
    const maxTop = Math.max(margin, window.innerHeight - menu.offsetHeight - margin);
    const x = Math.max(margin, Math.min(chatOptionMenu.x, maxLeft));
    const y = Math.max(margin, Math.min(chatOptionMenu.y, maxTop));
    if (x !== chatOptionMenu.x || y !== chatOptionMenu.y) {
      setChatOptionMenu((previous) => previous ? { ...previous, x, y } : null);
    }
  }, [chatOptionMenu?.visible, chatOptionMenu?.x, chatOptionMenu?.y]);

  // Message Info Sheet
  const [selectedMessageForInfo, setSelectedMessageForInfo] = useState<ChatMessage | null>(null);
  const [expandedPollOptionId, setExpandedPollOptionId] = useState<string | null>(null);
  const selectedPollData = selectedMessageForInfo?.type === "poll"
    ? currentChat.msgs.find((message) => message.id === selectedMessageForInfo.id)?.pollData ??
      selectedMessageForInfo.pollData
    : undefined;

  // QR Modal
  const [qrModalOpen, setQrModalOpen] = useState(false);

  // Forward Modal
  const [forwardModalMsg, setForwardModalMsg] = useState<ChatMessage | null>(null);
  const [forwardingChatId, setForwardingChatId] = useState<number | null>(null);
  const forwardRequestIdsRef = useRef(new Map<string, string>());

  // Call System Overlay
  const [storedActiveCallSession] = useState(readActiveCallSession);
  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(() =>
    storedActiveCallSession?.activeCall ?? null
  );
  const activeCallRef = useRef(activeCall);
  activeCallRef.current = activeCall;
  const callSessionStorageErrorRef = useRef(false);
  const [callParticipants, setCallParticipants] = useState<CallParticipant[]>(
    () => storedActiveCallSession?.callParticipants ?? []
  );

  // Incoming Call State (Realtime)
  const [incomingCall, setIncomingCall] = useState<{
    callId: string;
    callerName: string;
    type: "voice" | "video";
    callerUserId?: string;
    callerAvatar?: string;
  } | null>(null);
  const [pendingIncomingQuickReply, setPendingIncomingQuickReply] = useState<{
    chatId: number;
    text: string;
  } | null>(null);
  const incomingCallRef = useRef(incomingCall);
  incomingCallRef.current = incomingCall;
  const persistCallRecordRef = useRef<((call: CallRecordInput) => Promise<void>) | null>(null);

  const callIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const incomingRingCleanupRef = useRef<(() => void) | null>(null);
  const [callReminder, setCallReminder] = useState<{ callerName: string; remindAt: number } | null>(
    () => getStored("cs_call_reminder", null)
  );
  const currentCallIdRef = useRef<string | null>(activeCall?.callId ?? null);
  const endActiveCallRef = useRef<
    (notifyRemote?: boolean, status?: "completed" | "missed" | "declined") => void
  >(() => {});
  const finalizedCallIdRef = useRef<string | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Scheduled Messages State
  const [scheduledMessages, setScheduledMessages] = useState<ScheduledMessageItem[]>([]);
  const [scheduleMessageChatId, setScheduleMessageChatId] = useState<number | null>(null);
  const [scheduleMessageText, setScheduleMessageText] = useState("");
  const [scheduleTimeChoice, setScheduleTimeChoice] = useState<(typeof SCHEDULE_TIME_OPTIONS)[number]>("In 30 seconds");
  const [scheduleMessagePending, setScheduleMessagePending] = useState(false);

  // Global Dialog State

  // Create Poll Modal State
  const [createPollModalOpen, setCreatePollModalOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState<string[]>(["", ""]);
  const [pollAllowMultiple, setPollAllowMultiple] = useState(false);

  // Dedicated Chat Lock PIN Modal State
  const [chatLockModal, setChatLockModal] = useState<{ chatId: number; chatName: string } | null>(null);
  const [chatLockPin, setChatLockPin] = useState("");
  const [chatLockError, setChatLockError] = useState<string | null>(null);
  const [chatLockVerifying, setChatLockVerifying] = useState(false);

  // Global Dialog State
  const [dialogState, setDialogState] = useState<{
    open: boolean;
    title: string;
    description?: string;
    inputVal?: string;
    inputPlaceholder?: string;
    inputType?: "text" | "password";
    options?: string[];
    okLabel?: string;
    isDanger?: boolean;
    onOk?: (val: string) => void;
  } | null>(null);
  const [isUpdatingDisappearingTimer, setIsUpdatingDisappearingTimer] = useState(false);

  // Stories State (Cleaned of mock data)
  const [stories, setStories] = useState<StoryUser[]>(() => {
    const cachedStories = getCleanStored<StoryUser[]>(
      "cs_stories",
      (s) => ["Aman", "Kunal", "Sneha", "Vikas"].includes(s?.n),
      [{ n: "Your story", me: true, sl: [] }]
    );
    return cachedStories.map((story) => ({
      ...story,
      sl: story.sl.map((slide) => (
        slide.id && slide.video?.startsWith("data:video/")
          ? { ...slide, video: `/api/stories/legacy-media/${slide.id}` }
          : slide
      )),
    }));
  });
  const storiesRef = useRef(stories);
  useEffect(() => {
    storiesRef.current = stories;
  }, [stories]);
  // Story Viewer
  const [activeStoryViewer, setActiveStoryViewer] = useState<{
    userIndex: number;
    slideIndex: number;
    progress: number;
    paused: boolean;
  } | null>(null);

  const [storyReplyInput, setStoryReplyInput] = useState("");
  const [newStoryModalOpen, setNewStoryModalOpen] = useState(false);
  const [storyMuted, setStoryMuted] = useState(false);
  const storyVideoRef = useRef<HTMLVideoElement | null>(null);
  const storyVideoAdvanceRef = useRef<string | null>(null);
  const storyVideoStartedRef = useRef<string | null>(null);
  const [storyVideoReadyKey, setStoryVideoReadyKey] = useState<string | null>(null);
  const [storyVideoFailedKey, setStoryVideoFailedKey] = useState<string | null>(null);
  const storyViewerOpenedAtRef = useRef(0);
  const storyAudioRef = useRef<HTMLAudioElement | null>(null);
  const storyAudioSlideIdRef = useRef<string | null>(null);
  const [storyActivityModalOpen, setStoryActivityModalOpen] = useState(false);
  const [msgReactionsModal, setMsgReactionsModal] = useState<ChatMessage | null>(null);
  const [msgReactionsFilter, setMsgReactionsFilter] = useState<string>("all");
  const [callSearchQuery, setCallSearchQuery] = useState("");
  const [newChatModalOpen, setNewChatModalOpen] = useState(false);
  const [newChatSearchQuery, setNewChatSearchQuery] = useState("");
  const [createGroupModalOpen, setCreateGroupModalOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupSearchQuery, setNewGroupSearchQuery] = useState("");
  const [newGroupMemberIds, setNewGroupMemberIds] = useState<string[]>([]);
  const [groupCreateError, setGroupCreateError] = useState("");
  const [groupCreatePending, setGroupCreatePending] = useState(false);
  const [groupMemberPickerOpen, setGroupMemberPickerOpen] = useState(false);
  const [groupMemberSearchQuery, setGroupMemberSearchQuery] = useState("");
  const [selectedGroupMemberIds, setSelectedGroupMemberIds] = useState<string[]>([]);
  const [groupMemberError, setGroupMemberError] = useState("");
  const [groupMemberPending, setGroupMemberPending] = useState(false);
  const groupAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const [groupAvatarSaving, setGroupAvatarSaving] = useState(false);
  const [groupAvatarError, setGroupAvatarError] = useState("");
  const [groupAdminActionPending, setGroupAdminActionPending] = useState(false);
  const [groupAdminActionError, setGroupAdminActionError] = useState("");
  const [groupInviteModalOpen, setGroupInviteModalOpen] = useState(false);
  const [groupInviteLink, setGroupInviteLink] = useState<{ conversationId: string; url: string; expiresAt: string } | null>(null);
  const [groupInviteCreating, setGroupInviteCreating] = useState(false);
  const [groupInviteCreateError, setGroupInviteCreateError] = useState("");
  const [incomingGroupInviteToken, setIncomingGroupInviteToken] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.hash.replace(/^#/, "")).get("groupInvite")
  );
  const [incomingGroupInvite, setIncomingGroupInvite] = useState<{
    name: string;
    description: string;
    avatar: string;
    memberCount: number;
    expiresAt: string;
  } | null>(null);
  const [incomingGroupInviteLoading, setIncomingGroupInviteLoading] = useState(false);
  const [incomingGroupInviteJoining, setIncomingGroupInviteJoining] = useState(false);
  const [incomingGroupInviteError, setIncomingGroupInviteError] = useState("");

  useEffect(() => {
    const openWorkspaceFromInvite = () => {
      if (isWorkspaceDeepLink(window.location.search, window.location.hash)) {
        setActiveTab("workspace");
      }
    };
    openWorkspaceFromInvite();
    window.addEventListener("hashchange", openWorkspaceFromInvite);
    window.addEventListener("popstate", openWorkspaceFromInvite);
    return () => {
      window.removeEventListener("hashchange", openWorkspaceFromInvite);
      window.removeEventListener("popstate", openWorkspaceFromInvite);
    };
  }, []);

  useEffect(() => {
    setGroupMemberPickerOpen(false);
    setSelectedGroupMemberIds([]);
    setGroupMemberSearchQuery("");
    setGroupMemberError("");
    setGroupAvatarError("");
    setGroupAdminActionError("");
  }, [currentChatId]);

  useEffect(() => {
    if (!incomingGroupInviteToken) {
      setIncomingGroupInvite(null);
      setIncomingGroupInviteError("");
      return;
    }

    let cancelled = false;
    setIncomingGroupInviteLoading(true);
    setIncomingGroupInviteError("");
    void fetch(`/api/conversations/invites/${encodeURIComponent(incomingGroupInviteToken)}`)
      .then(async (response) => {
        const result = await response.json() as {
          invite?: {
            name?: string;
            description?: string;
            avatar?: string;
            memberCount?: number;
            expiresAt?: string;
          };
          error?: { message?: string };
        };
        if (!response.ok || !result.invite) {
          throw new Error(result.error?.message || "This group invite link is invalid or expired.");
        }
        return result.invite;
      })
      .then((invite) => {
        if (cancelled) return;
        setIncomingGroupInvite({
          name: invite.name || "Group",
          description: invite.description || "",
          avatar: invite.avatar || "",
          memberCount: invite.memberCount || 0,
          expiresAt: invite.expiresAt || "",
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setIncomingGroupInviteError(
          error instanceof Error ? error.message : "Could not load this group invite."
        );
      })
      .finally(() => {
        if (!cancelled) setIncomingGroupInviteLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [incomingGroupInviteToken]);

  // Instagram-style Reaction Animation State
  const [bubbleReactionPop, setBubbleReactionPop] = useState<{
    msgId: string;
    emoji: string;
    animationId: number;
  } | null>(null);
  const bubbleReactionAnimationIdRef = useRef(0);
  const bubblePopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerBubbleReaction = (msgId: string, emoji: string) => {
    triggerHaptic(15);
    bubbleReactionAnimationIdRef.current += 1;
    setBubbleReactionPop({ msgId, emoji, animationId: bubbleReactionAnimationIdRef.current });
    if (bubblePopTimeoutRef.current) clearTimeout(bubblePopTimeoutRef.current);
    bubblePopTimeoutRef.current = setTimeout(() => {
      setBubbleReactionPop(null);
    }, 900);
  };

  // Story Instagram-style Reaction Particles State
  const [storyCenterEmoji, setStoryCenterEmoji] = useState<string | null>(null);
  const [storyBouncingEmoji, setStoryBouncingEmoji] = useState<string | null>(null);
  const [floatingStoryEmojis, setFloatingStoryEmojis] = useState<FloatingStoryEmoji[]>([]);
  const storyCenterTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const storyBounceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const floatingEmojiTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const triggerStoryReaction = (emoji: string, userName: string) => {
    soundFx.playReaction();
    triggerHaptic(12);

    const currentStoryUser = activeStoryViewer ? stories[activeStoryViewer.userIndex] : undefined;
    const activeSlide = currentStoryUser?.sl[activeStoryViewer?.slideIndex ?? 0];

    realtime.send("story:reaction", {
      author: userName,
      authorId: currentStoryUser?.userId,
      authorUsername: currentStoryUser?.username,
      viewer: userProfile.name,
      viewerUsername: userProfile.username,
      viewerAvatar: userProfile.avatar,
      viewerId: currentUserId,
      emoji,
      slideIndex: activeStoryViewer?.slideIndex ?? 0,
      slideId: activeSlide?.id,
    });

    // Also update local story viewers list - only 1 reaction per user counted
    setStories((prev) =>
      prev.map((u) => {
        if (
          u.n.toLowerCase() === userName.toLowerCase() ||
          (u.me && userName.toLowerCase() === userProfile.name.toLowerCase())
        ) {
          const sl = [...u.sl];
          const slideIdx = activeStoryViewer?.slideIndex ?? 0;
          if (sl[slideIdx]) {
            const currentSlide = sl[slideIdx]!;
            const myName = userProfile.name.trim();
            const viewers = [...(currentSlide.viewers || [])];
            const existingIdx = viewers.findIndex(
              (v) => (currentUserId && v.id === currentUserId) || v.name.trim().toLowerCase() === myName.toLowerCase()
            );
            if (existingIdx >= 0) {
              viewers[existingIdx] = {
                ...viewers[existingIdx]!,
                avatar: userProfile.avatar || viewers[existingIdx]!.avatar,
                reaction: emoji,
                time: "Just now",
              };
            } else {
              viewers.unshift({
                id: currentUserId ?? undefined,
                name: myName,
                username: userProfile.username,
                avatar: userProfile.avatar,
                time: "Just now",
                reaction: emoji,
              });
            }
            sl[slideIdx] = { ...currentSlide, viewers };
          }
          return { ...u, sl };
        }
        return u;
      })
    );

    // Micro-bounce for selected emoji button
    setStoryBouncingEmoji(emoji);
    if (storyBounceTimeoutRef.current) clearTimeout(storyBounceTimeoutRef.current);
    storyBounceTimeoutRef.current = setTimeout(() => {
      setStoryBouncingEmoji(null);
    }, 280);

    // 1. Center big 96px pop (Instagram style with spring bounce, rotation, shadow and fade-out)
    setStoryCenterEmoji(emoji);
    if (storyCenterTimeoutRef.current) clearTimeout(storyCenterTimeoutRef.current);
    storyCenterTimeoutRef.current = setTimeout(() => {
      setStoryCenterEmoji(null);
    }, 750);

    // Reduced motion accessibility check
    const isReduced =
      reducedMotion ||
      (typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    if (isReduced) {
      setFloatingStoryEmojis([]);
      return;
    }

    // 2. High-performance 60fps burst of 7 floating emojis (smooth on all mobile GPUs)
    const count = 7;
    const now = Date.now();
    const particles: FloatingStoryEmoji[] = Array.from({ length: count }, (_, i) => ({
      id: now + i,
      emoji,
      xStart: (Math.random() - 0.5) * 40,
      xMid: (Math.random() - 0.5) * 80,
      xEnd: (Math.random() - 0.5) * 120,
      xFar: (Math.random() - 0.5) * 160,
      rotStart: (Math.random() - 0.5) * 20,
      rotMid: (Math.random() - 0.5) * 35,
      rotEnd: (Math.random() - 0.5) * 45,
      rotFar: (Math.random() - 0.5) * 55,
      leftPercent: 15 + Math.random() * 70,
      delay: i * 0.04,
    }));

    setFloatingStoryEmojis(particles);
    if (floatingEmojiTimeoutRef.current) clearTimeout(floatingEmojiTimeoutRef.current);
    floatingEmojiTimeoutRef.current = setTimeout(() => {
      setFloatingStoryEmojis([]);
    }, 1400);
  };

  // Send Direct Story Reply: Lands in Realtime Story Activity sheet AND Direct Chat
  const handleSendStoryReply = async (authorName: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !activeStoryViewer) return;

    const currentStoryUser = stories[activeStoryViewer.userIndex];
    const currentSlide = currentStoryUser?.sl[activeStoryViewer.slideIndex];

    soundFx.playSent();
    triggerHaptic(20);
    setStoryReplyInput("");

    // 1. Send realtime story reaction/reply so it shows in the author's Story Activity sheet
    realtime.send("story:reaction", {
      author: authorName,
      authorId: currentStoryUser?.userId,
      authorUsername: currentStoryUser?.username,
      viewer: userProfile.name,
      viewerUsername: userProfile.username,
      viewerAvatar: userProfile.avatar,
      viewerId: currentUserId,
      replyText: trimmed,
      emoji: "💬",
      slideIndex: activeStoryViewer.slideIndex,
      slideId: currentSlide?.id,
    });

    const peerUserId = currentStoryUser?.userId;
    if (!peerUserId) {
      showToast("Reply sent to Story Activity. This account is not linked to a chat.");
    } else {
      try {
        const existingChat = chatsRef.current.find((chat) =>
          chat.peerUserId === peerUserId && chat.conversationId
        );
        let conversationId = existingChat?.conversationId;
        if (!conversationId) {
          const createResponse = await fetch("/api/conversations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: currentStoryUser?.n || authorName,
              type: "direct",
              peerUserId,
            }),
          });
          const createResult = await createResponse.json() as {
            conversation?: { id?: string };
            error?: { message?: string };
            message?: string;
          };
          if (!createResponse.ok || !createResult.conversation?.id) {
            throw new Error(createResult.error?.message || createResult.message || "Could not open this conversation.");
          }
          conversationId = createResult.conversation.id;
        }

        const messageId = createUuid();
        const saveResponse = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: messageId,
            text: trimmed,
            idempotencyKey: messageId,
          }),
        });
        const saveResult = await saveResponse.json() as {
          message?: { id?: string; createdAt?: string };
          error?: { message?: string };
        };
        if (!saveResponse.ok || !saveResult.message?.id) {
          throw new Error(saveResult.error?.message || "Could not save this story reply to chat.");
        }

        const sentAt = saveResult.message.createdAt || new Date().toISOString();
        const replyMsg: ChatMessage = {
          id: saveResult.message.id,
          type: "me",
          text: trimmed,
          time: getNow(),
          createdAt: sentAt,
          status: "sent",
          replyTo: currentSlide?.t ? `Story: "${currentSlide.t}"` : "Story Photo",
        };
        setChats((previous) => {
          const index = previous.findIndex((chat) => chat.conversationId === conversationId);
          const base = index >= 0 ? previous[index]! : {
            id: Date.now(),
            conversationId,
            peerUserId,
            peerUsername: currentStoryUser?.username,
            n: currentStoryUser?.n || authorName,
            c: GRADIENTS[previous.length % GRADIENTS.length]!,
            i: (currentStoryUser?.n || authorName)[0]?.toUpperCase() || "C",
            avatar: currentStoryUser?.avatar,
            on: 0,
            last: "",
            t: "",
            u: 0,
            type: "dm" as const,
            stat: "Offline",
            pin: "",
            msgs: [],
          };
          const updated: ChatItem = {
            ...base,
            conversationId,
            peerUserId,
            last: `You: ${trimmed}`,
            t: formatConversationTimestamp(sentAt, new Date()),
            lastMessageAt: sentAt,
            msgs: base.msgs.some((message) => message.id === replyMsg.id)
              ? base.msgs
              : [...base.msgs, replyMsg],
          };
          return [updated, ...previous.filter((_, chatIndex) => chatIndex !== index)];
        });
        realtime.send("chat:message", {
          id: replyMsg.id,
          conversationId,
          conversationType: "direct",
          senderId: currentUserId,
          sender: userProfile.name,
          senderName: userProfile.name,
          senderUsername: userProfile.user.replace(/^@/, ""),
          senderAvatar: userProfile.avatar || userProfile.name[0],
          text: trimmed,
          time: replyMsg.time,
          replyTo: replyMsg.replyTo,
        }, conversationId);
        showToast(`Reply sent to ${authorName}`);
      } catch (error) {
        showToast(error instanceof Error ? error.message : "Could not send this story reply to chat.");
      }
    }

    // 3. Also update local stories if author is logged in on same browser
    setStories((prev) =>
      prev.map((u) => {
        if (
          u.n.toLowerCase() === authorName.toLowerCase() ||
          (u.me && authorName.toLowerCase() === userProfile.name.toLowerCase())
        ) {
          const sl = [...u.sl];
          const slideIdx = activeStoryViewer.slideIndex;
          if (sl[slideIdx]) {
            const slide = sl[slideIdx]!;
            const myName = userProfile.name.trim();
            const viewers = [...(slide.viewers || [])];
            const existingIdx = viewers.findIndex(
              (v) => v.name.trim().toLowerCase() === myName.toLowerCase()
            );
            if (existingIdx >= 0) {
              viewers[existingIdx] = {
                ...viewers[existingIdx]!,
                replyText: trimmed,
                reaction: viewers[existingIdx]!.reaction || "💬",
                time: "Just now",
              };
            } else {
              viewers.unshift({
                name: myName,
                time: "Just now",
                replyText: trimmed,
                reaction: "💬",
              });
            }
            sl[slideIdx] = { ...slide, viewers };
          }
          return { ...u, sl };
        }
        return u;
      })
    );
  };

  // Delete current active story slide
  const handleDeleteCurrentStorySlide = async () => {
    if (!activeStoryViewer) return;
    const { userIndex, slideIndex } = activeStoryViewer;
    const currentUser = stories[userIndex];
    if (!currentUser) return;

    const activeSlide = currentUser.sl[slideIndex];
    if (activeSlide?.id) {
      try {
        const response = await fetch(`/api/stories/${activeSlide.id}`, { method: "DELETE" });
        if (!response.ok) {
          const result = await response.json().catch(() => null) as {
            error?: { message?: string };
          } | null;
          throw new Error(result?.error?.message || "Could not delete this story.");
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : "Could not delete this story.");
        setActiveStoryViewer((previous) =>
          previous ? { ...previous, paused: false } : null
        );
        return;
      }
    }

    triggerHaptic([30, 50]);
    soundFx.playCallEnd();

    setStories((prev) => {
      const updated = [...prev];
      const meUser = { ...updated[userIndex]! };
      const newSlides = meUser.sl.filter((_, idx) => idx !== slideIndex);
      meUser.sl = newSlides;
      updated[userIndex] = meUser;
      return updated;
    });

    setStoryActivityModalOpen(false);
    showToast("Story deleted");

    if (currentUser.sl.length <= 1) {
      setActiveStoryViewer(null);
    } else {
      const nextSlide = Math.min(slideIndex, currentUser.sl.length - 2);
      setActiveStoryViewer((prev) =>
        prev ? { ...prev, slideIndex: Math.max(0, nextSlide), progress: 0, paused: false } : null
      );
    }
  };

  const dismissDialog = () => {
    setDialogState(null);
    setActiveStoryViewer((previous) =>
      previous ? { ...previous, paused: false } : null
    );
  };

  // Calls Tab State (Real call history)
  const [dialpadNumber, setDialpadNumber] = useState("");
  const [callsList, setCallsList] = useState<CallItem[]>([]);
  const callHistoryRequestIdRef = useRef(0);

  // People Tab State (Real requests & connections)
  const [requests, setRequests] = useState<[string, string][]>([]);
  const [connectionRefreshVersion, setConnectionRefreshVersion] = useState(0);
  const [sentRequests, setSentRequests] = useState<string[]>([]);
  const [connectionsList, setConnectionsList] = useState<[string, number, string][]>([]);
  const [connectionListStatus, setConnectionListStatus] = useState<"loading" | "ready" | "error">("loading");
  const [blockedUsers, setBlockedUsers] = useState<PlatformUser[]>([]);
  const incomingRequestIdsRef = useRef(new Map<string, string>());
  const sentRequestIdsRef = useRef(new Map<string, string>());

  // Registered Platform Members for user discovery, search & suggestions
  const [platformUsers, setPlatformUsers] = useState<PlatformUser[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const messageLayouts = useMemo(() => selectChatMessageLayout(
    currentChat.msgs,
    currentUserId,
    isCurrentChatGroup,
    new Date(lastSeenClock),
  ), [currentChat.msgs, isCurrentChatGroup, currentUserId, lastSeenClock]);
  useEffect(() => {
    if (!isLoggedIn || !currentUserId) return;
    let active = true;
    void loadStartupSnapshot<ChatItem>(currentUserId)
      .then((snapshot) => {
        if (!active || !snapshot) return;
        const safeChats = snapshot.chats.filter((chat) => chat.type !== "locked");
        setChats((previous) => previous.length > 0 ? previous : safeChats);
        setCachedLastConversationId(snapshot.lastConversationId);
      })
      .catch((error: unknown) => {
        console.error("Could not restore the cached conversation list:", error);
      });
    return () => {
      active = false;
    };
  }, [currentUserId, isLoggedIn]);

  useEffect(() => {
    let cancelled = false;

    const restoreSession = async () => {
      try {
        const response = await fetch("/api/auth/me");
        if (cancelled) return;
        if (response.status === 401) {
          setCurrentUserId(null);
          setIsLoggedIn(false);
          setUserProfile((previous) => ({
            ...previous,
            name: "",
            user: "",
            username: "",
            email: "",
            avatar: "",
            avatarConfig: DEFAULT_AVATAR_CONFIG,
          }));
          return;
        }
        if (!response.ok) throw new Error("Could not verify the current account session.");

        const result = await response.json() as {
          user?: {
            id?: string;
            displayName?: string;
            username?: string;
            email?: string;
            avatar?: string;
            avatarConfig?: AvatarConfig;
          };
        };
        if (cancelled) return;
        const user = result.user;
        if (!user || typeof user.id !== "string" || !user.id) {
          throw new Error("The session response did not contain a valid account.");
        }

        const username = user.username?.replace(/^@/, "") ?? "";
        setCurrentUserId(user.id);
        setUserProfile((previous) => ({
          ...previous,
          name: user.displayName ?? "",
          user: username ? `@${username}` : "",
          username,
          email: user.email ?? "",
          avatar: user.avatar ?? "",
          avatarConfig: user.avatarConfig ?? DEFAULT_AVATAR_CONFIG,
        }));
        setIsLoggedIn(true);
      } catch (error) {
        if (cancelled) return;
        setCurrentUserId(null);
        setIsLoggedIn(false);
        setUserProfile((previous) => ({
          ...previous,
          name: "",
          user: "",
          username: "",
          email: "",
          avatar: "",
          avatarConfig: DEFAULT_AVATAR_CONFIG,
        }));
        console.error("Could not verify the saved account session:", error);
        showToast("Could not verify your session. Check your connection and sign in again.");
      } finally {
        if (!cancelled) setIsAuthChecking(false);
      }
    };

    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  useEffect(() => {
    if (isAuthChecking || !isLoggedIn || !currentUserId) return;
    const promptKey = `cs_push_prompted:${currentUserId}`;
    if (localStorage.getItem(promptKey)) return;
    void getBrowserPushStatus().then((status) => {
      if (!status.supported || status.subscribed) return;
      localStorage.setItem(promptKey, "1");
      showToast(
        status.permission === "denied"
          ? "Notifications are blocked. Allow them in your browser or device settings."
          : status.requiresHomeScreenInstall
            ? "Add ConnectSphere to your Home Screen to enable push notifications."
            : "Enable notifications in Settings to get message and call alerts when away.",
      );
    }).catch((error: unknown) => {
      console.error("Could not check push notification availability:", error);
    });
  }, [currentUserId, isAuthChecking, isLoggedIn, showToast]);

  const verifiedAppPinUserIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      !currentUserId ||
      !serverAppPinGrant ||
      serverAppPinGrant.userId !== currentUserId ||
      serverAppPinGrant.expiresAt <= Date.now()
    ) return;
    verifiedAppPinUserIdRef.current = currentUserId;
    setAppPinVerifiedUntil(Math.max(Date.now(), serverAppPinGrant.expiresAt - 5_000));
  }, [currentUserId, serverAppPinGrant]);
  useEffect(() => {
    if (verifiedAppPinUserIdRef.current === currentUserId) return;
    verifiedAppPinUserIdRef.current = null;
    setAppPinVerifiedUntil(0);
    setUnlockedChatId(null);
  }, [currentUserId]);
  const [storyPlaybackUrls, setStoryPlaybackUrls] = useState<Record<string, string>>({});
  const storySyncAccountRef = useRef<string | null>(null);
  const publishStorySlides = async (slides: StoryEditorSlide[], audience: StoryAudience) => {
    let publishedCount = 0;
    for (const draftSlide of slides) {
      if (
        !draftSlide.img &&
        !draftSlide.video &&
        !draftSlide.music &&
        !draftSlide.drawing &&
        !draftSlide.textLayers?.length &&
        !draftSlide.stickers?.length &&
        !draftSlide.t?.trim()
      ) continue;

      const storyContent = { ...draftSlide, audience, ago: "now" };
      const { id, ...content } = storyContent;
      const response = await fetch("/api/stories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, story: content }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as {
          error?: { message?: string };
        } | null;
        throw new Error(result?.error?.message || `Could not publish slide ${publishedCount + 1}.`);
      }
      const result = await response.json() as {
        story?: { ownerId?: string };
        playbackUrl?: string;
      };
      if (!result.story?.ownerId) throw new Error("The story was saved, but its owner could not be verified.");

      const slide: StorySlide = { ...draftSlide, audience, id, ago: "now" };
      const playbackUrl = result.playbackUrl;
      if (playbackUrl) {
        setStoryPlaybackUrls((previous) => ({ ...previous, [id]: playbackUrl }));
      }
      setStories((previous) => {
        const ownerIndex = previous.findIndex((story) => story.me || story.userId === result.story!.ownerId);
        if (ownerIndex < 0) {
          return [
            { n: "Your story", userId: result.story!.ownerId, me: true, sl: [slide] },
            ...previous,
          ];
        }
        return previous.map((story, index) => {
          if (index !== ownerIndex) return story;
          const exists = story.sl.some((item) => item.id === id);
          return { ...story, userId: result.story!.ownerId, me: true, sl: exists ? story.sl.map((item) => item.id === id ? slide : item) : [...story.sl, slide] };
        });
      });
      realtime.send("story:post", {
        author: userProfile.name,
        authorId: result.story.ownerId,
        authorUsername: userProfile.user.replace(/^@/, ""),
        story: { ...content, id },
      });
      publishedCount++;
    }
    if (!publishedCount) throw new Error("Add text, a sticker, or media before publishing.");
    showToast(`${publishedCount} story slide${publishedCount === 1 ? "" : "s"} published`);
  };
  const currentPlatformUser = platformUsers.find((user) => user.id === currentUserId);
  const ownStoryNames = new Set(
    [
      userProfile.name,
      userProfile.user,
      userProfile.email,
      currentPlatformUser?.displayName,
      currentPlatformUser?.username,
      currentPlatformUser?.email,
    ]
      .map(normalizeStoryOwner)
      .filter(Boolean)
  );

  useEffect(() => {
    if (!isLoggedIn) {
      storySyncAccountRef.current = null;
      setStoryPlaybackUrls({});
      return;
    }
    if (!currentUserId || storySyncAccountRef.current === currentUserId) return;
    storySyncAccountRef.current = currentUserId;
    setStoryPlaybackUrls({});
    let cancelled = false;
    setStories((previous) => {
      const cachedOwnStory = previous.find((story) => story.me);
      return cachedOwnStory?.userId === currentUserId
        ? previous
        : [{ n: "Your story", userId: currentUserId, me: true, sl: [] }];
    });

    const syncStories = async () => {
      const response = await fetch("/api/stories");
      if (response.status === 401) {
        setCurrentUserId(null);
        setIsLoggedIn(false);
        return;
      }
      if (!response.ok) {
        const result = await response.json().catch(() => null) as {
          error?: { message?: string };
        } | null;
        throw new Error(result?.error?.message || "Could not load stories.");
      }
      const result = await response.json() as {
        stories: Array<{
          id: string;
          ownerId: string;
          ownerName: string;
          ownerAvatar?: string;
          username: string;
          story: StorySlide;
          playbackUrl?: string;
          createdAt: string;
          seen: boolean;
          viewers?: Array<{
            id?: string;
            name: string;
            username?: string;
            avatar?: string;
            viewedAt?: string;
          }>;
        }>;
      };
      if (cancelled) return;

      const groupedStories = new Map<string, StoryUser>();
      const playbackUrls: Record<string, string> = {};
      for (const item of result.stories) {
        if (item.playbackUrl) playbackUrls[item.id] = item.playbackUrl;
        const isMine = item.ownerId === currentUserId;
        let group = groupedStories.get(item.ownerId);
        if (!group) {
          group = {
            n: isMine ? "Your story" : item.ownerName,
            userId: item.ownerId,
            username: item.username,
            avatar: item.ownerAvatar,
            me: isMine,
            seen: true,
            sl: [],
          };
          groupedStories.set(item.ownerId, group);
        } else if (!group.avatar && item.ownerAvatar) {
          group.avatar = item.ownerAvatar;
        }
        const ageMinutes = Math.floor((Date.now() - Date.parse(item.createdAt)) / 60_000);
        const ago = ageMinutes < 1
          ? "now"
          : ageMinutes < 60
            ? `${ageMinutes}m ago`
            : `${Math.floor(ageMinutes / 60)}h ago`;

        const slideViewers: StoryViewerActivity[] = (item.viewers || []).map((v) => {
          let time = "Just now";
          if (v.viewedAt) {
            const vMin = Math.floor((Date.now() - Date.parse(v.viewedAt)) / 60_000);
            time = vMin < 1 ? "Just now" : vMin < 60 ? `${vMin}m ago` : `${Math.floor(vMin / 60)}h ago`;
          }
          return {
            id: v.id,
            name: v.name,
            username: v.username,
            avatar: v.avatar,
            time,
          };
        });

        group.sl.push({
          ...item.story,
          id: item.id,
          ago,
          viewers: slideViewers.length > 0 ? slideViewers : item.story.viewers ?? [],
        });
        group.seen = Boolean(group.seen && item.seen);
      }

      const remoteStories = [...groupedStories.values()];
      const remoteOwn = remoteStories.find((story) => story.me);
      const ownStory: StoryUser = {
        ...(remoteOwn ?? { n: "Your story", me: true, sl: [] }),
        userId: currentUserId,
        avatar: userProfile.avatar || remoteOwn?.avatar,
        me: true,
        sl: remoteOwn?.sl ?? [],
      };
      setStoryPlaybackUrls(playbackUrls);
      setStories([
        ownStory,
        ...remoteStories.filter((story) => !story.me),
      ]);
    };

    void syncStories().catch((error: unknown) => {
      if (!cancelled) {
        showToast(error instanceof Error ? error.message : "Could not sync stories.");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, isLoggedIn, showToast]);

  const visibleStoryItems = stories.map((story, index) => ({ story, index }));
  const blockedPeerIdsRef = useRef(new Set<string>());
  const [gameInvitations, setGameInvitations] = useState<GameInvitation[]>([]);
  const [ticTacToeGame, setTicTacToeGame] = useState<TicTacToeGame | null>(null);
  const [ticTacToeScore, setTicTacToeScore] = useState<TicTacToeScore | null>(null);
  const [gameInviteStatuses, setGameInviteStatuses] = useState<Record<string, string>>({});
  const ticTacToeSoundStateRef = useRef<{ gameId: string; moveCount: number } | null>(null);
  const ticTacToeScoreRef = useRef<{ pairKey: string; score: TicTacToeScore } | null>(null);
  const ticTacToeScoredGamesRef = useRef(new Set<string>());
  const receivedGameInviteIdsRef = useRef(new Set<string>());

  useEffect(() => {
    if (!activeCall) {
      try {
        window.sessionStorage.removeItem("cs_active_call_session");
      } catch (error) {
        console.warn("Could not clear the saved call session.", error);
      }
      return;
    }
    if (!currentUserId) return;
    if (activeCall.ownerUserId !== currentUserId) {
      currentCallIdRef.current = null;
      setActiveCall(null);
      setCallParticipants([]);
      return;
    }

    const persistedCall = { ...activeCall };
    delete persistedCall.resumePending;
    try {
      window.sessionStorage.setItem("cs_active_call_session", JSON.stringify({
        activeCall: persistedCall,
        callParticipants,
      }));
      callSessionStorageErrorRef.current = false;
    } catch (error) {
      if (!callSessionStorageErrorRef.current) {
        console.error("Could not preserve the active call for a page refresh.", error);
        showToast("Call recovery is unavailable because session storage could not be written.");
        callSessionStorageErrorRef.current = true;
      }
    }
  }, [activeCall, callParticipants, currentUserId, showToast]);

  useEffect(() => {
    if (!isLoggedIn || !currentUserId) {
      setCallsList([]);
      return;
    }

    let cancelled = false;
    const requestId = ++callHistoryRequestIdRef.current;
    const loadCallHistory = async () => {
      try {
        const response = await fetch("/api/calls", { cache: "no-store" });
        const result = await response.json() as {
          calls?: CallRecordResponse[];
          error?: { message?: string };
        };
        if (!response.ok || !Array.isArray(result.calls)) {
          throw new Error(result.error?.message || "Could not load call history.");
        }
        if (!cancelled && requestId === callHistoryRequestIdRef.current) {
          setCallsList(result.calls.map(mapCallRecordToItem));
        }
      } catch (error) {
        if (cancelled || requestId !== callHistoryRequestIdRef.current) return;
        console.error("Could not load call history", error);
        showToast(error instanceof Error ? error.message : "Could not load call history.");
      }
    };

    void loadCallHistory();
    return () => {
      cancelled = true;
    };
  }, [currentUserId, isLoggedIn, showToast]);

  const normalizeConnectionIdentity = (value?: string) =>
    (value || "").trim().toLowerCase().replace(/^@/, "");
  const findChatForCaller = (
    candidates: ChatItem[],
    callerUserId: string | undefined,
    callerName: string,
  ) => {
    const byId = callerUserId
      ? candidates.find((chat) => chat.peerUserId === callerUserId)
      : undefined;
    if (byId) return byId;
    const callerIdentity = normalizeConnectionIdentity(callerName);
    return candidates.find((chat) =>
      [chat.n, chat.nick, chat.peerUsername]
        .some((value) => normalizeConnectionIdentity(value) === callerIdentity)
    );
  };
  const currentUserAliases = new Set(
    [userProfile.name, userProfile.user, userProfile.email]
      .map(normalizeConnectionIdentity)
      .filter(Boolean)
  );
  const isCurrentPlatformUser = (user: PlatformUser) =>
    Boolean(
      (currentUserId && user.id === currentUserId) ||
      [user.displayName, user.username, user.email]
        .some((alias) => currentUserAliases.has(normalizeConnectionIdentity(alias)))
    );
  const visibleConnectionKeys = new Set<string>();
  const visibleConnectionsList = connectionsList.filter(([name]) => {
    const identity = normalizeConnectionIdentity(name);
    if (!identity || currentUserAliases.has(identity)) return false;

    const matchingUsers = platformUsers.filter((user) =>
      [user.displayName, user.username, user.email]
        .some((alias) => normalizeConnectionIdentity(alias) === identity)
    );
    if (currentUserId && matchingUsers.some((user) => user.id === currentUserId)) return false;
    const accountId = matchingUsers.length === 1 ? matchingUsers[0]?.id : undefined;
    const key = accountId ? `user:${accountId}` : `name:${identity}`;
    if (visibleConnectionKeys.has(key)) return false;
    visibleConnectionKeys.add(key);
    return true;
  });
  const workspaceShareContacts = visibleConnectionsList.flatMap(([name]) => {
    const identity = normalizeConnectionIdentity(name);
    const user = platformUsers.find((candidate) =>
      [candidate.displayName, candidate.username, candidate.email]
        .some((alias) => normalizeConnectionIdentity(alias) === identity)
    );
    return user?.id ? [user] : [];
  });
  const getCallAvatar = (name: string, peerUserId?: string) => {
    const identity = normalizeConnectionIdentity(name);
    const profile = platformUsers.find((user) => peerUserId && user.id === peerUserId) ||
      platformUsers.find((user) =>
        [user.displayName, user.username, user.email]
          .some((alias) => normalizeConnectionIdentity(alias) === identity)
      );
    const chat = chats.find((item) =>
      (peerUserId && item.peerUserId === peerUserId) ||
      (item.type !== "group" &&
        [item.n, item.nick].some((alias) => normalizeConnectionIdentity(alias) === identity))
    );
    return getSafeAvatar(profile?.avatar || chat?.avatar, profile?.displayName || name);
  };
  const isConnectedWith = (nameOrUser?: string): boolean => {
    if (!nameOrUser) return false;
    const clean = normalizeConnectionIdentity(nameOrUser);
    return visibleConnectionsList.some(
      ([cName]) => normalizeConnectionIdentity(cName) === clean
    );
  };
  const isConnectedWithChat = (chat: ChatItem): boolean => {
    const peer = platformUsers.find((user) => user.id === chat.peerUserId);
    return [peer?.username, peer?.displayName, chat.peerUsername, chat.n]
      .some((identity) => isConnectedWith(identity));
  };

  const isUserRequested = (u: PlatformUser | string): boolean => {
    const check = (val?: string) => {
      if (!val) return false;
      const clean = val.trim().toLowerCase().replace(/^@/, "");
      return sentRequests.some((s) => s.trim().toLowerCase().replace(/^@/, "") === clean);
    };
    if (typeof u === "string") return check(u);
    return check(u.username) || check(u.displayName) || check(u.email);
  };

  const isPlatformUserBlocked = (user: PlatformUser): boolean =>
    Boolean(user.id && blockedPeerIdsRef.current.has(user.id));

  const handleSendConnectionRequest = async (target: PlatformUser | string) => {
    const targetUser = typeof target === "string"
      ? platformUsers.find((user) => {
          const query = normalizeConnectionIdentity(target);
          return [user.username, user.displayName, user.email]
            .some((alias) => normalizeConnectionIdentity(alias) === query);
        })
      : target;
    if (!targetUser?.id) {
      showToast("Only registered users can receive connection requests.");
      return null;
    }
    if (blockedPeerIdsRef.current.has(targetUser.id)) {
      showToast("Unblock this contact before sending a connection request.");
      return null;
    }

    try {
      const response = await fetch("/api/connections/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: targetUser.id }),
      });
      const result = await response.json() as {
        connected?: boolean;
        requestId?: string;
        error?: { message?: string };
      };
      if (!response.ok) throw new Error(result.error?.message || "Could not send the connection request.");
      if (result.connected) {
        setConnectionsList((previous) => [
          [targetUser.displayName, 1, "Connected just now"],
          ...previous.filter(([name]) => name !== targetUser.displayName),
        ]);
        showToast(`You are connected with ${targetUser.displayName}.`);
        return "connected" as const;
      }
      if (!result.requestId) throw new Error("The server did not confirm the connection request.");
      [targetUser.displayName, targetUser.username, targetUser.email]
        .filter((alias): alias is string => Boolean(alias))
        .forEach((alias) => sentRequestIdsRef.current.set(normalizeConnectionIdentity(alias), result.requestId!));
      setSentRequests((previous) => previous.includes(targetUser.displayName)
        ? previous
        : [targetUser.displayName, ...previous]);
      showToast(`Connection request sent to ${targetUser.displayName}`);
      soundFx.playSent();
      return "requested" as const;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not send the connection request.");
      return null;
    }
  };

  const handleCancelConnectionRequest = async (target: PlatformUser | string) => {
    const aliases = typeof target === "string"
      ? [target]
      : [target.displayName, target.username, target.email].filter((value): value is string => Boolean(value));
    const requestId = aliases
      .map((alias) => sentRequestIdsRef.current.get(normalizeConnectionIdentity(alias)))
      .find((id): id is string => Boolean(id));
    if (!requestId) {
      showToast("This connection request is no longer pending. Refresh People and try again.");
      return;
    }
    try {
      const response = await fetch(`/api/connections/requests/${encodeURIComponent(requestId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not cancel the connection request.");
      for (const alias of aliases) sentRequestIdsRef.current.delete(normalizeConnectionIdentity(alias));
      setSentRequests((previous) => previous.filter(
        (name) => !aliases.some((alias) => normalizeConnectionIdentity(name) === normalizeConnectionIdentity(alias))
      ));
      showToast(`Cancelled request to ${typeof target === "string" ? target : target.displayName}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not cancel the connection request.");
    }
  };

  const handleAcceptConnectionRequest = async (request: [string, string]) => {
    const requestId = incomingRequestIdsRef.current.get(normalizeConnectionIdentity(request[0])) ||
      incomingRequestIdsRef.current.get(normalizeConnectionIdentity(request[1]));
    if (!requestId) {
      showToast("This connection request is no longer pending. Refresh People and try again.");
      return;
    }
    try {
      const response = await fetch(`/api/connections/requests/${encodeURIComponent(requestId)}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not accept the connection request.");
      incomingRequestIdsRef.current.delete(normalizeConnectionIdentity(request[0]));
      incomingRequestIdsRef.current.delete(normalizeConnectionIdentity(request[1]));
      setRequests((previous) => previous.filter((item) => item !== request));
      setConnectionsList((previous) => [
        [request[0], 1, "Connected just now"],
        ...previous.filter(([name]) => normalizeConnectionIdentity(name) !== normalizeConnectionIdentity(request[0])),
      ]);
      showToast(`Connected with ${request[0]}`);
      soundFx.playSent();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not accept the connection request.");
    }
  };

  const handleDeclineConnectionRequest = async (request: [string, string]) => {
    const requestId = incomingRequestIdsRef.current.get(normalizeConnectionIdentity(request[0])) ||
      incomingRequestIdsRef.current.get(normalizeConnectionIdentity(request[1]));
    if (!requestId) {
      showToast("This connection request is no longer pending. Refresh People and try again.");
      return;
    }
    try {
      const response = await fetch(`/api/connections/requests/${encodeURIComponent(requestId)}/decline`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not decline the connection request.");
      incomingRequestIdsRef.current.delete(normalizeConnectionIdentity(request[0]));
      incomingRequestIdsRef.current.delete(normalizeConnectionIdentity(request[1]));
      setRequests((previous) => previous.filter((item) => item !== request));
      showToast("Request declined");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not decline the connection request.");
    }
  };

  useEffect(() => {
    fetch("/api/auth/users")
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.users) && data.users.length > 0) {
          setPlatformUsers(data.users
            .filter((user: any) => typeof user.id === "string" && typeof user.username === "string")
            .map((user: any) => ({
              id: user.id,
              displayName: user.displayName || user.username,
              username: user.username,
              email: user.email,
              avatar: user.avatar,
              bio: user.bio,
              statusText: user.statusText,
            })));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isLoggedIn) {
      setConnectionListStatus("loading");
      blockedPeerIdsRef.current.clear();
      setBlockedUsers([]);
      return;
    }
    setConnectionListStatus("loading");
    let cancelled = false;
    void fetch("/api/connections")
      .then(async (response) => {
        const result = await response.json() as {
          connections?: Array<{ displayName?: string; username?: string; isOnline?: boolean }>;
          requestsReceived?: Array<{ id?: string; displayName?: string; username?: string }>;
          requestsSent?: Array<{ id?: string; displayName?: string; username?: string; email?: string }>;
          blockedUsers?: Array<{
            id?: string;
            displayName?: string;
            username?: string;
            email?: string;
            avatar?: string;
            bio?: string;
          }>;
          error?: { message?: string };
        };
        if (!response.ok) throw new Error(result.error?.message || "Could not load connections.");
        if (cancelled) return;

        const blockedUserIds = new Set(
          (result.blockedUsers ?? [])
            .map((user) => user.id)
            .filter((userId): userId is string => typeof userId === "string")
        );
        blockedPeerIdsRef.current = blockedUserIds;
        setBlockedUsers((result.blockedUsers ?? [])
          .filter((user): user is typeof user & { id: string; username: string } =>
            typeof user.id === "string" && typeof user.username === "string"
          )
          .map((user) => ({
            id: user.id,
            displayName: user.displayName || user.username,
            username: user.username,
            email: user.email,
            avatar: user.avatar,
            bio: user.bio,
          })));
        setChats((previous) => previous.map((chat) => chat.peerUserId
          ? { ...chat, blocked: blockedUserIds.has(chat.peerUserId) ? 1 : 0 }
          : chat
        ));

        const incomingIds = new Map<string, string>();
        const incoming = (result.requestsReceived ?? [])
          .filter((request) => typeof request.id === "string")
          .map((request): [string, string] => {
            const name = request.displayName || request.username || "Unknown user";
            const username = request.username ? `@${request.username.replace(/^@/, "")}` : name;
            incomingIds.set(normalizeConnectionIdentity(name), request.id!);
            incomingIds.set(normalizeConnectionIdentity(username), request.id!);
            return [name, username];
          });
        const outgoingIds = new Map<string, string>();
        const outgoing = (result.requestsSent ?? [])
          .filter((request) => typeof request.id === "string")
          .map((request) => {
            const name = request.displayName || request.username || "Unknown user";
            [name, request.username, request.email]
              .filter((alias): alias is string => Boolean(alias))
              .forEach((alias) => outgoingIds.set(normalizeConnectionIdentity(alias), request.id!));
            return name;
          });

        incomingRequestIdsRef.current = incomingIds;
        sentRequestIdsRef.current = outgoingIds;
        setRequests(incoming);
        setSentRequests(outgoing);
        setConnectionsList((result.connections ?? [])
          .filter((connection) => typeof connection.displayName === "string")
          .map((connection) => [
            connection.displayName!,
            connection.isOnline ? 1 : 0,
            connection.isOnline ? "Online" : "Connected",
          ]));
        setConnectionListStatus("ready");
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setConnectionListStatus("error");
          console.error("Could not load the current user's connections:", error);
          showToast(error instanceof Error ? error.message : "Could not load connections.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn, showToast, connectionRefreshVersion]);

  useEffect(() => {
    if (!isLoggedIn) {
      setIsConversationListLoading(false);
      return;
    }

    setIsConversationListLoading(true);
    void fetch("/api/conversations")
      .then((response) => response.ok ? response.json() : null)
      .then((conversationsResult) => {
      const conversations = conversationsResult?.conversations;
      if (Array.isArray(conversations)) {
        setChats((previous) => {
          const localByConversationId = new Map(
            previous
              .filter((chat) => chat.conversationId)
              .map((chat) => [chat.conversationId!, chat])
          );
          const localByPeer = new Map(
            previous
              .filter((chat) => chat.peerUserId)
              .map((chat) => [chat.peerUserId!, chat])
          );
          const synced: ChatItem[] = conversations
            .map((conversation: any, index: number) => {
            const local = findLocalConversation(
              localByConversationId,
              localByPeer,
              conversation.id,
              conversation.peerUserId,
            );
            const name = conversation.name || conversation.peerName || "Conversation";
            const lastMessage = conversation.lastMessage;
            const isGroupConversation =
              conversation.type === "group" || conversation.type === "community-channel";
            return {
              id: local?.id ?? (Date.now() + index),
              conversationId: conversation.id,
              peerUserId: conversation.peerUserId,
              peerUsername: conversation.peerUsername,
              nick: "nickname" in conversation
                ? (typeof conversation.nickname === "string" ? conversation.nickname : undefined)
                : local?.nick,
              blocked: conversation.peerUserId
                ? (blockedPeerIdsRef.current.has(conversation.peerUserId) ? 1 : 0)
                : local?.blocked,
              avatar: conversation.avatar || local?.avatar,
              n: name,
              c: local?.c ?? GRADIENTS[index % GRADIENTS.length]!,
              i: name[0]?.toUpperCase() || "C",
              on: local?.on ?? 0,
              last: lastMessage?.text ? `${lastMessage.senderId === currentUserId ? "You: " : ""}${lastMessage.text}` : "Chat started",
              t: formatConversationTimestamp(
                lastMessage?.timestamp || conversation.updatedAt,
                new Date(lastSeenClock),
              ),
              lastMessageAt: lastMessage?.timestamp || conversation.updatedAt,
              u: conversation.unreadCount || 0,
              type: conversation.isLocked || conversation.type === "locked"
                ? "locked"
                : isGroupConversation ? "group" : "dm",
              unlockedType: isGroupConversation ? "group" : "dm",
              mute: conversation.isMuted ?? local?.mute,
              muteUntil: conversation.mutedUntil ?? local?.muteUntil,
              accentColorId: conversation.accentColorId ?? local?.accentColorId,
              stat: isGroupConversation
                ? formatGroupOnlineCount(getOnlineGroupMemberCount(conversation.members, onlineUsersSet))
                : local?.stat ?? "Offline",
              lastSeen: conversation.lastSeen || local?.lastSeen,
              disappearingTimerHours: conversation.disappearingTimerHours ?? 0,
              pin: local?.pin ?? "",
              msgs: local?.msgs ?? [],
              members: conversation.members,
              currentUserRole: conversation.currentUserRole,
              groupPermissions: conversation.groupPermissions,
              description: conversation.description,
            };
          });
          return synced;
        });
      }
      setIsConversationListLoading(false);
    }).catch((error: unknown) => {
      console.error("Could not load the current account session:", error);
      setIsConversationListLoading(false);
    });
  }, [isLoggedIn]);

  // Auto-check username availability when editing in Profile Settings
  useEffect(() => {
    if (!editUsernameModalOpen) {
      setUsernameCheckStatus("idle");
      setUsernameCheckMessage("");
      return;
    }
    const clean = newUsernameInput.trim().toLowerCase().replace(/^@/, "");
    const currentClean = userProfile.user.trim().toLowerCase().replace(/^@/, "");

    if (!clean) {
      setUsernameCheckStatus("idle");
      setUsernameCheckMessage("");
      return;
    }
    if (clean === currentClean) {
      setUsernameCheckStatus("available");
      setUsernameCheckMessage("This is your current username.");
      return;
    }
    if (clean.length < 3) {
      setUsernameCheckStatus("unavailable");
      setUsernameCheckMessage("Username must be at least 3 characters.");
      return;
    }
    if (!/^[a-z0-9_.]+$/.test(clean)) {
      setUsernameCheckStatus("unavailable");
      setUsernameCheckMessage("Only lowercase letters, numbers, underscores and dots allowed.");
      return;
    }

    setUsernameCheckStatus("checking");
    setUsernameCheckMessage("Checking availability...");

    const timer = setTimeout(() => {
      fetch(`/api/auth/check-username?username=${encodeURIComponent(clean)}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.available) {
            setUsernameCheckStatus("available");
            setUsernameCheckMessage(data.message || `@${clean} is available!`);
          } else {
            setUsernameCheckStatus("unavailable");
            setUsernameCheckMessage(data.error || "Username is already taken.");
          }
        })
        .catch(() => {
          const isTaken = platformUsers.some(
            (u) => u.username.toLowerCase().replace(/^@/, "") === clean && clean !== currentClean
          );
          if (isTaken) {
            setUsernameCheckStatus("unavailable");
            setUsernameCheckMessage("Username is already taken.");
          } else {
            setUsernameCheckStatus("available");
            setUsernameCheckMessage(`@${clean} is available!`);
          }
        });
    }, 300);

    return () => clearTimeout(timer);
  }, [newUsernameInput, editUsernameModalOpen, userProfile.user, platformUsers]);

  // Auto-check username availability during signup
  useEffect(() => {
    if (authMode !== "signup") return;
    const clean = authUsername.trim().toLowerCase().replace(/^@/, "");
    if (!clean) {
      setSignupUserCheckStatus("idle");
      setSignupUserCheckMessage("");
      return;
    }
    if (clean.length < 3) {
      setSignupUserCheckStatus("unavailable");
      setSignupUserCheckMessage("Username must be at least 3 characters.");
      return;
    }
    if (!/^[a-z0-9_.]+$/.test(clean)) {
      setSignupUserCheckStatus("unavailable");
      setSignupUserCheckMessage("Only lowercase letters, numbers, underscores and dots allowed.");
      return;
    }

    setSignupUserCheckStatus("checking");
    setSignupUserCheckMessage("Checking availability...");

    const timer = setTimeout(() => {
      fetch(`/api/auth/check-username?username=${encodeURIComponent(clean)}`)
        .then((res) => res.json())
        .then((data) => {
          if (data.available) {
            setSignupUserCheckStatus("available");
            setSignupUserCheckMessage(data.message || `✓ @${clean} is available!`);
          } else {
            setSignupUserCheckStatus("unavailable");
            setSignupUserCheckMessage(data.error || "✗ Username is already taken.");
          }
        })
        .catch(() => {
          const isTaken = platformUsers.some(
            (u) => u.username.toLowerCase().replace(/^@/, "") === clean
          );
          if (isTaken) {
            setSignupUserCheckStatus("unavailable");
            setSignupUserCheckMessage("✗ Username is already taken.");
          } else {
            setSignupUserCheckStatus("available");
            setSignupUserCheckMessage(`✓ @${clean} is available!`);
          }
        });
    }, 300);

    return () => clearTimeout(timer);
  }, [authUsername, authMode, platformUsers]);

  // Workspace Tab State
  const [wsTab, setWsTab] = useState<"board" | "notes" | "tasks" | "summary">("board");
  const [workspaceShareOpen, setWorkspaceShareOpen] = useState(false);
  const [workspaceShareQuery, setWorkspaceShareQuery] = useState("");
  const [workspaceSharePendingId, setWorkspaceSharePendingId] = useState<string | null>(null);
  const [workspaceShareError, setWorkspaceShareError] = useState("");
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMember[]>([]);
  const [workspaceStateReady, setWorkspaceStateReady] = useState(false);
  const [workspaceLoadError, setWorkspaceLoadError] = useState("");
  const [whiteboardRestoreVersion, setWhiteboardRestoreVersion] = useState(0);
  const [wsTool, setWsTool] = useState<"pen" | "hl" | "er">("pen");
  const [wsColor, setWsColor] = useState("#12a67a");
  const [wsBrushWidth, setWsBrushWidth] = useState(4);
  const [wsZoom, setWsZoom] = useState(1);
  const [wsNotes, setWsNotes] = useState(() => getStored("cs_notes", ""));
  const notesEditorRef = useRef<WorkspaceNotesEditorHandle>(null);
  const noteTaskNamesRef = useRef<Set<string>>(new Set());
  const [wsTasks, setWsTasks] = useState<[string, boolean][]>(() =>
    getStored("cs_tasks", [
      ["Share the demo link", true],
      ["Review the whiteboard sketch", false],
    ])
  );
  const [newTaskInput, setNewTaskInput] = useState("");
  const [wsSummaryEnabled, setWsSummaryEnabled] = useState(false);
  const [stickyCards, setStickyCards] = useState<StickyCard[]>(() =>
    getStored("cs_sticky", [
      { id: 1, x: 60, y: 70, text: "Sprint goals for demo", bg: "#fde68a" },
    ])
  );
  const workspaceSeedRef = useRef<WorkspaceSeed>({
    notes: wsNotes,
    tasks: wsTasks,
    stickyCards,
    whiteboardSnapshot: getStored("cs_whiteboard", ""),
  });
  workspaceSeedRef.current = {
    notes: wsNotes,
    tasks: wsTasks,
    stickyCards,
    whiteboardSnapshot: getStored("cs_whiteboard", "") || null,
  };
  const workspaceOnlineCount = workspaceMembers.filter((member) =>
    isContactOnline(member.username) || isContactOnline(member.displayName)
  ).length;
  const isWorkspaceOwner = workspaceMembers.some(
    (member) => member.id === currentUserId && member.role === "owner"
  );

  // Canvas Refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const eraserCursorRef = useRef<HTMLDivElement | null>(null);
  const whiteboardSnapshotRef = useRef<string | null>(null);
  const whiteboardRestoreGenerationRef = useRef(0);
  const canvasUndoStack = useRef<ImageData[]>([]);
  const canvasRedoStack = useRef<ImageData[]>([]);
  const [canvasHistory, setCanvasHistory] = useState({ undo: 0, redo: 0 });
  const refreshCanvasHistory = useCallback(() => {
    setCanvasHistory({
      undo: canvasUndoStack.current.length,
      redo: canvasRedoStack.current.length,
    });
  }, []);
  const isDrawing = useRef(false);
  const lastPos = useRef<[number, number]>([0, 0]);
  const whiteboardStrokeIdRef = useRef<string | null>(null);
  const updateWhiteboardSnapshot = useCallback((snapshot: string | null, restoreCanvas = true) => {
    whiteboardSnapshotRef.current = snapshot;
    if (restoreCanvas) {
      setWhiteboardRestoreVersion((version) => version + 1);
    }
  }, []);
  const persistWhiteboard = useCallback((canvas: HTMLCanvasElement): string | null => {
    let snapshot: string;
    try {
      snapshot = canvas.toDataURL("image/png");
    } catch (error) {
      console.error("Could not create a whiteboard snapshot:", error);
      showToast("Whiteboard changes could not be captured.");
      return null;
    }
    try {
      localStorage.setItem("cs_whiteboard", snapshot);
    } catch (error) {
      console.error("Could not cache the whiteboard on this device:", error);
      showToast("Whiteboard changes could not be cached on this device.");
    }
    return snapshot;
  }, [showToast]);
  const publishWhiteboardSnapshot = useCallback((canvas: HTMLCanvasElement) => {
    const snapshot = persistWhiteboard(canvas);
    if (!snapshot) return;
    updateWhiteboardSnapshot(snapshot, false);
    if (workspaceId) {
      realtime.sendWhiteboardSnapshot(workspaceId, snapshot);
    }
  }, [persistWhiteboard, updateWhiteboardSnapshot, workspaceId]);
  const sendWorkspaceEvent = useCallback((
    type: "collab:task" | "collab:sticky",
    payload: Record<string, unknown>,
  ) => {
    if (workspaceId) realtime.send(type, { ...payload, workspaceId });
  }, [workspaceId]);
  const clearPersistedWhiteboard = useCallback(() => {
    try {
      localStorage.removeItem("cs_whiteboard");
    } catch (error) {
      console.error("Could not clear the saved whiteboard:", error);
      showToast("Could not clear the saved whiteboard on this device.");
    }
  }, [showToast]);

  // Messages Container Ref for auto-scroll
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesContentRef = useRef<HTMLDivElement | null>(null);
  const messagesVirtuosoRef = useRef<VirtuosoHandle | null>(null);
  const [messagesScrollParent, setMessagesScrollParent] = useState<HTMLDivElement | null>(null);
  const setMessagesScrollElement = useCallback((element: HTMLDivElement | null) => {
    messagesScrollRef.current = element;
    setMessagesScrollParent(element);
  }, []);
  const isNearBottomRef = useRef(true);
  const followLatestMessageIfNearBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (!isNearBottomRef.current) return;
      messagesVirtuosoRef.current?.autoscrollToBottom();
      const container = messagesScrollRef.current;
      if (container) container.scrollTop = container.scrollHeight;
    });
  }, []);
  useEffect(() => {
    if (!messagesScrollParent) return;
    const updateIsNearBottom = () => {
      const remainingScroll =
        messagesScrollParent.scrollHeight -
        messagesScrollParent.scrollTop -
        messagesScrollParent.clientHeight;
      isNearBottomRef.current = remainingScroll <= 96;
    };
    updateIsNearBottom();
    messagesScrollParent.addEventListener("scroll", updateIsNearBottom, { passive: true });
    return () => messagesScrollParent.removeEventListener("scroll", updateIsNearBottom);
  }, [messagesScrollParent]);
  const previousMessageScrollTargetRef = useRef<{
    chatId: number;
    messageCount: number;
    lastMessageId?: string;
    isVisible: boolean;
    isTyping: boolean;
  } | null>(null);

  // Persist only unlocked conversation previews and recent messages on this device.
  useEffect(() => {
    const safeChats = chats
      .filter((chat) => chat.type !== "locked")
      .map((chat) => ({ ...chat, msgs: (chat.msgs ?? []).slice(-30) }));
    setStored("cs_chats", safeChats);
  }, [chats]);

  useEffect(() => {
    if (!isLoggedIn || !currentUserId) return;
    const safeChats = chats
      .filter((chat) => chat.type !== "locked")
      .map((chat) => ({ ...chat, msgs: (chat.msgs ?? []).slice(-30) }));
    const lastConversationId = currentChat.type === "locked"
      ? null
      : currentChat.conversationId ?? null;
    const timer = window.setTimeout(() => {
      void saveStartupSnapshot(currentUserId, safeChats, lastConversationId)
        .catch((error: unknown) => {
          console.error("Could not save the cached conversation list:", error);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [chats, currentChat.conversationId, currentChat.type, currentUserId, isLoggedIn]);

  useEffect(() => {
    const expireMutedConversations = () => {
      const now = Date.now();
      setChats((previous) => previous.map((chat) =>
        chat.mute && chat.muteUntil && Date.parse(chat.muteUntil) <= now
          ? { ...chat, mute: false }
          : chat
      ));
    };
    const timer = window.setInterval(expireMutedConversations, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setStored("cs_stories", stories);
  }, [stories]);

  useEffect(() => {
    setStored("cs_profile", userProfile);
  }, [userProfile]);

  useEffect(() => {
    setStored("cs_notes", wsNotes);
  }, [wsNotes]);

  useEffect(() => {
    setStored("cs_tasks", wsTasks);
  }, [wsTasks]);

  useEffect(() => {
    setStored("cs_sticky", stickyCards);
  }, [stickyCards]);

  useEffect(() => {
    if (!isLoggedIn || !currentUserId) {
      setWorkspaceStateReady(false);
      setWorkspaceId(null);
      return;
    }

    let cancelled = false;
    setWorkspaceStateReady(false);
    setWorkspaceLoadError("");

    const workspaceUrl = new URL("/api/workspaces", window.location.origin);
    const linkedWorkspaceId = new URLSearchParams(window.location.search).get("workspaceId");
    if (linkedWorkspaceId) workspaceUrl.searchParams.set("workspaceId", linkedWorkspaceId);

    const loadWorkspace = async () => {
      try {
        const response = await fetch(workspaceUrl);
        const result = await response.json() as {
          workspace?: {
            id: string;
            state: WorkspaceSeed | null;
            members: WorkspaceMember[];
          };
          error?: { message?: string };
        };
        if (!response.ok || !result.workspace?.id) {
          throw new Error(result.error?.message || "Could not load this workspace.");
        }

        let workspace = result.workspace;
        if (!workspace.state) {
          const seed = workspaceSeedRef.current;
          const initializeResponse = await fetch(
            `/api/workspaces/${encodeURIComponent(workspace.id)}/state`,
            {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                notes: seed.notes,
                tasks: seed.tasks,
                stickyCards: seed.stickyCards,
                whiteboardSnapshot: seed.whiteboardSnapshot,
              }),
            }
          );
          const initializeResult = await initializeResponse.json() as {
            initialized?: boolean;
            error?: { message?: string };
          };
          if (!initializeResponse.ok) {
            throw new Error(initializeResult.error?.message || "Could not initialize the shared workspace.");
          }
          if (!initializeResult.initialized) {
            const refreshedResponse = await fetch(workspaceUrl);
            const refreshedResult = await refreshedResponse.json() as {
              workspace?: typeof workspace;
              error?: { message?: string };
            };
            if (!refreshedResponse.ok || !refreshedResult.workspace?.state) {
              throw new Error(refreshedResult.error?.message || "Could not load the latest workspace state.");
            }
            workspace = refreshedResult.workspace;
          } else {
            workspace = {
              ...workspace,
              state: seed,
            };
          }
        }

        if (cancelled) return;
        setWorkspaceId(workspace.id);
        setWorkspaceMembers(workspace.members);
        setWsNotes(workspace.state?.notes ?? "");
        setWsTasks(workspace.state?.tasks ?? []);
        setStickyCards(workspace.state?.stickyCards ?? []);
        updateWhiteboardSnapshot(workspace.state?.whiteboardSnapshot ?? null);
        setWorkspaceStateReady(true);
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : "Could not load this workspace.";
        console.error("Could not load shared Workspace:", error);
        setWorkspaceId(null);
        setWorkspaceMembers([]);
        setWorkspaceLoadError(message);
        setWorkspaceStateReady(true);
        showToast(message);
      }
    };

    void loadWorkspace();
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn, currentUserId, showToast, updateWhiteboardSnapshot]);

  useEffect(() => {
    if (wsTab !== "board") return;
    const canvas = canvasRef.current;
    const viewport = canvas?.parentElement;
    if (!canvas || !viewport) return;

    const resizeCanvas = () => {
      const width = Math.max(1, Math.round(viewport.clientWidth * 2));
      const height = Math.max(1, Math.round(viewport.clientHeight * 2));
      if (canvas.width === width && canvas.height === height) return;

      const previousCanvas = document.createElement("canvas");
      previousCanvas.width = canvas.width;
      previousCanvas.height = canvas.height;
      previousCanvas.getContext("2d")?.drawImage(canvas, 0, 0);

      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d")?.drawImage(previousCanvas, 0, 0, width, height);
      canvasUndoStack.current = [];
      canvasRedoStack.current = [];
      refreshCanvasHistory();
    };

    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(viewport);
    resizeCanvas();
    return () => observer.disconnect();
  }, [refreshCanvasHistory, wsTab]);

  useEffect(() => {
    if (wsTab !== "board" || !workspaceStateReady) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderGeneration = ++whiteboardRestoreGenerationRef.current;
    const savedCanvas = whiteboardSnapshotRef.current;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (!savedCanvas) {
      clearPersistedWhiteboard();
      return;
    }

    const image = new Image();
    image.onload = () => {
      if (canvasRef.current !== canvas || whiteboardRestoreGenerationRef.current !== renderGeneration) return;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      try {
        localStorage.setItem("cs_whiteboard", savedCanvas);
      } catch (error) {
        console.error("Could not cache the shared whiteboard on this device:", error);
        showToast("The shared whiteboard could not be cached on this device.");
      }
    };
    image.onerror = () => {
      if (canvasRef.current !== canvas || whiteboardRestoreGenerationRef.current !== renderGeneration) return;
      console.error("Could not restore the saved whiteboard image.");
      clearPersistedWhiteboard();
      showToast("The shared whiteboard image could not be loaded.");
    };
    image.src = savedCanvas;

    return () => {
      image.onload = null;
      image.onerror = null;
      if (whiteboardRestoreGenerationRef.current === renderGeneration) {
        whiteboardRestoreGenerationRef.current += 1;
      }
    };
  }, [wsTab, workspaceStateReady, whiteboardRestoreVersion, clearPersistedWhiteboard, showToast]);

  useEffect(() => {
    localStorage.removeItem("cs_requests");
    localStorage.removeItem("cs_sent_requests");
    localStorage.removeItem("cs_connections");
  }, []);

  useEffect(() => {
    setStored("cs_theme", currentTheme);
    setStored("cs_accent", getAccentId(accentColor));
    setStored("cs_wallpaper", wallpaper);
    setStored("cs_hc", highContrast);
    setStored("cs_rm", reducedMotion);
    setStored("cs_tts", tts);
    setStored("cs_captions", captions);
  }, [currentTheme, accentColor, wallpaper, highContrast, reducedMotion, tts, captions]);

  // Apply Theme & Accents to documentElement
  useLayoutEffect(() => {
    const root = document.documentElement;
    const activeAccent = getAccentColor(currentChat.accentColorId) ?? accentColor;
    if (currentTheme === "system") {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = currentTheme;
    }

    root.style.setProperty("--acc", activeAccent);
    root.style.setProperty("--out", activeAccent);
    root.style.setProperty("--acc2", `color-mix(in srgb, ${activeAccent} 75%, #000)`);
    document.body.dataset.wp = wallpaper;
    root.classList.toggle("hc", highContrast);
    root.classList.toggle("rm", reducedMotion);
  }, [currentTheme, accentColor, currentChat.accentColorId, wallpaper, highContrast, reducedMotion]);

  // Current chat ref for realtime handlers
  const currentChatRef = useRef(currentChat);
  const isChatPaneVisibleRef = useRef(false);
  const [isChatPaneVisible, setIsChatPaneVisible] = useState(false);
  const sentReadReceiptsRef = useRef<Set<string>>(new Set());
  const sendReadReceipts = useCallback((conversationId: string, messageIds: string[]) => {
    const unsentMessageIds = messageIds.filter((messageId) => {
      if (!/^[0-9a-f-]{36}$/i.test(messageId)) return false;
      const key = `${conversationId}:${messageId}`;
      if (sentReadReceiptsRef.current.has(key)) return false;
      sentReadReceiptsRef.current.add(key);
      return true;
    });
    if (unsentMessageIds.length > 0) {
      realtime.sendReadReceipts(conversationId, unsentMessageIds);
    }
  }, []);
  useEffect(() => {
    currentChatRef.current = currentChat;
  }, [currentChat]);
  useEffect(() => {
    const updateVisibility = () => {
      const isMobile = window.matchMedia("(max-width: 820px)").matches;
      const visible =
        activeTab === "chats" &&
        (!isMobile || mobileChatOpen) &&
        document.visibilityState === "visible";
      isChatPaneVisibleRef.current = visible;
      setIsChatPaneVisible(visible);
    };
    updateVisibility();
    window.addEventListener("resize", updateVisibility);
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      window.removeEventListener("resize", updateVisibility);
      document.removeEventListener("visibilitychange", updateVisibility);
    };
  }, [activeTab, mobileChatOpen]);
  useEffect(() => {
    if (currentChat.id === 0 || isCurrentChatRestricted || !isChatPaneVisible) return;
    setChats((previous) => previous.map((chat) =>
      chat.id === currentChat.id && chat.u > 0 ? { ...chat, u: 0 } : chat
    ));
    if (!isLoggedIn || !currentUserId) return;
    const conversationId = currentChat.conversationId || String(currentChat.id);
    const unreadMessageIds = currentChat.msgs
      .filter((message) =>
        message.type === "in" &&
        /^[0-9a-f-]{36}$/i.test(message.id) &&
        !sentReadReceiptsRef.current.has(`${conversationId}:${message.id}`)
      )
      .map((message) => message.id);
    if (unreadMessageIds.length === 0) return;

    sendReadReceipts(conversationId, unreadMessageIds);
  }, [activeTab, isChatPaneVisible, isLoggedIn, currentUserId, currentChat.id, currentChat.conversationId, currentChat.msgs, currentChat.u, isCurrentChatRestricted, mobileChatOpen, sendReadReceipts]);
  useEffect(() => {
    const conversationId = currentChat.conversationId;
    const isMobile = window.matchMedia("(max-width: 820px)").matches;
    if (
      !isLoggedIn ||
      !currentUserId ||
      isOffline ||
      activeTab !== "chats" ||
      isCurrentChatRestricted ||
      !conversationId ||
      (isMobile && !mobileChatOpen) ||
      !isChatPaneVisible
    ) return;

    let cancelled = false;
    const firstPageKey = ["conversation-messages", conversationId, "latest"] as const;
    if (!queryClient.getQueryData<MessageHistoryPage>(firstPageKey)) {
      setLoadingMessagesConversationId(conversationId);
    }
    if (messageHistoryInitializedConversationRef.current !== conversationId) {
      messageHistoryInitializedConversationRef.current = conversationId;
      setFirstMessageItemIndex(1_000_000);
      setHasOlderMessages(false);
    }
    void queryClient.fetchQuery({
      queryKey: firstPageKey,
      queryFn: async () => {
        const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`);
        if (!response.ok) {
          throw new Error(`Could not load messages for conversation ${conversationId} (${response.status}).`);
        }
        return await response.json() as MessageHistoryPage;
      },
    })
      .then((result) => {
        if (cancelled || !Array.isArray(result.messages)) return;
        if (!messageHistoryCursorsRef.current.has(conversationId)) {
          const nextCursor = typeof result.nextCursor === "string" ? result.nextCursor : null;
          messageHistoryCursorsRef.current.set(conversationId, nextCursor);
        }
        setHasOlderMessages(messageHistoryCursorsRef.current.get(conversationId) !== null);
        const activeSchedules = result.messages.flatMap((message): ScheduledMessageItem[] => {
          if (
            message.status !== "scheduled" ||
            message.senderId !== currentUserId ||
            typeof message.id !== "string" ||
            typeof message.scheduledFor !== "string"
          ) return [];
          const scheduledTime = Date.parse(message.scheduledFor);
          if (!Number.isFinite(scheduledTime)) return [];
          const createdAt = message.timestamp ? Date.parse(message.timestamp) : Date.now();
          return [{
            id: message.id,
            conversationId: currentChat.id,
            serverConversationId: conversationId,
            chatName: currentChat.nick || currentChat.n,
            text: message.text ?? "",
            scheduledTime,
            createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
          }];
        });
        setScheduledMessages((previous) => [
          ...previous.filter((message) => message.conversationId !== currentChat.id),
          ...activeSchedules,
        ]);
        const loadedMessages = result.messages
          .map((message) => mapHistoryMessage(message, currentUserId))
          .filter((message): message is ChatMessage => message !== null);
        setChats((previous) => previous.map((chat) => {
          if (chat.conversationId !== conversationId) return chat;
          const localById = new Map(chat.msgs.map((message) => [message.id, message]));
          const loadedIds = new Set(loadedMessages.map((message) => message.id));
          const mergedMessages = loadedMessages.map((message) => ({
            ...localById.get(message.id),
            ...message,
          }));
          const otherLocalMessages = chat.msgs.filter(
            (message) => !loadedIds.has(message.id)
          );
          return {
            ...chat,
            msgs: [...mergedMessages, ...otherLocalMessages].sort((left, right) =>
              Date.parse(left.createdAt ?? "") - Date.parse(right.createdAt ?? "")
            ),
          };
        }));
        const incomingMessageIds = result.messages
          .filter((message) =>
            message.status !== "scheduled" &&
            message.senderId !== currentUserId &&
            typeof message.id === "string"
          )
          .map((message) => message.id)
          .filter((messageId): messageId is string => typeof messageId === "string");
        sendReadReceipts(conversationId, incomingMessageIds);
      })
      .catch((error: unknown) => {
        console.error("Could not mark visible conversation messages as read:", error);
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingMessagesConversationId((loadingConversationId) =>
            loadingConversationId === conversationId ? null : loadingConversationId
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab, currentChat.id, currentChat.conversationId, currentChat.n, currentChat.nick, currentUserId, isChatPaneVisible, isCurrentChatRestricted, isLoggedIn, isOffline, mobileChatOpen, queryClient, sendReadReceipts]);

  const loadOlderMessages = useCallback(async () => {
    const conversationId = currentChat.conversationId;
    const cursor = conversationId ? messageHistoryCursorsRef.current.get(conversationId) : null;
    if (
      !conversationId ||
      !cursor ||
      !hasOlderMessages ||
      olderMessagesLoadingRef.current.has(conversationId)
    ) return;

    olderMessagesLoadingRef.current.add(conversationId);
    const skeletonTimer = window.setTimeout(() => setShowOlderMessagesSkeleton(true), 350);
    try {
      const page = await queryClient.fetchQuery({
        queryKey: ["conversation-messages", conversationId, cursor],
        queryFn: async () => {
          const response = await fetch(
            `/api/conversations/${encodeURIComponent(conversationId)}/messages?cursor=${encodeURIComponent(cursor)}`,
          );
          if (!response.ok) {
            throw new Error(`Could not load earlier messages (${response.status}).`);
          }
          return await response.json() as MessageHistoryPage;
        },
      });
      if (!Array.isArray(page.messages)) return;
      const olderMessages = page.messages
        .map((message) => mapHistoryMessage(message, currentUserId ?? ""))
        .filter((message): message is ChatMessage => message !== null);
      setChats((previous) => previous.map((chat) => {
        if (chat.conversationId !== conversationId) return chat;
        const merged = new Map(olderMessages.map((message) => [message.id, message]));
        for (const message of chat.msgs) merged.set(message.id, message);
        return {
          ...chat,
          msgs: [...merged.values()].sort((left, right) =>
            Date.parse(left.createdAt ?? "") - Date.parse(right.createdAt ?? "")
          ),
        };
      }));
      if (olderMessages.length > 0) {
        setFirstMessageItemIndex((current) => current - olderMessages.length);
      }
      const nextCursor = typeof page.nextCursor === "string" ? page.nextCursor : null;
      messageHistoryCursorsRef.current.set(conversationId, nextCursor);
      setHasOlderMessages(page.hasMore === true && nextCursor !== null && nextCursor !== cursor);
    } catch (error) {
      console.error("Could not load earlier conversation messages:", error);
    } finally {
      window.clearTimeout(skeletonTimer);
      setShowOlderMessagesSkeleton(false);
      olderMessagesLoadingRef.current.delete(conversationId);
    }
  }, [currentChat.conversationId, currentUserId, hasOlderMessages, queryClient]);

  useEffect(() => {
    const sentinel = olderMessagesSentinelRef.current;
    if (!sentinel || !messagesScrollParent || !hasOlderMessages || isCurrentChatMessagesLoading) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadOlderMessages();
    }, {
      root: messagesScrollParent,
      rootMargin: "600px 0px 0px 0px",
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [firstMessageItemIndex, hasOlderMessages, isCurrentChatMessagesLoading, loadOlderMessages, messagesScrollParent]);

  useEffect(() => {
    setIsTyping(typingConversationIds.has(String(currentChat.conversationId || currentChat.id)));
  }, [currentChat.id, currentChat.conversationId, typingConversationIds]);
  const chatsRef = useRef(chats);
  const realtimeMessagesByConversationRef = useRef(new Map<string, Map<string, ChatMessage>>());
  const realtimeMessageIdentityRef = useRef(currentUserId);
  const realtimeConversationSubscriptionsRef = useRef(new Map<string, () => void>());
  const realtimeSubscriptionIdentityRef = useRef(currentUserId);
  const syncingConversationsRef = useRef(new Set<string>());
  useEffect(() => {
    chatsRef.current = chats;
  }, [chats]);
  const syncConversationMessages = useCallback(async (chat: ChatItem) => {
    const conversationId = chat.conversationId;
    if (!isLoggedIn || !currentUserId || !conversationId || chat.type === "locked") return;

    const knownMessages = chat.msgs.filter((message) => message.status !== "queued");
    const fallbackTimestamp = chat.msgs.some((message) => message.status === "queued")
      ? undefined
      : chat.lastMessageAt;
    let afterCursor = getMessageSyncCursor(knownMessages, fallbackTimestamp);
    const initialRequestIsDelta = afterCursor !== null;
    const rawMessages: NonNullable<MessageHistoryPage["messages"]> = [];
    if (syncingConversationsRef.current.has(conversationId)) return;
    syncingConversationsRef.current.add(conversationId);

    try {
      for (let pageIndex = 0; pageIndex < 20; pageIndex += 1) {
        const query = afterCursor
          ? `?after=${encodeURIComponent(encodeMessageSyncCursor(afterCursor))}`
          : "";
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/messages${query}`,
        );
        if (!response.ok) {
          throw new Error(`Could not sync messages for conversation ${conversationId} (${response.status}).`);
        }
        const page = await response.json() as MessageHistoryPage;
        if (!Array.isArray(page.messages)) break;
        rawMessages.push(...page.messages);

        const mappedMessages = page.messages
          .map((message) => mapHistoryMessage(message, currentUserId))
          .filter((message): message is ChatMessage => message !== null);
        if (mappedMessages.length > 0) {
          setChats((previous) => previous.map((current) => {
            if (current.conversationId !== conversationId) return current;
            const existingIds = new Set(current.msgs.map((message) => message.id));
            const additions = mappedMessages.filter((message) => !existingIds.has(message.id));
            if (additions.length === 0) return current;
            const latest = additions.at(-1)!;
            const focused = isChatPaneVisibleRef.current &&
              currentChatRef.current?.conversationId === conversationId;
            return {
              ...current,
              last: `${latest.type === "me" ? "You: " : ""}${latest.text}`,
              lastMessageAt: latest.createdAt,
              t: latest.createdAt
                ? formatConversationTimestamp(latest.createdAt, new Date())
                : current.t,
              u: focused
                ? current.u
                : current.u + additions.filter((message) => message.type === "in").length,
              msgs: [...current.msgs, ...additions].sort((left, right) =>
                Date.parse(left.createdAt ?? "") - Date.parse(right.createdAt ?? "")
              ),
            };
          }));
        }

        if (!initialRequestIsDelta || page.hasMore !== true || typeof page.nextCursor !== "string") break;
        const decoded = decodeMessageSyncCursor(page.nextCursor);
        if (!decoded) break;
        afterCursor = decoded;
      }

      const cachedPageKey = ["conversation-messages", conversationId, "latest"] as const;
      queryClient.setQueryData<MessageHistoryPage>(cachedPageKey, (previous) => {
        if (!previous || rawMessages.length === 0) return previous;
        const merged = new Map((previous.messages ?? []).map((message) => [message.id, message]));
        rawMessages.forEach((message) => {
          if (message.id) merged.set(message.id, message);
        });
        return {
          ...previous,
          messages: [...merged.values()].sort((left, right) =>
            Date.parse(left.timestamp ?? "") - Date.parse(right.timestamp ?? "")
          ),
        };
      });
    } catch (error) {
      console.error("Could not resync missed conversation messages:", error);
    } finally {
      syncingConversationsRef.current.delete(conversationId);
    }
  }, [currentUserId, isLoggedIn, queryClient]);

  const syncAllConversationsRef = useRef<() => void>(() => {});
  useEffect(() => {
    syncAllConversationsRef.current = () => {
      void (async () => {
        for (const chat of chatsRef.current) {
          if (chat.conversationId) await syncConversationMessages(chat);
        }
      })();
    };
  }, [syncConversationMessages]);

  useEffect(() => {
    const resyncWhenActive = () => {
      if (!navigator.onLine || document.visibilityState === "hidden") return;
      syncOfflineMessagesRef.current();
      if (!realtime.isConnectionOpen()) {
        realtime.reconnect();
        return;
      }
      syncAllConversationsRef.current();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") resyncWhenActive();
    };
    window.addEventListener("online", resyncWhenActive);
    document.addEventListener("visibilitychange", handleVisibility);

    let active = true;
    let removeAppStateListener: (() => void) | undefined;
    void CapacitorApp.addListener("appStateChange", ({ isActive }) => {
      if (isActive) resyncWhenActive();
    }).then((listener) => {
      if (active) removeAppStateListener = () => void listener.remove();
      else void listener.remove();
    }).catch((error: unknown) => {
      console.error("Could not register the app-resume sync handler:", error);
    });

    return () => {
      active = false;
      removeAppStateListener?.();
      window.removeEventListener("online", resyncWhenActive);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  useEffect(() => {
    if (realtimeMessageIdentityRef.current !== currentUserId) {
      realtimeMessageIdentityRef.current = currentUserId;
      realtimeMessagesByConversationRef.current.clear();
    }
  }, [currentUserId]);

  // Connect to Realtime Gateway when logged in
  useEffect(() => {
    if (isLoggedIn && userProfile.name) {
      const username = userProfile.user.replace(/^@/, "");
      realtime.connect({
        id: currentUserId || username.toLowerCase(),
        displayName: userProfile.name,
        username,
        avatar: userProfile.avatar || userProfile.name[0],
      });
    }
  }, [isLoggedIn, userProfile.avatar, userProfile.name, userProfile.user, currentUserId]);

  useEffect(() => {
    if (!isLoggedIn) {
      realtime.disconnect();
      realtimeMessagesByConversationRef.current.clear();
    }
  }, [isLoggedIn]);

  const conversationSubscriptionKey = [...new Set(
    chats.map((chat) => chat.conversationId).filter((id): id is string => Boolean(id)),
  )].sort().join("\u0000");
  useEffect(() => {
    if (isLoggedIn && realtime.isConnectionOpen()) {
      syncAllConversationsRef.current();
    }
  }, [conversationSubscriptionKey, isLoggedIn]);

  useEffect(() => {
    if (realtimeSubscriptionIdentityRef.current !== currentUserId) {
      realtimeSubscriptionIdentityRef.current = currentUserId;
      realtimeConversationSubscriptionsRef.current.forEach((leave) => leave());
      realtimeConversationSubscriptionsRef.current.clear();
    }
    if (!isLoggedIn) {
      realtimeConversationSubscriptionsRef.current.forEach((leave) => leave());
      realtimeConversationSubscriptionsRef.current.clear();
      realtimeMessagesByConversationRef.current.clear();
      return;
    }
    const activeConversationIds = new Set(
      conversationSubscriptionKey ? conversationSubscriptionKey.split("\u0000") : [],
    );
    for (const [conversationId, leave] of realtimeConversationSubscriptionsRef.current) {
      if (!activeConversationIds.has(conversationId)) {
        leave();
        realtimeConversationSubscriptionsRef.current.delete(conversationId);
      }
    }
    for (const conversationId of realtimeMessagesByConversationRef.current.keys()) {
      if (!activeConversationIds.has(conversationId)) {
        realtimeMessagesByConversationRef.current.delete(conversationId);
      }
    }
    for (const conversationId of activeConversationIds) {
      if (!realtimeConversationSubscriptionsRef.current.has(conversationId)) {
        realtimeConversationSubscriptionsRef.current.set(
          conversationId,
          realtime.subscribeConversation(conversationId),
        );
      }
    }
  }, [isLoggedIn, currentUserId, conversationSubscriptionKey]);
  useEffect(() => () => {
    realtimeConversationSubscriptionsRef.current.forEach((leave) => leave());
    realtimeConversationSubscriptionsRef.current.clear();
  }, []);
  useEffect(() => {
    const conversationId = currentChat.conversationId;
    if (
      !isLoggedIn ||
      !isChatPaneVisible ||
      isCurrentChatRestricted ||
      !conversationId
    ) return;
    realtime.send("chat:focus", { conversationId, focused: true }, conversationId, undefined, false);
    return () => {
      realtime.send("chat:focus", { conversationId, focused: false }, conversationId, undefined, false);
    };
  }, [
    currentChat.conversationId,
    isChatPaneVisible,
    isCurrentChatRestricted,
    isLoggedIn,
  ]);

  // Realtime Subscriptions (Chat, Typing, Reactions, Calls, Presence, Stories, Workspace)
  useEffect(() => {
    if (!isLoggedIn) return;

    const unsubConnection = realtime.subscribe("connection:ack", () => {
      syncAllConversationsRef.current();
    });
    const unsubConnectionRequest = realtime.subscribe("connection:request", (payload: any) => {
      const requestId = payload?.requestId;
      const sender = payload?.sender;
      if (
        typeof requestId !== "string" ||
        typeof sender?.id !== "string" ||
        typeof sender?.displayName !== "string" ||
        typeof sender?.username !== "string"
      ) return;

      const senderName = sender.displayName || sender.username;
      const senderUsername = `@${sender.username.replace(/^@/, "")}`;
      incomingRequestIdsRef.current.set(normalizeConnectionIdentity(senderName), requestId);
      incomingRequestIdsRef.current.set(normalizeConnectionIdentity(senderUsername), requestId);
      setRequests((previous) => previous.some(
        ([name]) => normalizeConnectionIdentity(name) === normalizeConnectionIdentity(senderName),
      ) ? previous : [...previous, [senderName, senderUsername]]);
      setConnectionRefreshVersion((version) => version + 1);
    });

    // 1. Realtime Chat Messages
    const unsubMsg = realtime.subscribe("chat:message", (msg: any) => {
      if (
        !msg ||
        typeof msg.id !== "string" ||
        typeof msg.conversationId !== "string" ||
        !msg.conversationId ||
        (msg.conversationType !== "direct" && msg.conversationType !== "group")
      ) return;
      const myUsername = userProfile.user.replace(/^@/, "").toLowerCase();
      if (
        (currentUserId && msg.senderId === currentUserId) ||
        (msg.senderUsername && String(msg.senderUsername).replace(/^@/, "").toLowerCase() === myUsername)
      ) return;
      const senderId = typeof msg.senderId === "string" ? msg.senderId : "";
      const senderUsername = typeof msg.senderUsername === "string"
        ? msg.senderUsername.replace(/^@/, "").toLowerCase()
        : "";
      const incomingConversationId = msg.conversationId;
      const incomingChat = chatsRef.current.find((chat) =>
        chat.conversationId === incomingConversationId
      );
      if (!incomingChat) return;
      const incomingType = incomingChat.type === "group" ||
        (incomingChat.type === "locked" && incomingChat.unlockedType === "group")
        ? "group"
        : "direct";
      if (
        incomingType !== msg.conversationType ||
        incomingChat.blocked ||
        (senderId && blockedPeerIdsRef.current.has(senderId))
      ) return;
      const messagesById = realtimeMessagesByConversationRef.current.get(incomingConversationId) ??
        new Map<string, ChatMessage>();
      if (messagesById.has(msg.id) || incomingChat.msgs.some((message) => message.id === msg.id)) return;

      const text = typeof msg.text === "string"
        ? msg.text
        : msg.image ? "📷 Photo" : msg.doc ? "📄 Document" : msg.audioUrl ? "🎤 Voice note" : "Message";
      const receivedAt = typeof msg.createdAt === "string" && !Number.isNaN(Date.parse(msg.createdAt))
        ? msg.createdAt
        : new Date().toISOString();
      const newMsg: ChatMessage = {
        id: msg.id,
        type: msg.pollData ? "poll" : "in",
        ...(senderId ? { senderId } : {}),
        ...(typeof msg.senderName === "string" ? { senderName: msg.senderName } : {}),
        ...(typeof msg.senderAvatar === "string" ? { senderAvatar: msg.senderAvatar } : {}),
        text,
        time: msg.time || getNow(),
        createdAt: receivedAt,
        image: msg.image,
        imageName: msg.imageName,
        doc: msg.doc,
        audioUrl: msg.audioUrl,
        audioName: msg.audioName,
        audioDuration: msg.audioDuration,
        attachments: msg.attachments,
        reactions: msg.reactions,
        replyTo: msg.replyTo,
        pollData: msg.pollData,
        linkPreviewDisabled: msg.linkPreviewDisabled === true,
        isForwarded: msg.isForwarded === true,
        forwardingCaption: typeof msg.forwardingCaption === "string" ? msg.forwardingCaption : undefined,
      };
      if (!isChatMuted(incomingChat)) {
        soundFx.playReceived();
        triggerHaptic(25);
      }
      messagesById.set(msg.id, newMsg);
      if (messagesById.size > 500) {
        const recentMessages = [...messagesById.entries()].slice(-250);
        messagesById.clear();
        recentMessages.forEach(([id, message]) => messagesById.set(id, message));
      }
      realtimeMessagesByConversationRef.current.set(incomingConversationId, messagesById);
      const isCurrentConversation = isChatPaneVisibleRef.current &&
        currentChatRef.current?.conversationId === incomingConversationId;
      setChats((previous) => updateConversationForIncomingMessage(
        previous,
        {
          id: msg.id,
          conversationId: incomingConversationId,
          conversationType: msg.conversationType,
          text,
        },
        newMsg,
        {
          currentConversationId: currentChatRef.current?.conversationId,
          isVisible: isCurrentConversation,
          unreadIncrement: isChatMuted(incomingChat) ? 0 : 1,
          timestamp: receivedAt,
          timestampLabel: formatConversationTimestamp(receivedAt, new Date()),
        },
      ));

      realtime.sendStatus(newMsg.id, incomingConversationId, "delivered");
    });

    const unsubEdit = realtime.subscribe("chat:edit", (payload: any) => {
      if (typeof payload?.messageId !== "string" || typeof payload.text !== "string") return;
      setChats((previous) => previous.map((chat) => {
        const hasMessage = chat.msgs.some((message) => message.id === payload.messageId);
        if (!hasMessage) return chat;
        const messages = chat.msgs.map((message) =>
          message.id === payload.messageId
            ? { ...message, text: payload.text, isEdited: true }
            : message
        );
        const isLastMessage = chat.msgs[chat.msgs.length - 1]?.id === payload.messageId;
        return {
          ...chat,
          msgs: messages,
          ...(isLastMessage
            ? { last: `${messages[messages.length - 1]?.type === "me" ? "You: " : ""}${payload.text}` }
            : {}),
        };
      }));
    });

    const unsubDelete = realtime.subscribe("chat:delete", (payload: any) => {
      if (typeof payload?.messageId !== "string") return;
      setChats((previous) => previous.map((chat) => {
        const existingMessage = chat.msgs.find((message) => message.id === payload.messageId);
        if (!existingMessage) return chat;
        const isLastMessage = chat.msgs[chat.msgs.length - 1]?.id === payload.messageId;
        if (payload.ghostUnsend) {
          const messages = chat.msgs.filter((message) => message.id !== payload.messageId);
          const lastMessage = messages[messages.length - 1];
          return {
            ...chat,
            msgs: messages,
            ...(isLastMessage
              ? { last: lastMessage ? `${lastMessage.type === "me" ? "You: " : ""}${lastMessage.text}` : "Chat started" }
              : {}),
          };
        }
        const deletedText = payload.moderated
          ? "This message was removed by a group moderator"
          : "This message was deleted";
        const messages = chat.msgs.map((message) =>
          message.id === payload.messageId
            ? { ...message, text: deletedText, isDeleted: true, image: undefined, doc: undefined, audioUrl: undefined, contact: undefined, pollData: undefined }
            : message
        );
        return {
          ...chat,
          msgs: messages,
          ...(isLastMessage ? { last: deletedText } : {}),
        };
      }));
    });

    // 2. Realtime Typing Indicators
    const unsubTyping = realtime.subscribe("chat:typing", (payload: any) => {
      if (!payload) return;
      const target = payload.conversationId || payload.user?.name;
      if (!target) return;
      const targetId = String(target);
      setTypingConversationIds((previous) => {
        const next = new Set(previous);
        if (payload.isTyping) next.add(targetId);
        else next.delete(targetId);
        return next;
      });
      if (
        currentChatRef.current &&
        (currentChatRef.current.n.toLowerCase() === String(target).toLowerCase() ||
          String(currentChatRef.current.id) === String(target) ||
          currentChatRef.current.conversationId === String(target))
      ) {
        setIsTyping(Boolean(payload.isTyping));
      }
    });

    // 3. Realtime Reactions
    const unsubReaction = realtime.subscribe("chat:reaction", (payload: any) => {
      if (!payload || !payload.messageId) return;
      const { messageId, emoji } = payload;
      const reactorId = String(payload.userId || payload.user || "someone");
      const reactionKey = reactorId === currentUserId ? "me" : reactorId;
      setChats((prev) =>
        prev.map((c) => {
          let updated = false;
          const msgs = c.msgs.map((m) => {
            if (m.id === messageId) {
              updated = true;
              const rx = { ...(m.reactions || {}) };
              if (payload.isReacting === false || !emoji) {
                delete rx[reactionKey];
              } else {
                rx[reactionKey] = emoji;
              }
              return { ...m, reactions: rx };
            }
            return m;
          });
          return updated ? { ...c, msgs } : c;
        })
      );
      if (emoji && isRemoteReaction(reactorId, currentUserId, payload.isSelfEcho === true)) {
        soundFx.playReaction();
        triggerBubbleReaction(messageId, emoji);
      }
    });

    // Poll Vote Realtime Sync
    const unsubPollVote = realtime.subscribe("chat:poll_vote", (payload: any) => {
      if (!payload || typeof payload.messageId !== "string") return;
      const { messageId, optionId, user } = payload;
      const pollData = normalizePollData(payload.poll);
      setChats((prev) =>
        prev.map((chat) => ({
          ...chat,
          msgs: chat.msgs.map((message) => {
            if (message.id !== messageId || !message.pollData) return message;
            if (pollData) return { ...message, pollData };
            if (typeof optionId !== "string" || typeof user !== "string") return message;

            const options = message.pollData.options.map((option) => {
              const hasVoted = option.votes.includes(user);
              if (option.id === optionId) {
                return {
                  ...option,
                  votes: hasVoted ? option.votes.filter((voter) => voter !== user) : [...option.votes, user],
                };
              }
              if (!message.pollData?.multiple) {
                return { ...option, votes: option.votes.filter((voter) => voter !== user) };
              }
              return option;
            });
            return { ...message, pollData: { ...message.pollData, options } };
          }),
        }))
      );
      if (pollData || typeof optionId === "string") soundFx.playReaction();
    });

    // 4. Realtime Status / Receipts
    const updateMessageStatuses = (messageIds: string[], status: ChatMessage["status"]) => {
      if (messageIds.length === 0) return;
      setChats((prev) =>
        prev.map((c) => ({
          ...c,
          msgs: c.msgs.map((m) =>
            messageIds.includes(m.id) ? { ...m, status } : m
          ),
        }))
      );
    };

    const unsubStatus = realtime.subscribe("chat:status", (payload: any) => {
      if (!payload?.messageId || !["sent", "delivered", "read"].includes(payload.status)) return;
      updateMessageStatuses([String(payload.messageId)], payload.status);
    });
    const unsubSent = realtime.subscribe("chat:sent", (payload: any) => {
      if (!payload?.messageId) return;
      updateMessageStatuses([String(payload.messageId)], "sent");
    });
    const unsubDelivered = realtime.subscribe("chat:delivered", (payload: any) => {
      if (!payload?.messageId) return;
      updateMessageStatuses([String(payload.messageId)], "delivered");
    });
    const unsubRead = realtime.subscribe("chat:read", (payload: any) => {
      if (!Array.isArray(payload?.messageIds)) return;
      const status = payload.status === "delivered" ? "delivered" : "read";
      updateMessageStatuses(
        payload.messageIds.filter((id: unknown): id is string => typeof id === "string"),
        status,
      );
    });
    const unsubDisappearing = realtime.subscribe("chat:disappearing", (payload: any) => {
      if (
        typeof payload?.conversationId !== "string" ||
        !Number.isInteger(payload.hours) ||
        payload.hours < 0 ||
        payload.hours > 720
      ) return;
      setChats((previous) => previous.map((chat) =>
        chat.conversationId === payload.conversationId
          ? { ...chat, disappearingTimerHours: payload.hours }
          : chat
      ));
    });

    // 5. Realtime Call Invites
    const unsubCallInvite = realtime.subscribe("call:invite", (payload: any) => {
      if (!payload) return;
      const caller = payload.fromUser?.displayName || payload.callerName || payload.from || "Incoming Call";
      if (caller.toLowerCase() === userProfile.name.toLowerCase()) return;

      currentCallIdRef.current = payload.callId;
      finalizedCallIdRef.current = null;
      const callerUserId = typeof payload.fromUser?.id === "string" ? payload.fromUser.id : undefined;
      const callerAvatar = typeof payload.fromUser?.avatar === "string" ? payload.fromUser.avatar : undefined;
      setCallParticipants(
        currentUserId && callerUserId
          ? [
              { id: currentUserId, displayName: userProfile.name, avatar: "" },
              {
                id: callerUserId,
                displayName: caller,
                avatar: callerAvatar || "",
              },
            ]
          : [],
      );
      const nextIncomingCall = {
        callId: payload.callId,
        callerName: caller,
        type: payload.type || (payload.isVideo ? "video" : "voice"),
        ...(callerUserId ? { callerUserId } : {}),
        ...(callerAvatar ? { callerAvatar } : {}),
      };
      incomingCallRef.current = nextIncomingCall;
      setIncomingCall(nextIncomingCall);
      incomingRingCleanupRef.current = soundFx.startIncomingCallRinging();
      triggerHaptic([200, 150, 200, 150, 300]);
    });

    // 6. Realtime Call Acceptance
    const unsubCallAccept = realtime.subscribe("call:accept", (payload: any) => {
      if (!payload?.callId || payload.callId !== currentCallIdRef.current) return;
      setActiveCall((prev) => (prev ? { ...prev, status: "connected" } : null));
      if (!callIntervalRef.current) {
        callIntervalRef.current = setInterval(() => {
          setActiveCall((prev) => (prev ? { ...prev, duration: prev.duration + 1 } : null));
        }, 1000);
      }
    });

    const unsubCallParticipants = realtime.subscribe("call:participants", (payload: any) => {
      if (
        payload?.callId !== currentCallIdRef.current ||
        !Array.isArray(payload.participants)
      ) return;
      setCallParticipants(payload.participants.filter((participant: any) =>
        participant &&
        typeof participant.id === "string" &&
        typeof participant.displayName === "string" &&
        typeof participant.avatar === "string"
      ));
    });

    const unsubCallResumeReady = realtime.subscribe("call:resume:ready", (payload: any) => {
      if (!payload?.callId || payload.callId !== currentCallIdRef.current) return;
      const resumedCall = activeCallRef.current;
      if (!resumedCall || resumedCall.callId !== payload.callId) return;

      const accepted = payload.accepted === true;
      setActiveCall((prev) => prev?.callId === payload.callId
        ? { ...prev, status: accepted ? "connected" : "ringing", resumePending: false }
        : prev);
      if (accepted && !callIntervalRef.current) {
        callIntervalRef.current = setInterval(() => {
          setActiveCall((prev) => (prev ? { ...prev, duration: prev.duration + 1 } : null));
        }, 1000);
      }
    });

    const unsubCallResumeUnavailable = realtime.subscribe(
      "call:resume:unavailable",
      (payload: any) => {
        if (!payload?.callId || payload.callId !== currentCallIdRef.current) return;
        showToast(payload.reason || "This call ended while you were away.");
        endActiveCallRef.current(false, "completed");
      },
    );

    const unsubCallUnavailable = realtime.subscribe("call:unavailable", (payload: any) => {
      if (!payload?.callId || payload.callId !== currentCallIdRef.current) return;
      showToast(payload.reason || "This person is unavailable.");
      endActiveCallRef.current(false, "missed");
    });

    // 7. Realtime Call Decline & Hangup
    const unsubCallDecline = realtime.subscribe("call:decline", (payload: any) => {
      if (!payload?.callId || payload.callId !== currentCallIdRef.current) return;
      soundFx.playCallEnd();
      endActiveCallRef.current(false, "declined");
      showToast("Call declined");
    });

    const unsubCallHangup = realtime.subscribe("call:hangup", (payload: any) => {
      if (!payload?.callId || payload.callId !== currentCallIdRef.current) return;
      if (incomingRingCleanupRef.current) {
        incomingRingCleanupRef.current();
        incomingRingCleanupRef.current = null;
      }
      const ringingCall = incomingCallRef.current;
      if (ringingCall?.callId === payload.callId) {
        const callerChat = findChatForCaller(
          chatsRef.current,
          ringingCall.callerUserId,
          ringingCall.callerName,
        );
        const saveCallRecord = persistCallRecordRef.current;
        if (saveCallRecord) {
          void saveCallRecord({
            callId: ringingCall.callId,
            peerName: ringingCall.callerName,
            ...(ringingCall.callerUserId ? {
              peerUserId: ringingCall.callerUserId,
              initiatorUserId: ringingCall.callerUserId,
            } : {}),
            ...(callerChat?.conversationId ? { conversationId: callerChat.conversationId } : {}),
            type: ringingCall.type,
            direction: "incoming",
            status: "missed",
            durationSeconds: 0,
          }).catch((error: unknown) => {
            console.error("Could not save missed call", error);
            showToast("Missed call, but call history could not be saved.");
          });
        } else {
          console.error("Call history persistence is not ready.");
          showToast("Missed call, but call history could not be saved.");
        }
      }
      incomingCallRef.current = null;
      setIncomingCall(null);
      soundFx.playCallEnd();
      endActiveCallRef.current(false);
      setCallParticipants([]);
    });

    // 9. Realtime Online Presence (Live WebSocket Sync)
    const unsubPresence = realtime.subscribe("presence:update", (payload: any) => {
      if (!payload) return;
      const onlineSet = new Set<string>();

      if (Array.isArray(payload.onlineUsers)) {
        payload.onlineUsers.forEach((u: any) => {
          if (u.displayName) onlineSet.add(u.displayName.toLowerCase().trim());
          if (u.username) onlineSet.add(u.username.toLowerCase().replace("@", "").trim());
          if (u.name) onlineSet.add(u.name.toLowerCase().trim());
          if (u.userId) onlineSet.add(String(u.userId).toLowerCase().trim());
        });
      } else if (payload.userId) {
        if (payload.online) {
          onlineSet.add(String(payload.userId).toLowerCase().trim());
          if (payload.username) onlineSet.add(String(payload.username).toLowerCase().replace("@", "").trim());
          if (payload.displayName) onlineSet.add(String(payload.displayName).toLowerCase().trim());
        }
      }

      setOnlineUsersSet(onlineSet);

      setChats((prev) =>
        prev.map((c) => {
          if (c.type === "group") {
            const onlineCount = getOnlineGroupMemberCount(c.members, onlineSet);
            return { ...c, on: onlineCount > 0 ? 1 : 0, stat: formatGroupOnlineCount(onlineCount) };
          }
          const isOnline = [c.peerUserId, c.peerUsername, c.n, c.nick].some((identity) =>
            Boolean(identity && onlineSet.has(identity.toLowerCase().replace(/^@/, "").trim()))
          );
          return {
            ...c,
            on: isOnline ? 1 : 0,
            stat: isOnline ? "Online" : "Offline",
            ...(!isOnline && c.on === 1 ? { lastSeen: new Date().toISOString() } : {}),
          };
        })
      );

      setConnectionsList((prev) =>
        prev.map(([name]) => {
          const isOnline = onlineSet.has(name.toLowerCase().trim());
          return [name, isOnline ? 1 : 0, isOnline ? "Online" : "Offline"];
        })
      );
    });

    // 10. Realtime Stories
    const unsubStoryPost = realtime.subscribe("story:post", (payload: any) => {
      if (typeof payload?.author !== "string" || !payload.story) return;
      if (typeof payload.playbackUrl === "string" && typeof payload.story.id === "string") {
        setStoryPlaybackUrls((previous) => ({
          ...previous,
          [payload.story.id]: payload.playbackUrl,
        }));
      }
      const author = payload.author.trim();
      const authorId = typeof payload.authorId === "string" ? payload.authorId : undefined;
      const authorUsername = typeof payload.authorUsername === "string" ? payload.authorUsername : undefined;
      if (
        !author ||
        (currentUserId && authorId === currentUserId) ||
        [author, authorUsername].some((identity) => ownStoryNames.has(normalizeStoryOwner(identity)))
      ) {
        return;
      }

      setStories((prev) => {
        const idx = prev.findIndex((story) =>
          Boolean(authorId && story.userId === authorId) ||
          normalizeStoryOwner(story.n) === normalizeStoryOwner(author)
        );
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = {
            ...updated[idx]!,
            seen: false,
            ...(authorId ? { userId: authorId } : {}),
            ...(authorUsername ? { username: authorUsername } : {}),
            sl: [payload.story, ...updated[idx]!.sl],
          };
          return updated;
        } else {
          return [
            ...prev,
            {
              n: author,
              ...(authorId ? { userId: authorId } : {}),
              ...(authorUsername ? { username: authorUsername } : {}),
              seen: false,
              sl: [payload.story],
            },
          ];
        }
      });
      showToast(author + " shared a new story!");
    });

    const unsubStoryReaction = realtime.subscribe("story:reaction", (payload: any) => {
      if (!payload || !payload.author) return;
      const isTargetAuthor =
        (payload.authorId && payload.authorId === currentUserId) ||
        (payload.authorUsername && payload.authorUsername.toLowerCase() === userProfile.username.toLowerCase()) ||
        (payload.author && payload.author.toLowerCase() === userProfile.name.toLowerCase());
      if (!isTargetAuthor) return;

      setStories((prev) =>
        prev.map((s) => {
          if (s.me) {
            const sl = [...s.sl];
            const targetSlideIdx = typeof payload.slideIndex === "number" && sl[payload.slideIndex]
              ? payload.slideIndex
              : (payload.slideId ? sl.findIndex((slide) => slide.id === payload.slideId) : 0);
            const targetIdx = targetSlideIdx >= 0 && sl[targetSlideIdx] ? targetSlideIdx : 0;
            if (sl[targetIdx]) {
              const currentSlide = sl[targetIdx]!;
              const viewerName = (payload.viewer || "Friend").trim();
              const viewers = [...(currentSlide.viewers || [])];
              const existingIdx = viewers.findIndex(
                (v) => (payload.viewerId && v.id === payload.viewerId) || v.name.trim().toLowerCase() === viewerName.toLowerCase()
              );
              if (existingIdx >= 0) {
                // Update existing viewer's reaction - only 1 reaction per user counted
                viewers[existingIdx] = {
                  ...viewers[existingIdx]!,
                  avatar: payload.viewerAvatar || viewers[existingIdx]!.avatar,
                  reaction: payload.emoji,
                  replyText: payload.replyText ?? viewers[existingIdx]!.replyText,
                  time: "Just now",
                };
              } else {
                viewers.unshift({
                  id: payload.viewerId,
                  name: viewerName,
                  username: payload.viewerUsername,
                  avatar: payload.viewerAvatar,
                  time: "Just now",
                  reaction: payload.emoji,
                  replyText: payload.replyText,
                });
              }
              sl[targetIdx] = { ...currentSlide, viewers };
            }
            return { ...s, sl };
          }
          return s;
        })
      );
      soundFx.playReaction();
      showToast((payload.viewer || "Friend") + (payload.replyText ? ` replied: "${payload.replyText}"` : ` reacted ${payload.emoji || ""}`));
    });

    const unsubStoryView = realtime.subscribe("story:view", (payload: any) => {
      if (!payload || !payload.storyId) return;
      const isTargetAuthor =
        (payload.authorId && payload.authorId === currentUserId) ||
        (payload.authorUsername && payload.authorUsername.toLowerCase() === userProfile.username.toLowerCase()) ||
        (payload.author && payload.author.toLowerCase() === userProfile.name.toLowerCase());
      if (!isTargetAuthor) return;

      setStories((prev) =>
        prev.map((s) => {
          if (s.me) {
            const sl = s.sl.map((slide) => {
              if (slide.id === payload.storyId) {
                const viewerName = (payload.viewer || "Friend").trim();
                const viewers = [...(slide.viewers || [])];
                const existingIdx = viewers.findIndex(
                  (v) => (payload.viewerId && v.id === payload.viewerId) || v.name.trim().toLowerCase() === viewerName.toLowerCase()
                );
                if (existingIdx === -1) {
                  viewers.unshift({
                    id: payload.viewerId,
                    name: viewerName,
                    username: payload.viewerUsername,
                    avatar: payload.viewerAvatar,
                    time: "Just now",
                  });
                  return { ...slide, viewers };
                }
              }
              return slide;
            });
            return { ...s, sl };
          }
          return s;
        })
      );
    });

    // 11. Realtime Whiteboard & Workspace
    const unsubWhiteboard = realtime.subscribe("whiteboard:stroke", (payload: any) => {
      const canvas = canvasRef.current;
      if (
        !payload ||
        payload.workspaceId !== workspaceId ||
        !canvas ||
        !payload.points ||
        payload.points.length < 2
      ) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const points = payload.normalized
        ? payload.points.map((point: { x: number; y: number }) => ({
            x: point.x * canvas.width,
            y: point.y * canvas.height,
          }))
        : payload.points;
      ctx.save();
      ctx.globalCompositeOperation = payload.tool === "er" ? "destination-out" : "source-over";
      ctx.globalAlpha = payload.tool === "hl" ? 0.35 : 1;
      ctx.strokeStyle = payload.color || "#12a67a";
      ctx.lineWidth = payload.width || 4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.stroke();
      ctx.restore();
      if (payload.isEnd !== false) persistWhiteboard(canvas);
    });

    const unsubWhiteboardClear = realtime.subscribe("whiteboard:clear", (payload: any) => {
      if (!payload || payload.workspaceId !== workspaceId) return;
      clearPersistedWhiteboard();
      updateWhiteboardSnapshot(null);
      if (canvasRef.current) {
        const ctx = canvasRef.current.getContext("2d");
        if (ctx) ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      }
    });

    const unsubWhiteboardSnapshot = realtime.subscribe("whiteboard:snapshot", (payload: any) => {
      if (
        payload?.workspaceId === workspaceId &&
        typeof payload.snapshot === "string" &&
        payload.snapshot.startsWith("data:image/png;base64,")
      ) {
        updateWhiteboardSnapshot(payload.snapshot);
      }
    });

    const unsubNotes = realtime.subscribe("collab:notes", (payload: any) => {
      if (payload?.workspaceId === workspaceId && typeof payload.content === "string") {
        setWsNotes(payload.content);
      }
    });

    const unsubTask = realtime.subscribe("collab:task", (payload: any) => {
      if (payload?.workspaceId !== workspaceId) return;
      if (Array.isArray(payload?.tasks)) {
        const tasks = payload.tasks.filter(
          (task: unknown): task is [string, boolean] =>
            Array.isArray(task) && typeof task[0] === "string" && typeof task[1] === "boolean"
        );
        setWsTasks(tasks);
      } else if (payload && payload.taskId) {
        setWsTasks((prev) =>
          prev.map(([text, done]) => (text === payload.taskId ? [text, payload.completed] : [text, done]))
        );
      }
    });
    const unsubSticky = realtime.subscribe("collab:sticky", (payload: any) => {
      if (payload?.workspaceId !== workspaceId) return;
      if (Array.isArray(payload?.cards)) {
        const cards = payload.cards.filter(
          (card: unknown): card is StickyCard =>
            Boolean(
              card &&
              typeof card === "object" &&
              "id" in card && typeof card.id === "number" &&
              "x" in card && typeof card.x === "number" &&
              "y" in card && typeof card.y === "number" &&
              "text" in card && typeof card.text === "string" &&
              "bg" in card && typeof card.bg === "string"
            )
        );
        setStickyCards(cards);
      } else if (
        payload?.action === "move" &&
        typeof payload.id === "number" &&
        Number.isFinite(payload.x) &&
        Number.isFinite(payload.y)
      ) {
        setStickyCards((prev) =>
          prev.map((card) =>
            card.id === payload.id ? { ...card, x: payload.x, y: payload.y } : card
          )
        );
      }
    });

    const unsubGameInvitation = realtime.subscribe("game:invitation", (payload: any) => {
      if (
        typeof payload?.inviteId !== "string" ||
        payload.gameType !== "tic-tac-toe" ||
        typeof payload.fromUser?.id !== "string"
      ) return;
      const invitation: GameInvitation = {
        inviteId: payload.inviteId,
        gameType: "tic-tac-toe",
        fromUser: {
          id: payload.fromUser.id,
          displayName: typeof payload.fromUser.displayName === "string"
            ? payload.fromUser.displayName
            : "ConnectSphere user",
          username: typeof payload.fromUser.username === "string" ? payload.fromUser.username : "",
          ...(typeof payload.fromUser.avatar === "string" ? { avatar: payload.fromUser.avatar } : {}),
        },
      };
      if (receivedGameInviteIdsRef.current.has(invitation.inviteId)) return;
      receivedGameInviteIdsRef.current.add(invitation.inviteId);
      if (receivedGameInviteIdsRef.current.size > 100) {
        const oldestInviteId = receivedGameInviteIdsRef.current.values().next().value;
        if (oldestInviteId) receivedGameInviteIdsRef.current.delete(oldestInviteId);
      }
      soundFx.playReceived();
      setGameInvitations((previous) =>
        previous.some((item) => item.inviteId === invitation.inviteId)
          ? previous
          : [...previous, invitation]
      );
      showToast(`${invitation.fromUser.displayName} invited you to Tic-Tac-Toe.`);
    });

    const unsubGameInviteSent = realtime.subscribe("game:invite:sent", (payload: any) => {
      if (typeof payload?.targetUserId !== "string") return;
      setGameInviteStatuses((previous) => ({ ...previous, [payload.targetUserId]: "Sent" }));
      showToast(payload.isOnline === false
        ? "Invitation queued. They’ll receive it when they come online."
        : "Game invitation sent.");
    });

    const unsubGameInviteError = realtime.subscribe("game:invite:error", (payload: any) => {
      if (typeof payload?.targetUserId === "string") {
        setGameInviteStatuses((previous) => {
          const next = { ...previous };
          delete next[payload.targetUserId];
          return next;
        });
      }
      showToast(typeof payload?.message === "string" ? payload.message : "The game invitation could not be sent.");
    });

    const unsubGameInviteDeclined = realtime.subscribe("game:invite:declined", (payload: any) => {
      if (typeof payload?.targetUserId === "string") {
        setGameInviteStatuses((previous) => {
          const next = { ...previous };
          delete next[payload.targetUserId];
          return next;
        });
      }
      showToast(`${payload?.user?.displayName || "The user"} declined the game invitation.`);
    });

    const unsubGameInviteExpired = realtime.subscribe("game:invite:expired", (payload: any) => {
      if (typeof payload?.targetUserId === "string") {
        setGameInviteStatuses((previous) => {
          const next = { ...previous };
          delete next[payload.targetUserId];
          return next;
        });
      }
      if (typeof payload?.inviteId === "string") {
        setGameInvitations((previous) => previous.filter((invite) => invite.inviteId !== payload.inviteId));
      }
      showToast("The game invitation expired.");
    });

    const applyTicTacToeState = (payload: any) => {
      const isPlayer = (player: any): player is GameZonePlayer =>
        Boolean(
          player &&
          typeof player.id === "string" &&
          typeof player.displayName === "string" &&
          typeof player.username === "string"
        );
      if (
        typeof payload?.gameId !== "string" ||
        !Array.isArray(payload.board) ||
        payload.board.length !== 9 ||
        !payload.board.every((mark: unknown) => mark === null || mark === "X" || mark === "O") ||
        !isPlayer(payload.players?.X) ||
        !isPlayer(payload.players?.O) ||
        !(payload.currentTurnUserId === null || typeof payload.currentTurnUserId === "string") ||
        !(payload.winnerUserId === null || typeof payload.winnerUserId === "string") ||
        typeof payload.isDraw !== "boolean"
      ) return;
      const pairKey = JSON.stringify([payload.players.X.id, payload.players.O.id].sort());
      let trackedScore = ticTacToeScoreRef.current;
      if (!trackedScore || trackedScore.pairKey !== pairKey) {
        trackedScore = {
          pairKey,
          score: {
            winsByPlayerId: {
              [payload.players.X.id]: 0,
              [payload.players.O.id]: 0,
            },
            draws: 0,
          },
        };
        ticTacToeScoreRef.current = trackedScore;
        ticTacToeScoredGamesRef.current.clear();
        setTicTacToeScore(trackedScore.score);
      }
      const moveCount = payload.board.filter((mark: "X" | "O" | null) => mark !== null).length;
      const previousSoundState = ticTacToeSoundStateRef.current;
      if (previousSoundState?.gameId === payload.gameId && moveCount > previousSoundState.moveCount) {
        for (let move = previousSoundState.moveCount; move < moveCount; move += 1) {
          soundFx.playReaction();
        }
      }
      ticTacToeSoundStateRef.current = { gameId: payload.gameId, moveCount };
      if (
        (payload.winnerUserId || payload.isDraw) &&
        !ticTacToeScoredGamesRef.current.has(payload.gameId)
      ) {
        ticTacToeScoredGamesRef.current.add(payload.gameId);
        const nextScore: TicTacToeScore = {
          winsByPlayerId: { ...trackedScore.score.winsByPlayerId },
          draws: trackedScore.score.draws,
        };
        if (payload.winnerUserId) {
          nextScore.winsByPlayerId[payload.winnerUserId] =
            (nextScore.winsByPlayerId[payload.winnerUserId] || 0) + 1;
          soundFx.playCallConnect();
        } else {
          nextScore.draws += 1;
        }
        trackedScore = { ...trackedScore, score: nextScore };
        ticTacToeScoreRef.current = trackedScore;
        setTicTacToeScore(nextScore);
      }
      setTicTacToeGame({
        gameId: payload.gameId,
        board: payload.board,
        players: { X: payload.players.X, O: payload.players.O },
        currentTurnUserId: payload.currentTurnUserId,
        winnerUserId: payload.winnerUserId,
        isDraw: payload.isDraw,
      });
      if (typeof payload.inviteId === "string") {
        setGameInvitations((previous) =>
          previous.filter((invite) => invite.inviteId !== payload.inviteId)
        );
        setGameInviteStatuses({});
        showToast("Tic-Tac-Toe match started.");
      }
    };

    const unsubGameStarted = realtime.subscribe("game:started", applyTicTacToeState);
    const unsubGameState = realtime.subscribe("game:state", applyTicTacToeState);
    const unsubGameMoveError = realtime.subscribe("game:move:error", (payload: any) => {
      showToast(typeof payload?.message === "string" ? payload.message : "That move could not be played.");
    });
    const unsubGameOpponentLeft = realtime.subscribe("game:opponent-left", (payload: any) => {
      if (payload?.gameId === ticTacToeGame?.gameId) setTicTacToeGame(null);
      showToast("Your opponent left the game.");
    });

    return () => {
      unsubConnection();
      unsubConnectionRequest();
      unsubMsg();
      unsubEdit();
      unsubDelete();
      unsubTyping();
      unsubReaction();
      unsubPollVote();
      unsubStatus();
      unsubSent();
      unsubDelivered();
      unsubRead();
      unsubDisappearing();
      unsubCallInvite();
      unsubCallAccept();
      unsubCallParticipants();
      unsubCallResumeReady();
      unsubCallResumeUnavailable();
      unsubCallUnavailable();
      unsubCallDecline();
      unsubCallHangup();
      unsubPresence();
      unsubStoryPost();
      unsubStoryReaction();
      unsubStoryView();
      unsubWhiteboard();
      unsubWhiteboardClear();
      unsubWhiteboardSnapshot();
      unsubNotes();
      unsubTask();
      unsubSticky();
      unsubGameInvitation();
      unsubGameInviteSent();
      unsubGameInviteError();
      unsubGameInviteDeclined();
      unsubGameInviteExpired();
      unsubGameStarted();
      unsubGameState();
      unsubGameMoveError();
      unsubGameOpponentLeft();
    };
  }, [
    isLoggedIn,
    userProfile.name,
    userProfile.user,
    userProfile.email,
    currentUserId,
    platformUsers,
    workspaceId,
    ticTacToeGame?.gameId,
    persistWhiteboard,
    clearPersistedWhiteboard,
    updateWhiteboardSnapshot,
  ]);

  useEffect(() => {
    if (!isLoggedIn || !currentUserId || !activeCall?.resumePending) return;
    if (activeCall.ownerUserId !== currentUserId) return;

    let cancelled = false;
    let retryTimer: number | null = null;
    const resumeCall = () => {
      void realtime.waitUntilConnected(5000).then(() => {
        if (cancelled || currentCallIdRef.current !== activeCall.callId) return;
        if (!realtime.sendCallResume(activeCall.callId)) {
          retryTimer = window.setTimeout(resumeCall, 800);
        }
      }).catch((error: unknown) => {
        if (cancelled) return;
        console.warn("Waiting to reconnect the active call.", error);
        retryTimer = window.setTimeout(resumeCall, 1000);
      });
    };
    resumeCall();

    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [isLoggedIn, currentUserId, activeCall?.callId, activeCall?.ownerUserId, activeCall?.resumePending]);

  // Schedule expiry at the next message deadline instead of scanning every chat each second.
  useEffect(() => {
    let nextExpiry = Number.POSITIVE_INFINITY;
    for (const chat of chats) {
      for (const message of chat.msgs) {
        if (message.expiresAt && message.expiresAt < nextExpiry) {
          nextExpiry = message.expiresAt;
        }
      }
    }
    if (!Number.isFinite(nextExpiry)) return;

    const worker = window.setTimeout(() => {
      const now = Date.now();
      setChats((previous) => {
        let changed = false;
        const next = previous.map((chat) => {
          const alive = chat.msgs.filter((message) => !message.expiresAt || message.expiresAt > now);
          if (alive.length === chat.msgs.length) return chat;
          changed = true;
          return {
            ...chat,
            msgs: alive,
            last: alive.length > 0 ? (alive[alive.length - 1]?.text || "Messages expired") : "Messages expired",
          };
        });
        return changed ? next : previous;
      });
    }, Math.max(0, nextExpiry - Date.now()));

    return () => window.clearTimeout(worker);
  }, [chats]);

  // Open chats at the latest message; follow updates only when near the bottom.
  useLayoutEffect(() => {
    const previousTarget = previousMessageScrollTargetRef.current;
    const lastMessageId = currentChat.msgs.at(-1)?.id;
    const isVisible = activeTab === "chats" && isChatPaneVisible;
    const becameVisible = isVisible && !previousTarget?.isVisible;
    const forceScrollToLatest =
      !previousTarget ||
      previousTarget.chatId !== currentChat.id ||
      becameVisible;
    const typingStarted = isTyping && !previousTarget?.isTyping;
    const shouldFollowMessageList = previousTarget
      ? shouldFollowMessageListChange({
          previousMessageCount: previousTarget.messageCount,
          messageCount: currentChat.msgs.length,
          previousLastMessageId: previousTarget.lastMessageId,
          lastMessageId,
          isNearBottom: isNearBottomRef.current,
        })
      : false;
    const shouldScroll =
      forceScrollToLatest ||
      (typingStarted && isNearBottomRef.current) ||
      shouldFollowMessageList;
    previousMessageScrollTargetRef.current = {
      chatId: currentChat.id,
      messageCount: currentChat.msgs.length,
      lastMessageId,
      isVisible,
      isTyping,
    };

    if (shouldScroll && isVisible) {
      let scrollFrame = 0;
      let settleFrame = 0;
      let transitionTimer = 0;
      let settleTimer = 0;
      let resizeObserver: ResizeObserver | null = null;
      const scrollToLatestMessage = () => {
        if (!forceScrollToLatest && !isNearBottomRef.current) return;
        messagesVirtuosoRef.current?.autoscrollToBottom();
        const container = messagesScrollRef.current;
        if (container) {
          container.scrollTop = container.scrollHeight;
        }
      };
      const scheduleScrollToLatestMessage = () => {
        cancelAnimationFrame(settleFrame);
        settleFrame = requestAnimationFrame(scrollToLatestMessage);
      };
      const content = messagesContentRef.current;
      if (content && typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(scheduleScrollToLatestMessage);
        resizeObserver.observe(content);
        settleTimer = window.setTimeout(() => resizeObserver?.disconnect(), 800);
      }
      const layoutFrame = requestAnimationFrame(() => {
        scrollToLatestMessage();
        scrollFrame = requestAnimationFrame(() => {
          scrollToLatestMessage();
        });
      });
      if (
        window.matchMedia("(max-width: 820px)").matches &&
        (!previousTarget || previousTarget.chatId !== currentChat.id || becameVisible)
      ) {
        transitionTimer = window.setTimeout(scrollToLatestMessage, 300);
      }
      return () => {
        cancelAnimationFrame(layoutFrame);
        cancelAnimationFrame(scrollFrame);
        cancelAnimationFrame(settleFrame);
        window.clearTimeout(transitionTimer);
        window.clearTimeout(settleTimer);
        resizeObserver?.disconnect();
      };
    }
  }, [activeTab, isChatPaneVisible, currentChat.id, currentChat.msgs, isTyping]);

  // Close context menu / dropdowns on outside click
  useEffect(() => {
    function handleClickOutside() {
      setContextMenu(null);
      setChatOptionMenu(null);
    }
    window.addEventListener("click", handleClickOutside);
    return () => window.removeEventListener("click", handleClickOutside);
  }, []);

  useEffect(() => {
    if (!chatOptionMenu?.visible) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setChatOptionMenu(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [chatOptionMenu?.visible]);

  // Fast Story Preloading: Preload images of active, next, and previous slides for instantaneous, smooth loading
  useEffect(() => {
    if (!activeStoryViewer) return;
    const uIdx = activeStoryViewer.userIndex;
    const sIdx = activeStoryViewer.slideIndex;
    const userStories = stories[uIdx];
    if (!userStories) return;

    // Preload current slide image for immediate paint
    const currentSlide = userStories.sl[sIdx];
    if (currentSlide?.img) {
      const img = new Image();
      img.src = currentSlide.img;
    }
    // Preload next slide of current user
    const nextSlide = userStories.sl[sIdx + 1];
    if (nextSlide?.img) {
      const img = new Image();
      img.src = nextSlide.img;
    }
    // Preload previous slide
    const prevSlide = userStories.sl[sIdx - 1];
    if (prevSlide?.img) {
      const img = new Image();
      img.src = prevSlide.img;
    }
    // Preload next user's first slide
    const nextUser = stories[uIdx + 1];
    if (nextUser?.sl?.[0]?.img) {
      const img = new Image();
      img.src = nextUser.sl[0].img;
    }
  }, [activeStoryViewer?.userIndex, activeStoryViewer?.slideIndex, stories]);

  // Photo stories show for 5 seconds; video stories advance with playback.
  useEffect(() => {
    if (!activeStoryViewer || activeStoryViewer.paused) return;

    const activeSlide = stories[activeStoryViewer.userIndex]?.sl[activeStoryViewer.slideIndex];
    if (activeSlide?.video) return;

    const durationMs = 5_000;
    const initialProgress = activeStoryViewer.progress;
    const startTime = Date.now() - (initialProgress / 100) * durationMs;

    const interval = setInterval(() => {
      const elapsed = Date.now() - startTime;
      const currentProgress = Math.min(100, (elapsed / durationMs) * 100);

      setActiveStoryViewer((prev) => {
        if (!prev || prev.paused) return prev;

        if (currentProgress >= 100) {
          const allStories = storiesRef.current;
          const currentUserStories = allStories[prev.userIndex];
          if (currentUserStories && prev.slideIndex < currentUserStories.sl.length - 1) {
            return {
              userIndex: prev.userIndex,
              slideIndex: prev.slideIndex + 1,
              progress: 0,
              paused: false,
            };
          }
          let nextUserIdx = prev.userIndex + 1;
          while (nextUserIdx < allStories.length && !allStories[nextUserIdx]?.sl.length) {
            nextUserIdx++;
          }
          if (nextUserIdx < allStories.length) {
            return {
              userIndex: nextUserIdx,
              slideIndex: 0,
              progress: 0,
              paused: false,
            };
          }
          return null;
        }
        return { ...prev, progress: currentProgress };
      });
    }, 40);

    return () => clearInterval(interval);
  }, [activeStoryViewer?.userIndex, activeStoryViewer?.slideIndex, activeStoryViewer?.paused, stories]);

  // Story Navigation: Next and Previous
  const handleStoryNext = useCallback((e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
      if (Date.now() - storyViewerOpenedAtRef.current < 300) return;
    }
    setActiveStoryViewer((prev) => {
      if (!prev) return null;
      const currentUserStories = stories[prev.userIndex];
      if (currentUserStories && prev.slideIndex < currentUserStories.sl.length - 1) {
        return {
          userIndex: prev.userIndex,
          slideIndex: prev.slideIndex + 1,
          progress: 0,
          paused: false,
        };
      }
      let nextIdx = prev.userIndex + 1;
      while (nextIdx < stories.length && !stories[nextIdx]?.sl.length) {
        nextIdx++;
      }
      if (nextIdx < stories.length) {
        return {
          userIndex: nextIdx,
          slideIndex: 0,
          progress: 0,
          paused: false,
        };
      }
      return null;
    });
  }, [stories]);

  const handleStoryPrev = useCallback((e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
      if (Date.now() - storyViewerOpenedAtRef.current < 300) return;
    }
    setActiveStoryViewer((prev) => {
      if (!prev) return null;
      if (prev.slideIndex > 0) {
        return {
          userIndex: prev.userIndex,
          slideIndex: prev.slideIndex - 1,
          progress: 0,
          paused: false,
        };
      }
      let prevUserIdx = prev.userIndex - 1;
      while (prevUserIdx >= 0 && !stories[prevUserIdx]?.sl.length) {
        prevUserIdx--;
      }
      if (prevUserIdx >= 0) {
        const prevUserStories = stories[prevUserIdx]!;
        return {
          userIndex: prevUserIdx,
          slideIndex: Math.max(0, prevUserStories.sl.length - 1),
          progress: 0,
          paused: false,
        };
      }
      return { ...prev, progress: 0 };
    });
  }, [stories]);

  const handleStorySkipAll = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    setActiveStoryViewer((previous) => {
      if (!previous) return null;
      let nextUserIndex = previous.userIndex + 1;
      while (nextUserIndex < stories.length && !stories[nextUserIndex]?.sl.length) {
        nextUserIndex++;
      }
      return nextUserIndex < stories.length
        ? { userIndex: nextUserIndex, slideIndex: 0, progress: 0, paused: false }
        : null;
    });
  }, [stories]);

  const advanceStoryVideo = () => {
    if (!activeStoryViewer) return;
    const activeSlide = stories[activeStoryViewer.userIndex]?.sl[activeStoryViewer.slideIndex];
    const slideKey = `${activeStoryViewer.userIndex}:${activeStoryViewer.slideIndex}:${activeSlide?.id ?? ""}`;
    if (
      storyVideoStartedRef.current !== slideKey ||
      storyVideoAdvanceRef.current === slideKey
    ) return;
    storyVideoAdvanceRef.current = slideKey;
    handleStoryNext();
  };

  const openStoryViewer = (userIndex: number) => {
    storyViewerOpenedAtRef.current = Date.now();
    storyVideoStartedRef.current = null;
    storyVideoAdvanceRef.current = null;
    setStoryVideoReadyKey(null);
    setStoryVideoFailedKey(null);
    setActiveStoryViewer({ userIndex, slideIndex: 0, progress: 0, paused: false });
  };

  const activeStoryUserIndex = activeStoryViewer?.userIndex;
  const activeStoryUser = activeStoryViewer
    ? stories[activeStoryViewer.userIndex]
    : undefined;
  const activeStorySlide = activeStoryViewer
    ? stories[activeStoryViewer.userIndex]?.sl[activeStoryViewer.slideIndex]
    : undefined;
  useEffect(() => {
    storyVideoAdvanceRef.current = null;
    storyVideoStartedRef.current = null;
    setStoryVideoReadyKey(null);
    setStoryVideoFailedKey(null);
  }, [
    activeStoryViewer?.userIndex,
    activeStoryViewer?.slideIndex,
    activeStorySlide?.id,
  ]);
  const activeStoryIsMine = activeStoryViewer
    ? Boolean(stories[activeStoryViewer.userIndex]?.me)
    : false;
  const prepareStoryAudio = useCallback(
    (slide?: { id?: string; music?: StoryEditorSlide["music"] }, playImmediately = false) => {
      const source = slide?.music?.audioData ?? slide?.music?.audioUrl;
      const audio = storyAudioRef.current;
      if (!source || !audio) return;

      if (audio.getAttribute("src") !== source) {
        audio.pause();
        audio.src = source;
        audio.load();
        storyAudioSlideIdRef.current = null;
      }

      if (playImmediately && !storyMuted) {
        const start = slide?.music?.startSeconds ?? 0;
        if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
          try {
            audio.currentTime = start;
            storyAudioSlideIdRef.current = slide?.id ?? null;
          } catch {}
        }
        void audio.play().catch(() => {});
      }
    },
    [storyMuted],
  );
  useEffect(() => {
    if (activeStoryUserIndex === undefined) return;
    setStories((previous) => {
      const story = previous[activeStoryUserIndex];
      if (!story || story.me || story.seen) return previous;
      return previous.map((item, index) =>
        index === activeStoryUserIndex ? { ...item, seen: true } : item
      );
    });
  }, [activeStoryUserIndex, stories]);
  useEffect(() => {
    if (!activeStorySlide?.id || activeStoryIsMine || !currentUserId) return;
    void fetch(`/api/stories/${activeStorySlide.id}/view`, { method: "POST" })
      .then(async (response) => {
        if (!response.ok) {
          const result = await response.json().catch(() => null) as {
            error?: { message?: string };
          } | null;
          throw new Error(result?.error?.message || "Could not save story view.");
        }
        realtime.send("story:view", {
          storyId: activeStorySlide.id,
          author: activeStoryUser?.n,
          authorId: activeStoryUser?.userId,
          authorUsername: activeStoryUser?.username,
          viewer: userProfile.name,
          viewerUsername: userProfile.username,
          viewerAvatar: userProfile.avatar,
          viewerId: currentUserId,
        });
      })
      .catch((error: unknown) => {
        // non-blocking
      });
  }, [
    activeStoryIsMine,
    activeStorySlide?.id,
    activeStoryUser?.n,
    activeStoryUser?.userId,
    activeStoryUser?.username,
    currentUserId,
    userProfile.avatar,
    userProfile.name,
    userProfile.username,
  ]);
  useEffect(() => {
    const audio = storyAudioRef.current;
    const music = activeStorySlide?.music;
    const source = music?.audioData ?? music?.audioUrl;
    if (!audio || !activeStoryViewer || activeStoryViewer.paused || storyMuted || !source) {
      try {
        audio?.pause();
      } catch {}
      return;
    }

    if (audio.getAttribute("src") !== source) {
      audio.pause();
      audio.src = source;
      audio.load();
      storyAudioSlideIdRef.current = null;
    }

    if (
      storyAudioSlideIdRef.current !== activeStorySlide?.id &&
      audio.readyState >= HTMLMediaElement.HAVE_METADATA
    ) {
      try {
        audio.currentTime = music.startSeconds ?? 0;
        storyAudioSlideIdRef.current = activeStorySlide?.id ?? null;
      } catch {}
    }

    const playPromise = audio.play();
    if (playPromise !== undefined) {
      playPromise.catch((_error: unknown) => {
        // Silently handle expected browser media lifecycle interruptions:
        // When user pauses story, switches slide, or exits, play() is cleanly superseded by pause()
      });
    }

    return () => {
      try {
        audio?.pause();
      } catch {}
    };
  }, [
    activeStorySlide?.id,
    activeStorySlide?.music?.audioData,
    activeStorySlide?.music?.audioUrl,
    activeStorySlide?.music?.startSeconds,
    activeStoryViewer?.paused,
    storyMuted,
  ]);

  // Text to Speech
  const speakMessage = useCallback(
    (text: string) => {
      if (!tts || typeof window === "undefined" || !("speechSynthesis" in window)) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.rate = 1.0;
        window.speechSynthesis.speak(utterance);
      } catch {}
    },
    [tts]
  );

  // --- Handlers ---
  const verifyAppPin = async (
    pin: string,
    onError?: (message: string) => void,
  ): Promise<boolean> => {
    try {
      const response = await fetch("/api/auth/app-pin/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      if (response.ok) {
        const result = await response.json() as { verified?: boolean; expiresAt?: string };
        const grantExpiresAt = typeof result.expiresAt === "string" ? Date.parse(result.expiresAt) : NaN;
        if (result.verified !== true || !Number.isFinite(grantExpiresAt) || grantExpiresAt <= Date.now()) {
          throw new Error("The server could not confirm the app PIN grant.");
        }
        verifiedAppPinUserIdRef.current = currentUserId;
        setAppPinVerifiedUntil(Math.max(Date.now(), grantExpiresAt - 5_000));
        return true;
      }
      const result = await response.json() as { error?: { message?: string } };
      const message = result.error?.message || (
        response.status === 401 ? "Incorrect PIN. Try again." : "Could not verify the app PIN."
      );
      onError?.(message);
      if (response.status === 429) {
        showToast(message);
      } else if (response.status !== 401 || !onError) {
        showToast(message);
      }
      return false;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not verify the app PIN.";
      onError?.(message);
      showToast(message);
      return false;
    }
  };

  const updateAppPin = async (newPin: string, currentPin?: string) => {
    try {
      const response = await fetch("/api/auth/app-pin", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPin, ...(currentPin ? { currentPin } : {}) }),
      });
      const result = await response.json() as { hasPin?: boolean; error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not update the app PIN.");
      setAppPin(Boolean(result.hasPin));
      showToast("App PIN saved securely.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not update the app PIN.");
    }
  };

  const promptForNewAppPin = (currentPin?: string) => {
    setDialogState({
      open: true,
      title: appPin ? "Change App PIN" : "Set App PIN",
      description: "Choose a new 4-digit PIN. It will be stored securely on the server.",
      inputPlaceholder: "4-digit PIN",
      inputType: "password",
      okLabel: "Save PIN",
      onOk: (pin) => {
        if (!/^\d{4}$/.test(pin.trim())) {
          showToast("PIN must contain exactly 4 digits.");
          return;
        }
        void updateAppPin(pin.trim(), currentPin);
      },
    });
  };

  const promptToChangeAppPin = () => {
    if (!appPin) {
      promptForNewAppPin();
      return;
    }
    setDialogState({
      open: true,
      title: "Verify current PIN",
      description: "Enter your current PIN before changing it.",
      inputPlaceholder: "Current 4-digit PIN",
      inputType: "password",
      okLabel: "Continue",
      onOk: (currentPin) => {
        if (!/^\d{4}$/.test(currentPin.trim())) {
          showToast("Enter your current 4-digit PIN.");
          return;
        }
        promptForNewAppPin(currentPin.trim());
      },
    });
  };

  const promptToRemoveAppPin = () => {
    if (chats.some((chat) => chat.type === "locked")) {
      showToast("Unlock all PIN-protected conversations before removing your PIN.");
      return;
    }
    setDialogState({
      open: true,
      title: "Remove App PIN",
      description: "Enter your current PIN to remove app protection.",
      inputPlaceholder: "Current 4-digit PIN",
      inputType: "password",
      okLabel: "Remove PIN",
      isDanger: true,
      onOk: (pin) => {
        void (async () => {
          try {
            const response = await fetch("/api/auth/app-pin", {
              method: "DELETE",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ pin: pin.trim() }),
            });
            const result = await response.json() as { hasPin?: boolean; error?: { message?: string } };
            if (!response.ok) throw new Error(result.error?.message || "Could not remove the app PIN.");
            setAppPin(Boolean(result.hasPin));
            showToast("App PIN removed.");
          } catch (error) {
            showToast(error instanceof Error ? error.message : "Could not remove the app PIN.");
          }
        })();
      },
    });
  };

  const updateConversationLock = async (chat: ChatItem, isLocked: boolean) => {
    if (!chat.conversationId) {
      showToast("This chat is not connected to a saved conversation.");
      return;
    }
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(chat.conversationId)}/lock`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isLocked }),
      });
      const result = await response.json() as { isLocked?: boolean; error?: { message?: string } };
      if (!response.ok || typeof result.isLocked !== "boolean") {
        throw new Error(result.error?.message || "Could not update this chat's lock.");
      }
      setChats((previous) => previous.map((item) => item.id === chat.id
        ? {
            ...item,
            type: result.isLocked ? "locked" : (item.unlockedType ?? (item.type === "group" ? "group" : "dm")),
            unlockedType: item.type === "locked" ? item.unlockedType ?? "dm" : item.type,
          }
        : item));
      if (result.isLocked) {
        setUnlockedChatId(null);
        setInfoOpen(false);
      }
      showToast(result.isLocked ? "Chat locked with PIN" : "Chat unlocked");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not update this chat's lock.");
    }
  };

  const toggleCurrentChatLock = () => {
    if (currentChat.type === "locked") {
      setDialogState({
        open: true,
        title: "Unlock chat",
        description: "Enter your current app PIN to remove this chat lock.",
        inputPlaceholder: "Current 4-digit PIN",
        inputType: "password",
        okLabel: "Verify and unlock",
        onOk: (pin) => {
          void verifyAppPin(pin.trim()).then((verified) => {
            if (verified) void updateConversationLock(currentChat, false);
          });
        },
      });
      return;
    }
    if (!appPin) {
      showToast("Set an app PIN before locking chats.");
      promptToChangeAppPin();
      return;
    }
    void updateConversationLock(currentChat, true);
  };

  const updateConversationMute = async (chat: ChatItem, isMuted: boolean) => {
    if (!chat.conversationId) {
      showToast("This chat is not connected to a saved conversation.");
      return;
    }
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(chat.conversationId)}/preferences`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isMuted, mutedUntil: null }),
      });
      const result = await response.json() as { isMuted?: boolean; error?: { message?: string } };
      if (!response.ok || typeof result.isMuted !== "boolean") {
        throw new Error(result.error?.message || "Could not update mute settings.");
      }
      setChats((previous) => previous.map((item) =>
        item.id === chat.id ? { ...item, mute: result.isMuted, muteUntil: undefined } : item
      ));
      showToast(result.isMuted ? "Messages muted" : "Messages unmuted");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not update mute settings.");
    }
  };

  const updateConversationNickname = async (chat: ChatItem, nickname: string) => {
    if (!chat.conversationId) {
      showToast("This chat is not connected to a saved conversation.");
      return;
    }
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(chat.conversationId)}/preferences`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nickname: nickname || null }),
      });
      const result = await response.json() as { nickname?: string | null; error?: { message?: string } };
      if (!response.ok || result.nickname !== (nickname || null)) {
        throw new Error(result.error?.message || "Could not save this nickname.");
      }
      setChats((previous) => previous.map((item) =>
        item.conversationId === chat.conversationId
          ? { ...item, nick: result.nickname || undefined }
          : item
      ));
      showToast(nickname ? "Nickname saved" : "Nickname removed");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save this nickname.");
    }
  };

  const updateConversationAccent = async (chat: ChatItem, color: string) => {
    if (!chat.conversationId) {
      showToast("This chat is not connected to a saved conversation.");
      return;
    }
    const accentColorId = getAccentId(color);
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(chat.conversationId)}/preferences`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accentColorId }),
      });
      const result = await response.json() as { accentColorId?: string | null; error?: { message?: string } };
      if (!response.ok || result.accentColorId !== accentColorId) {
        throw new Error(result.error?.message || "Could not save this chat's accent color.");
      }
      setChats((previous) => previous.map((item) =>
        item.id === chat.id ? { ...item, accentColorId } : item
      ));
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not save this chat's accent color.");
    }
  };

  const handleSelectChat = useCallback((chat: ChatItem) => {
    if (chat.type === "locked") {
      setInfoOpen(false);
      setUnlockedChatId(null);
      setCurrentChatId(chat.id);
      setMobileChatOpen(true);
      setChatLockPin("");
      setChatLockError(null);
      setChatLockVerifying(false);
      setChatLockModal(null);
      return;
    }

    setUnlockedChatId(null);
    setCurrentChatId(chat.id);
    setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, u: 0 } : c)));
    setMobileChatOpen(true);
  }, []);

  const handleChatLockPinDigit = (digit: string) => {
    if (!chatLockModal || chatLockVerifying || chatLockPin.length >= 4) return;
    triggerHaptic(10);
    setChatLockError(null);
    const nextPin = chatLockPin + digit;
    setChatLockPin(nextPin);

    if (nextPin.length === 4) {
      const target = chatLockModal;
      setChatLockVerifying(true);
      void verifyAppPin(nextPin, setChatLockError).then((verified) => {
        if (verified) {
          soundFx.playCallConnect();
          triggerHaptic(25);
          setUnlockedChatId(target.chatId);
          setCurrentChatId(target.chatId);
          setChats((prev) => prev.map((c) => (c.id === target.chatId ? { ...c, u: 0 } : c)));
          setMobileChatOpen(true);
          setChatLockModal(null);
          setChatLockPin("");
          setChatLockError(null);
          showToast("Chat unlocked");
          return;
        }
        soundFx.playCallEnd();
        triggerHaptic([40, 60, 40]);
        setChatLockError((message) => message || "Incorrect PIN. Try again.");
        setChatLockPin("");
      }).finally(() => setChatLockVerifying(false));
    }
  };

  const closeScheduleMessageModal = () => {
    if (scheduleMessagePending) return;
    setScheduleMessageChatId(null);
    setScheduleMessageText("");
  };

  const handleScheduleMessage = async () => {
    const chat = chats.find((item) => item.id === scheduleMessageChatId);
    const text = scheduleMessageText.trim();
    if (!chat) {
      showToast("This conversation is no longer available.");
      return;
    }
    if (!text) {
      showToast("Enter a message to schedule.");
      return;
    }
    if (isOffline) {
      showToast("Connect to the internet to schedule a message.");
      return;
    }
    if (!isLoggedIn || !currentUserId) {
      showToast("Sign in to schedule a message.");
      return;
    }
    if (chat.blocked) {
      showToast("Unblock this contact before scheduling a message.");
      return;
    }
    if (chat.type === "dm" && chat.id !== 0 && connectionListStatus !== "ready") {
      showToast(connectionListStatus === "loading"
        ? "Checking your connection. Try again in a moment."
        : "Could not verify this connection. Refresh and try again.");
      return;
    }
    if (chat.type === "dm" && chat.id !== 0 && !isConnectedWithChat(chat)) {
      showToast(`Cannot schedule messages without connecting with ${chat.n} first.`);
      return;
    }

    setScheduleMessagePending(true);
    try {
      let conversationId = chat.conversationId;
      if (!conversationId) {
        if (chat.type !== "dm") {
          throw new Error("This group conversation is not synced yet. Try again after refreshing.");
        }
        const peer = platformUsers.find((candidate) =>
          (chat.peerUserId && candidate.id === chat.peerUserId) ||
          (chat.peerUsername &&
            candidate.username.replace(/^@/, "").toLowerCase() === chat.peerUsername.replace(/^@/, "").toLowerCase()) ||
          candidate.displayName.trim().toLowerCase() === chat.n.trim().toLowerCase()
        );
        const peerUserId = chat.peerUserId || peer?.id;
        if (!peerUserId) {
          throw new Error("This chat is not linked to a registered account. Reopen it from People and try again.");
        }
        const createResponse = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: chat.n, type: "direct", peerUserId }),
        });
        const createResult = await createResponse.json() as {
          conversation?: { id?: string };
          error?: { message?: string };
          message?: string;
        };
        if (!createResponse.ok || !createResult.conversation?.id) {
          throw new Error(createResult.error?.message || createResult.message || "Could not open this conversation.");
        }
        conversationId = createResult.conversation.id;
        setChats((previous) => previous.map((item) =>
          item.id === chat.id
            ? {
                ...item,
                conversationId,
                peerUserId,
                peerUsername: chat.peerUsername || peer?.username,
              }
            : item
        ));
      }

      const scheduledDate = new Date();
      if (scheduleTimeChoice === "Tomorrow at 9:00 AM") {
        scheduledDate.setDate(scheduledDate.getDate() + 1);
        scheduledDate.setHours(9, 0, 0, 0);
      } else {
        const delayMs = scheduleTimeChoice === "In 10 seconds"
          ? 10_000
          : scheduleTimeChoice === "In 30 seconds"
            ? 30_000
            : scheduleTimeChoice === "In 1 minute"
              ? 60_000
              : 300_000;
        scheduledDate.setTime(scheduledDate.getTime() + delayMs);
      }

      const id = createUuid();
      const scheduledFor = scheduledDate.toISOString();
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/scheduled-messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id,
            text,
            scheduledFor,
            metadata: {
              senderId: currentUserId,
              senderName: userProfile.name,
            },
          }),
        },
      );
      const result = await response.json() as {
        message?: {
          id?: string;
          text?: string;
          timestamp?: string;
          scheduledFor?: string;
        };
        error?: { message?: string };
      };
      if (!response.ok || !result.message?.id) {
        throw new Error(result.error?.message || "Could not save this scheduled message.");
      }

      const actualScheduledTime = Date.parse(result.message.scheduledFor || scheduledFor);
      const createdAt = result.message.timestamp ? Date.parse(result.message.timestamp) : Date.now();
      setScheduledMessages((previous) => [
        ...previous.filter((item) => item.id !== result.message?.id),
        {
          id: result.message.id,
          conversationId: chat.id,
          serverConversationId: conversationId,
          chatName: chat.nick || chat.n,
          text: result.message.text || text,
          scheduledTime: Number.isFinite(actualScheduledTime) ? actualScheduledTime : scheduledDate.getTime(),
          createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
        },
      ]);
      soundFx.playSent();
      showToast(`Message scheduled for ${scheduleTimeChoice}. It will send even if you go offline.`);
      setScheduleMessageChatId(null);
      setScheduleMessageText("");
    } catch (error) {
      showToast(error instanceof Error ? `Could not schedule message: ${error.message}` : "Could not schedule this message.");
    } finally {
      setScheduleMessagePending(false);
    }
  };

  const cancelScheduledMessage = async (item: ScheduledMessageItem) => {
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(item.serverConversationId)}/scheduled-messages/${encodeURIComponent(item.id)}`,
        { method: "DELETE" },
      );
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        if (response.status === 404 || response.status === 409) {
          setScheduledMessages((previous) => previous.filter((scheduled) => scheduled.id !== item.id));
          showToast("This scheduled message has already been sent or cancelled.");
          return;
        }
        throw new Error(result.error?.message || "Could not cancel this scheduled message.");
      }
      setScheduledMessages((previous) => previous.filter((scheduled) => scheduled.id !== item.id));
      showToast("Scheduled message cancelled.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not cancel this scheduled message.");
    }
  };

  const handleSendMessage = async (
    customMsg?: Partial<ChatMessage> & {
      audioBlob?: Blob;
      imageFile?: File;
      documentFile?: File;
      audioDurationSec?: number;
      afterSend?: () => void;
    },
  ) => {
    const { audioBlob, imageFile, documentFile, audioDurationSec, afterSend, ...messageFields } = customMsg ?? {};
    const composerDraft = inputText;
    const text = messageFields.text ?? inputText.trim();
    if (!text && !messageFields.image && !messageFields.doc && !messageFields.contact && !messageFields.audioUrl && !audioBlob && !imageFile && !documentFile)
      return;
    if (imageFile && !imageFile.type.startsWith("image/")) {
      showToast("Choose a valid image file.");
      return;
    }
    if (documentFile && documentFile.size === 0) {
      showToast("This document is empty and cannot be sent.");
      return;
    }
    if (currentChat.blocked) return;
    const isPoll = Boolean(messageFields.pollData);
    const hasMedia = Boolean(imageFile || documentFile || messageFields.image || messageFields.doc || messageFields.audioUrl || audioBlob);
    if (currentChat.type === "group" && isPoll && !canCreateGroupPoll) {
      showToast("Only group admins can create polls.");
      return;
    }
    if (currentChat.type === "group" && !isPoll && !canSendGroupMessages) {
      showToast("Only group admins can send messages.");
      return;
    }
    if (currentChat.type === "group" && hasMedia && !canSendGroupMedia) {
      showToast("Only group admins can send media.");
      return;
    }
    const targetPeer = platformUsers.find((peer) =>
      (currentChat.peerUserId && peer.id === currentChat.peerUserId) ||
      (currentChat.peerUsername &&
        peer.username.replace(/^@/, "").toLowerCase() === currentChat.peerUsername.replace(/^@/, "").toLowerCase()) ||
      peer.displayName.trim().toLowerCase() === currentChat.n.trim().toLowerCase()
    );
    const peerUserId = currentChat.peerUserId || targetPeer?.id;
    const peerUsername = currentChat.peerUsername || targetPeer?.username;

    if (
      (currentUserId && peerUserId === currentUserId) ||
      (peerUsername &&
        peerUsername.replace(/^@/, "").toLowerCase() === userProfile.user.replace(/^@/, "").toLowerCase())
    ) {
      showToast("You can’t message your own account.");
      return;
    }

    if (
      currentChat.type === "dm" &&
      currentChat.id !== 0 &&
      connectionListStatus !== "ready"
    ) {
      showToast(connectionListStatus === "loading"
        ? "Checking your connection. Try again in a moment."
        : "Could not verify this connection. Refresh and try again.");
      return;
    }
    if (
      currentChat.type === "dm" &&
      currentChat.id !== 0 &&
      !isConnectedWithChat(currentChat)
    ) {
      showToast(`Cannot send messages without connecting! Connect with ${currentChat.n} first.`);
      soundFx.playCallEnd();
      return;
    }

    soundFx.playSent();

    const timerHours = currentChat.disappearingTimerHours ?? 0;
    const expiresAt = timerHours > 0
      ? Date.now() + timerHours * 60 * 60 * 1000
      : undefined;
    const shouldDisableLinkPreview = Boolean(
      messageFields.linkPreviewDisabled ||
      (
        customMsg?.text === undefined &&
        dismissedComposerLinkUrl &&
        getLinkPreviews(text).some((link) => link.url === dismissedComposerLinkUrl)
      )
    );

    const sentAt = new Date().toISOString();
    const newMsg: ChatMessage = {
      id: createUuid(),
      type: "me",
      ...(currentUserId ? { senderId: currentUserId } : {}),
      senderName: userProfile.name,
      senderAvatar: userProfile.avatar || userProfile.name[0] || "",
      text: text || (messageFields.image ? "📷 Photo" : messageFields.doc ? "📄 Document" : messageFields.audioUrl || audioBlob ? "🎤 Voice note" : "Message"),
      time: getNow(),
      createdAt: sentAt,
      status: isOffline ? "queued" : "sent",
      replyTo: replyToText,
      expiresAt,
      ...messageFields,
      ...(shouldDisableLinkPreview ? { linkPreviewDisabled: true } : {}),
    };
    const removeUnsentMessage = () => {
      setInputText(messageFields.pollData ? composerDraft : text);
      setChats((previous) => previous.map((chat) =>
        chat.id === currentChat.id
          ? {
              ...chat,
              last: currentChat.last,
              msgs: chat.msgs.filter((message) => message.id !== newMsg.id),
            }
          : chat
      ));
    };

    setReplyToText(null);
    setInputText("");

    setChats((prev) => {
      const next = prev.map((c) => {
        if (c.id === currentChat.id) {
          return {
            ...c,
            last: "You: " + (text || (messageFields.image ? "Photo" : "Attachment")),
            t: formatConversationTimestamp(sentAt, new Date(lastSeenClock)),
            lastMessageAt: sentAt,
            msgs: [...c.msgs, newMsg],
          };
        }
        return c;
      });
      const updatedChatIndex = next.findIndex((chat) => chat.id === currentChat.id);
      if (updatedChatIndex <= 0) return next;
      return [
        next[updatedChatIndex]!,
        ...next.slice(0, updatedChatIndex),
        ...next.slice(updatedChatIndex + 1),
      ];
    });

    if (isOffline) {
      if (
        audioBlob ||
        imageFile ||
        documentFile ||
        messageFields.image ||
        messageFields.doc ||
        messageFields.audioUrl ||
        messageFields.contact
      ) {
        removeUnsentMessage();
        showToast("Connect to the internet before sending attachments or shared contacts.");
        return;
      }
      if (!currentUserId || (!currentChat.conversationId && !peerUserId)) {
        removeUnsentMessage();
        showToast("This message cannot be queued until the conversation is linked to an account.");
        return;
      }
      try {
        await enqueueMessage({
          messageId: newMsg.id,
          userId: currentUserId,
          localChatId: currentChat.id,
          ...(currentChat.conversationId ? { conversationId: currentChat.conversationId } : {}),
          ...(peerUserId ? { peerUserId } : {}),
          ...(peerUsername ? { peerUsername } : {}),
          conversationName: currentChat.nick || currentChat.n,
          conversationType: currentChat.type === "group" ||
            (currentChat.type === "locked" && currentChat.unlockedType === "group")
            ? "group"
            : "direct",
          senderName: userProfile.name,
          senderUsername: userProfile.user.replace(/^@/, ""),
          senderAvatar: userProfile.avatar || userProfile.name[0] || "",
          text: newMsg.text,
          createdAt: newMsg.createdAt ?? sentAt,
          ...(newMsg.pollData ? { pollData: newMsg.pollData } : {}),
          ...(newMsg.linkPreviewDisabled ? { linkPreviewDisabled: true } : {}),
        });
      } catch (error) {
        removeUnsentMessage();
        console.error("Could not save an offline message to the outbox:", error);
        showToast("This message could not be saved for offline delivery.");
        return;
      }
      setDismissedComposerLinkUrl(null);
      showToast("Saved. Will send when you’re back online");
      afterSend?.();
      return;
    }

    let conversationId = currentChat.conversationId;
    if (!conversationId && !peerUserId) {
      removeUnsentMessage();
      showToast("This chat is not linked to a registered account. Reopen it from People and try again.");
      return;
    }
    if (!conversationId) {
      try {
        const createResponse = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: currentChat.n,
            type: "direct",
            peerUserId,
          }),
        });
        const createResult = await createResponse.json();
        if (createResponse.ok && createResult.conversation?.id) {
          conversationId = createResult.conversation.id;
          setChats((previous) => previous.map((chat) =>
            chat.id === currentChat.id
              ? { ...chat, conversationId, peerUserId, peerUsername }
              : chat
          ));
        } else {
          removeUnsentMessage();
          showToast(createResult.error?.message || createResult.message || "Could not open this conversation.");
          return;
        }
      } catch {
        removeUnsentMessage();
        showToast("Could not open this conversation. Check your connection and try again.");
        return;
      }
    }

    let messageToSend = newMsg;
    let uploadedAttachment: {
      id: string;
      storage: "r2";
      type: "image" | "audio" | "file";
      name: string;
      sizeBytes: number;
      size?: string;
      url: string;
    } | undefined;
    const uploadBlob = audioBlob ?? imageFile ?? documentFile;
    if (uploadBlob && !conversationId) {
      removeUnsentMessage();
      showToast("Could not find this conversation to upload the attachment.");
      return;
    }
    if (uploadBlob && conversationId) {
      try {
        const attachmentId = createUuid();
        const contentType = uploadBlob.type.split(";")[0] || "application/octet-stream";
        const extension = contentType === "audio/mp4" ? "m4a" : contentType === "audio/ogg" ? "ogg" : "webm";
        const fileName = documentFile?.name || imageFile?.name || `voice-note.${extension}`;
        const attachmentType = documentFile ? "file" : imageFile ? "image" : "audio";
        const uploadResponse = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/attachments/${encodeURIComponent(attachmentId)}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/octet-stream",
              "X-File-Name": encodeURIComponent(fileName),
              "X-File-Content-Type": contentType,
              "X-Attachment-Type": attachmentType,
            },
            body: uploadBlob,
          },
        );
        const uploadResult = await uploadResponse.json() as {
          attachment?: {
            id: string;
            storage: "r2";
            type: "image" | "audio" | "file";
            name: string;
            sizeBytes: number;
            url: string;
          };
          error?: { message?: string };
        };
        if (!uploadResponse.ok || !uploadResult.attachment?.url || !uploadResult.attachment.id) {
          throw new Error(uploadResult.error?.message || "Could not upload the attachment.");
        }
        uploadedAttachment = {
          ...uploadResult.attachment,
          ...(documentFile
            ? {
                size: formatFileSize(documentFile.size),
              }
            : {}),
        };
        messageToSend = audioBlob
          ? {
              ...newMsg,
              audioUrl: uploadResult.attachment.url,
              audioName: uploadResult.attachment.name,
            }
          : documentFile && newMsg.doc
            ? {
                ...newMsg,
                doc: { ...newMsg.doc, dataUrl: uploadResult.attachment.url },
              }
            : {
                ...newMsg,
                image: uploadResult.attachment.url,
                imageName: uploadResult.attachment.name,
              };
        setChats((previous) => previous.map((chat) =>
          chat.id === currentChat.id
            ? {
                ...chat,
                msgs: chat.msgs.map((message) => message.id === newMsg.id ? messageToSend : message),
              }
            : chat
        ));
      } catch (error) {
        removeUnsentMessage();
        showToast(error instanceof Error ? error.message : "Could not upload the attachment.");
        return;
      }
    }

    if (conversationId) {
      try {
        const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: newMsg.id,
            text: newMsg.text,
            idempotencyKey: newMsg.id,
            ...((newMsg.linkPreviewDisabled || newMsg.pollData) ? {
              metadata: {
                ...(newMsg.linkPreviewDisabled ? { linkPreviewDisabled: true } : {}),
                ...(newMsg.pollData ? {
                  poll: {
                    question: newMsg.pollData.question,
                    options: newMsg.pollData.options,
                    multipleAnswers: Boolean(newMsg.pollData.multiple),
                  },
                } : {}),
              },
            } : {}),
            ...(uploadedAttachment ? { attachments: [uploadedAttachment] } : {}),
            ...(audioBlob
              ? {
                  voiceNote: {
                    audioUrl: messageToSend.audioUrl,
                    durationSec: audioDurationSec ?? 1,
                    waveform: [],
                  },
                }
              : {}),
          }),
        });
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          removeUnsentMessage();
          showToast(result.error?.message || result.message || "Message could not be saved.");
          return;
        }
      } catch {
        removeUnsentMessage();
        showToast("Message could not be saved. Check your connection and try again.");
        return;
      }
    }

    setDismissedComposerLinkUrl(null);

    // Send once: one WebSocket event is also enough for other tabs via BroadcastChannel.
    realtime.send("chat:message", {
      id: newMsg.id,
      conversationId,
      conversationType: currentChat.type === "group" ||
        (currentChat.type === "locked" && currentChat.unlockedType === "group")
        ? "group"
        : "direct",
      targetUserId: peerUserId,
      targetUsername: peerUsername,
      senderId: currentUserId || userProfile.user.replace(/^@/, "").toLowerCase(),
      sender: userProfile.name,
      senderName: userProfile.name,
      senderUsername: userProfile.user.replace(/^@/, ""),
      senderAvatar: userProfile.avatar || userProfile.name[0],
      text: newMsg.text,
      time: newMsg.time,
      doc: messageToSend.doc,
      audioUrl: messageToSend.audioUrl,
      audioName: messageToSend.audioName,
      audioDuration: messageToSend.audioDuration,
      image: messageToSend.image,
      imageName: messageToSend.imageName,
      pollData: messageToSend.pollData,
      attachments: uploadedAttachment ? [uploadedAttachment] : undefined,
      replyTo: messageToSend.replyTo,
      linkPreviewDisabled: messageToSend.linkPreviewDisabled,
    }, conversationId);

    realtime.sendTyping(conversationId || String(currentChat.id), false);
    afterSend?.();


  };

  const handleForwardMessage = async (target: ChatItem) => {
    const sourceMessage = forwardModalMsg;
    if (!sourceMessage || forwardingChatId !== null) return;
    setForwardingChatId(target.id);

    try {
      if (isOffline) throw new Error("Connect to the internet before forwarding a message.");
      if (target.blocked) throw new Error("Unblock this contact before forwarding a message.");
      if (target.type === "locked" && unlockedChatId !== target.id) {
        throw new Error("Unlock this chat before forwarding a message.");
      }

      const targetType = target.type === "locked" ? target.unlockedType ?? "dm" : target.type;
      const targetPeer = platformUsers.find((user) =>
        user.id === target.peerUserId ||
        user.username.replace(/^@/, "").toLowerCase() ===
          (target.peerUsername || target.n).replace(/^@/, "").toLowerCase() ||
        user.displayName.trim().toLowerCase() === target.n.trim().toLowerCase()
      );
      const peerUserId = target.peerUserId || targetPeer?.id;
      const peerUsername = target.peerUsername || targetPeer?.username;
      let conversationId = target.conversationId;

      if (!conversationId) {
        if (targetType !== "dm" || !peerUserId) {
          throw new Error("This chat is not connected to a registered account.");
        }
        const createResponse = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: target.n,
            type: "direct",
            peerUserId,
          }),
        });
        const createResult = await createResponse.json().catch(() => null) as {
          conversation?: { id?: string };
          error?: { message?: string };
          message?: string;
        } | null;
        if (!createResponse.ok || !createResult?.conversation?.id) {
          throw new Error(
            createResult?.error?.message ||
            createResult?.message ||
            "Could not open this conversation."
          );
        }
        conversationId = createResult.conversation.id;
      }

      let attachments = sourceMessage.attachments ?? [];
      if (attachments.length === 0) {
        const sourceMedia = sourceMessage.image
          ? {
              url: sourceMessage.image,
              type: "image" as const,
              name: sourceMessage.imageName || "Image",
              size: "",
            }
          : sourceMessage.doc?.dataUrl
            ? {
                url: sourceMessage.doc.dataUrl,
                type: "file" as const,
                name: sourceMessage.doc.name,
                size: sourceMessage.doc.size,
              }
            : sourceMessage.audioUrl
              ? {
                  url: sourceMessage.audioUrl,
                  type: "audio" as const,
                  name: sourceMessage.audioName || "Voice note",
                  size: "",
                }
              : undefined;
        if (sourceMedia) {
          let sourcePath = sourceMedia.url;
          if (!sourcePath.startsWith("/")) {
            try {
              sourcePath = new URL(sourcePath).pathname;
            } catch {
              throw new Error("This attachment cannot be forwarded.");
            }
          }
          const attachmentMatch = /^\/api\/conversations\/[^/]+\/attachments\/([^/?#]+)$/.exec(sourcePath);
          if (!attachmentMatch?.[1]) {
            throw new Error("This attachment cannot be forwarded.");
          }
          attachments = [{
            id: decodeURIComponent(attachmentMatch[1]),
            storage: "r2",
            type: sourceMedia.type,
            name: sourceMedia.name,
            size: sourceMedia.size,
            url: sourceMedia.url,
          }];
        }
      }

      const forwardedPollData = sourceMessage.pollData
        ? {
            ...sourceMessage.pollData,
            options: sourceMessage.pollData.options.map((option) => ({
              ...option,
              votes: [],
            })),
          }
        : undefined;
      const forwardRequestKey = `${sourceMessage.id}:${target.id}`;
      const forwardedMessageId =
        forwardRequestIdsRef.current.get(forwardRequestKey) ?? createUuid();
      forwardRequestIdsRef.current.set(forwardRequestKey, forwardedMessageId);
      const metadata = {
        isForwarded: true,
        ...(sourceMessage.forwardingCaption
          ? { forwardingCaption: sourceMessage.forwardingCaption }
          : {}),
        ...(sourceMessage.linkPreviewDisabled ? { linkPreviewDisabled: true } : {}),
        ...(forwardedPollData
          ? {
              poll: {
                question: forwardedPollData.question,
                options: forwardedPollData.options,
                multipleAnswers: Boolean(forwardedPollData.multiple),
              },
            }
          : {}),
      };
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: forwardedMessageId,
            idempotencyKey: forwardedMessageId,
            text: sourceMessage.text,
            metadata,
            ...(attachments.length > 0 ? { attachments } : {}),
          }),
        },
      );
      const result = await response.json().catch(() => null) as {
        message?: string | {
          id?: string;
          timestamp?: string;
          attachments?: Attachment[];
        };
        error?: { message?: string };
      } | null;
      const savedMessage =
        result?.message && typeof result.message === "object" ? result.message : undefined;
      if (!response.ok || !savedMessage?.id) {
        throw new Error(
          result?.error?.message ||
          (typeof result?.message === "string" ? result.message : undefined) ||
          "Message could not be forwarded."
        );
      }

      const sentAt = savedMessage.timestamp && !Number.isNaN(Date.parse(savedMessage.timestamp))
        ? new Date(savedMessage.timestamp).toISOString()
        : new Date().toISOString();
      const sentAttachments = savedMessage.attachments ?? attachments;
      const firstAttachment = sentAttachments[0];
      const time = getNow();
      const forwardedMessage: ChatMessage = {
        id: savedMessage.id,
        type: forwardedPollData ? "poll" : "me",
        senderId: currentUserId ?? undefined,
        senderName: userProfile.name,
        senderAvatar: userProfile.avatar,
        text: sourceMessage.text,
        time,
        createdAt: sentAt,
        status: "sent",
        attachments: sentAttachments,
        image: firstAttachment?.type === "image"
          ? firstAttachment.url
          : sourceMessage.image,
        imageName: firstAttachment?.type === "image"
          ? firstAttachment.name
          : sourceMessage.imageName,
        doc: firstAttachment?.type === "file"
          ? {
              name: firstAttachment.name,
              size: firstAttachment.size,
              dataUrl: firstAttachment.url,
            }
          : sourceMessage.doc,
        audioUrl: firstAttachment?.type === "audio"
          ? firstAttachment.url
          : sourceMessage.audioUrl,
        audioName: firstAttachment?.type === "audio"
          ? firstAttachment.name
          : sourceMessage.audioName,
        audioDuration: sourceMessage.audioDuration,
        pollData: forwardedPollData,
        linkPreviewDisabled: sourceMessage.linkPreviewDisabled,
        isForwarded: true,
        forwardingCaption: sourceMessage.forwardingCaption,
      };

      const previewText = sourceMessage.text ||
        (sourceMessage.image ? "📷 Photo" : sourceMessage.doc ? "📄 Document" : sourceMessage.audioUrl ? "🎤 Voice note" : "Message");
      setChats((previous) => {
        const updated = previous.map((chat) => chat.id === target.id
          ? {
              ...chat,
              ...(conversationId ? { conversationId } : {}),
              ...(peerUserId ? { peerUserId } : {}),
              ...(peerUsername ? { peerUsername } : {}),
              last: `You: ${previewText}`,
              t: formatConversationTimestamp(sentAt, new Date(lastSeenClock)),
              lastMessageAt: sentAt,
              msgs: chat.msgs.some((message) => message.id === forwardedMessage.id)
                ? chat.msgs
                : [...chat.msgs, forwardedMessage],
            }
          : chat);
        const targetIndex = updated.findIndex((chat) => chat.id === target.id);
        if (targetIndex <= 0) return updated;
        return [updated[targetIndex]!, ...updated.slice(0, targetIndex), ...updated.slice(targetIndex + 1)];
      });

      realtime.send("chat:message", {
        id: savedMessage.id,
        conversationId,
        conversationType: targetType === "group" ? "group" : "direct",
        targetUserId: peerUserId,
        targetUsername: peerUsername,
        senderId: currentUserId || userProfile.user.replace(/^@/, "").toLowerCase(),
        sender: userProfile.name,
        senderName: userProfile.name,
        senderUsername: userProfile.user.replace(/^@/, ""),
        senderAvatar: userProfile.avatar || userProfile.name[0],
        text: sourceMessage.text,
        time,
        createdAt: sentAt,
        image: forwardedMessage.image,
        imageName: forwardedMessage.imageName,
        doc: forwardedMessage.doc,
        audioUrl: forwardedMessage.audioUrl,
        audioName: forwardedMessage.audioName,
        audioDuration: forwardedMessage.audioDuration,
        pollData: forwardedPollData,
        attachments: sentAttachments,
        linkPreviewDisabled: sourceMessage.linkPreviewDisabled,
        isForwarded: true,
        forwardingCaption: sourceMessage.forwardingCaption,
      }, conversationId);

      forwardRequestIdsRef.current.delete(forwardRequestKey);
      showToast(`Message forwarded to ${target.nick || target.n}`);
      setForwardModalMsg(null);
    } catch (error) {
      console.error("Could not forward message:", error);
      showToast(error instanceof Error ? error.message : "Message could not be forwarded.");
    } finally {
      setForwardingChatId(null);
    }
  };

  const persistBlockStatus = async (target: PlatformUser, shouldBlock: boolean, chat?: ChatItem) => {
    const peerUserId = target.id;
    if (!peerUserId) {
      showToast("This contact is not linked to a registered account, so it cannot be blocked.");
      return;
    }
    try {
      const response = await fetch(`/api/connections/blocked/${encodeURIComponent(peerUserId)}`, {
        method: shouldBlock ? "POST" : "DELETE",
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        throw new Error(result.error?.message || `Could not ${shouldBlock ? "block" : "unblock"} this contact.`);
      }

      if (shouldBlock) blockedPeerIdsRef.current.add(peerUserId);
      else blockedPeerIdsRef.current.delete(peerUserId);
      setBlockedUsers((previous) => shouldBlock
        ? [...previous.filter((user) => user.id !== peerUserId), target]
        : previous.filter((user) => user.id !== peerUserId)
      );
      setChats((previous) => previous.map((item) =>
        item.peerUserId === peerUserId || (chat && item.id === chat.id)
          ? {
              ...item,
              peerUserId,
              peerUsername: item.peerUsername || target.username,
              blocked: shouldBlock ? 1 : 0,
            }
          : item
      ));
      if (shouldBlock) {
        const identities = new Set(
          [target.displayName, target.username, target.email, chat?.n, chat?.nick, chat?.peerUsername]
            .filter((identity): identity is string => Boolean(identity))
            .map(normalizeConnectionIdentity)
        );
        setConnectionsList((previous) => previous.filter(([name]) => !identities.has(normalizeConnectionIdentity(name))));
        for (const identity of identities) {
          sentRequestIdsRef.current.delete(identity);
          incomingRequestIdsRef.current.delete(identity);
        }
        setSentRequests((previous) =>
          previous.filter((name) => !identities.has(normalizeConnectionIdentity(name)))
        );
        setRequests((previous) =>
          previous.filter(([name, username]) =>
            !identities.has(normalizeConnectionIdentity(name)) &&
            !identities.has(normalizeConnectionIdentity(username))
          )
        );
      }
      showToast(shouldBlock ? "Blocked" : "Unblocked");
    } catch (error) {
      showToast(error instanceof Error
        ? error.message
        : `Could not ${shouldBlock ? "block" : "unblock"} this contact.`);
    }
  };

  const updateChatBlock = async (chat: ChatItem, shouldBlock: boolean) => {
    if (chat.type === "group") {
      showToast("Only direct contacts can be blocked.");
      return;
    }
    const peer = platformUsers.find((candidate) =>
      (chat.peerUserId && candidate.id === chat.peerUserId) ||
      (chat.peerUsername &&
        candidate.username.replace(/^@/, "").toLowerCase() === chat.peerUsername.replace(/^@/, "").toLowerCase()) ||
      candidate.displayName.trim().toLowerCase() === chat.n.trim().toLowerCase()
    );
    await persistBlockStatus({
      id: chat.peerUserId || peer?.id,
      displayName: peer?.displayName || chat.nick || chat.n,
      username: peer?.username || chat.peerUsername || "",
      email: peer?.email,
      avatar: peer?.avatar || chat.avatar,
      bio: peer?.bio,
    }, shouldBlock, chat);
  };

  const handleSyncOfflineMessages = useCallback(async () => {
    if (!currentUserId || !navigator.onLine || offlineFlushInProgressRef.current) return;
    offlineFlushInProgressRef.current = true;
    let sentCount = 0;

    try {
      const queuedMessages = await getQueuedMessages(currentUserId);
      for (const queued of queuedMessages) {
        if (!navigator.onLine) break;
        let conversationId = queued.conversationId;

        if (!conversationId) {
          if (!queued.peerUserId) {
            throw new Error("An offline conversation is missing its account link.");
          }
          const createResponse = await fetch("/api/conversations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: queued.conversationName,
              type: "direct",
              peerUserId: queued.peerUserId,
            }),
          });
          const created = await createResponse.json() as {
            conversation?: { id?: string };
            error?: { message?: string };
            message?: string;
          };
          if (!createResponse.ok || typeof created.conversation?.id !== "string") {
            throw new Error(created.error?.message || created.message || "Could not open the queued conversation.");
          }
          conversationId = created.conversation.id;
          await enqueueMessage({ ...queued, conversationId });
          setChats((previous) => previous.map((chat) =>
            chat.id === queued.localChatId
              ? { ...chat, conversationId, peerUserId: queued.peerUserId }
              : chat
          ));
        }

        const metadata = {
          ...(queued.pollData ? {
            poll: {
              question: queued.pollData.question,
              options: queued.pollData.options.map(({ id, text }) => ({ id, text })),
              multipleAnswers: Boolean(queued.pollData.multiple),
            },
          } : {}),
          ...(queued.linkPreviewDisabled ? { linkPreviewDisabled: true } : {}),
        };
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              id: queued.messageId,
              idempotencyKey: queued.messageId,
              text: queued.text,
              ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
            }),
          },
        );
        if (!response.ok) {
          const result = await response.json() as { error?: { message?: string }; message?: string };
          throw new Error(result.error?.message || result.message || "A queued message could not be sent.");
        }

        await removeQueuedMessage(queued.messageId);
        const sentMessage: ChatMessage = {
          id: queued.messageId,
          type: queued.pollData ? "poll" : "me",
          text: queued.text,
          time: formatConversationTimestamp(queued.createdAt, new Date()),
          createdAt: queued.createdAt,
          status: "sent",
          ...(queued.pollData ? { pollData: queued.pollData } : {}),
          ...(queued.linkPreviewDisabled ? { linkPreviewDisabled: true } : {}),
        };
        setChats((previous) => {
          const index = previous.findIndex((chat) =>
            chat.id === queued.localChatId || chat.conversationId === conversationId
          );
          if (index < 0) return previous;
          const chat = previous[index]!;
          const messages = chat.msgs.some((message) => message.id === queued.messageId)
            ? chat.msgs.map((message) => message.id === queued.messageId ? sentMessage : message)
            : [...chat.msgs, sentMessage];
          const updated = {
            ...chat,
            conversationId,
            peerUserId: queued.peerUserId ?? chat.peerUserId,
            peerUsername: queued.peerUsername ?? chat.peerUsername,
            last: `You: ${queued.text}`,
            lastMessageAt: queued.createdAt,
            t: formatConversationTimestamp(queued.createdAt, new Date()),
            msgs: messages.sort((left, right) =>
              Date.parse(left.createdAt ?? "") - Date.parse(right.createdAt ?? "")
            ),
          };
          return [updated, ...previous.slice(0, index), ...previous.slice(index + 1)];
        });
        realtime.send("chat:message", {
          id: queued.messageId,
          conversationId,
          conversationType: queued.conversationType,
          targetUserId: queued.peerUserId,
          targetUsername: queued.peerUsername,
          senderId: currentUserId,
          sender: queued.senderName,
          senderName: queued.senderName,
          senderUsername: queued.senderUsername,
          senderAvatar: queued.senderAvatar,
          text: queued.text,
          ...(queued.pollData ? { pollData: queued.pollData } : {}),
          ...(queued.linkPreviewDisabled ? { linkPreviewDisabled: true } : {}),
        }, conversationId);
        sentCount += 1;
      }
    } catch (error) {
      console.error("Could not deliver the offline message queue:", error);
      showToast(error instanceof Error ? error.message : "Some queued messages could not be sent.");
    } finally {
      offlineFlushInProgressRef.current = false;
    }

    if (sentCount > 0) {
      soundFx.playSent();
      showToast(`${sentCount} queued message${sentCount > 1 ? "s" : ""} sent`);
    }
  }, [currentUserId, fetch, showToast]);

  useEffect(() => {
    syncOfflineMessagesRef.current = () => {
      void handleSyncOfflineMessages();
    };
  }, [handleSyncOfflineMessages]);

  useEffect(() => {
    if (isLoggedIn && currentUserId && !isOffline) {
      void handleSyncOfflineMessages();
    }
  }, [currentUserId, handleSyncOfflineMessages, isLoggedIn, isOffline]);

  const startEditingMessage = (message: ChatMessage) => {
    if (
      message.type !== "me" ||
      message.isDeleted ||
      message.status === "queued" ||
      message.audioUrl ||
      message.image ||
      message.doc ||
      message.pollData ||
      !currentChat.conversationId ||
      !/^[0-9a-f-]{36}$/i.test(message.id)
    ) {
      showToast("Only sent text messages can be edited.");
      return;
    }
    setEditingMessage(message);
    setEditedMessageText(message.text);
    setContextMenu(null);
  };

  const saveEditedMessage = async () => {
    const message = editingMessage;
    const conversationId = currentChat.conversationId;
    const text = editedMessageText.trim();
    if (!message || !conversationId || isSavingMessageEdit) return;
    if (!text) {
      showToast("Message cannot be empty.");
      return;
    }
    if (text === message.text) {
      setEditingMessage(null);
      return;
    }

    setIsSavingMessageEdit(true);
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(message.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        },
      );
      const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
      if (!response.ok) {
        throw new Error(result.error?.message || "Could not edit this message.");
      }

      setChats((previous) => previous.map((chat) => {
        const messages = chat.msgs.map((item) =>
          item.id === message.id ? { ...item, text, isEdited: true } : item
        );
        const isLastMessage = chat.msgs[chat.msgs.length - 1]?.id === message.id;
        return {
          ...chat,
          msgs: messages,
          ...(isLastMessage ? { last: `You: ${text}` } : {}),
        };
      }));
      realtime.send("chat:edit", { messageId: message.id }, conversationId);
      setEditingMessage(null);
      showToast("Message edited.");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not edit this message.");
    } finally {
      setIsSavingMessageEdit(false);
    }
  };

  const deleteMessage = async (message: ChatMessage, forEveryone: boolean) => {
    const conversationId = currentChat.conversationId;
    if (forEveryone) {
      if (
        message.type !== "me" ||
        !conversationId ||
        !/^[0-9a-f-]{36}$/i.test(message.id)
      ) {
        showToast("This message cannot be unsent.");
        return;
      }
      try {
        const response = await fetch(
          `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(message.id)}`,
          { method: "DELETE" },
        );
        const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
        if (!response.ok) {
          throw new Error(result.error?.message || "Could not unsend this message.");
        }
        realtime.send("chat:delete", { messageId: message.id, ghostUnsend: true }, conversationId);
      } catch (error) {
        showToast(error instanceof Error ? error.message : "Could not unsend this message.");
        return;
      }
    }

    setChats((previous) => previous.map((chat) => {
      if (chat.id !== currentChat.id) return chat;
      const messages = chat.msgs.filter((item) => item.id !== message.id);
      const isLastMessage = chat.msgs[chat.msgs.length - 1]?.id === message.id;
      const lastMessage = messages[messages.length - 1];
      return {
        ...chat,
        msgs: messages,
        ...(isLastMessage
          ? {
              last: lastMessage
                ? `${lastMessage.type === "me" ? "You: " : ""}${lastMessage.text}`
                : "Chat started",
            }
          : {}),
      };
    }));
    setContextMenu(null);
    showToast(forEveryone ? "Message unsent for everyone." : "Message deleted for you.");
  };

  const requestDeleteMessage = (message: ChatMessage) => {
    const canUnsend =
      message.type === "me" &&
      message.status !== "queued" &&
      Boolean(currentChat.conversationId) &&
      /^[0-9a-f-]{36}$/i.test(message.id);
    setContextMenu(null);
    setDialogState({
      open: true,
      title: "Delete message?",
      description: canUnsend
        ? "Choose whether to remove this message only for you or unsend it for everyone."
        : "This removes the message from your chat.",
      options: canUnsend ? ["Unsend for everyone", "Delete for me"] : ["Delete for me"],
      onOk: (choice) => {
        void deleteMessage(message, choice === "Unsend for everyone");
      },
    });
  };

  const touchTapTimerRef = useRef<Record<string, number>>({});
  const handleMessageTouch = (message: ChatMessage) => {
    const now = Date.now();
    const previousTap = touchTapTimerRef.current[message.id] || 0;
    if (now - previousTap < 450) {
      handleDoubleClickMessage(message);
      touchTapTimerRef.current[message.id] = 0;
    } else {
      touchTapTimerRef.current[message.id] = now;
    }
  };

  const persistReaction = (
    conversationId: string,
    messageId: string,
    emoji: string,
    isReacting: boolean,
    previousReaction: string | undefined,
  ) => {
    void fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/reactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emoji, isReacting }),
    }).then(async (response) => {
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { error?: { message?: string } };
        throw new Error(result.error?.message || "Could not save reaction.");
      }
    }).catch((error: unknown) => {
      setChats((previous) =>
        previous.map((chat) => ({
          ...chat,
          msgs: chat.msgs.map((message) => {
            if (message.id !== messageId) return message;
            const reactions = { ...(message.reactions || {}) };
            if (previousReaction) reactions.me = previousReaction;
            else delete reactions.me;
            return { ...message, reactions };
          }),
        }))
      );
      showToast(error instanceof Error ? error.message : "Could not save reaction.");
    });
  };

  // Double Click / Double Tap Reaction (Instagram Heart Pop)
  const handleDoubleClickMessage = (message: ChatMessage) => {
    const conversationId = currentChat.conversationId;
    if (!message || !conversationId || !/^[0-9a-f-]{36}$/i.test(message.id)) {
      showToast("This message cannot be reacted to yet.");
      return;
    }
    const isReacting = message.reactions?.me !== "❤️";
    const reactions = { ...(message.reactions || {}) };
    if (isReacting) reactions.me = "❤️";
    else delete reactions.me;
    triggerHaptic(15);
    setChats((prev) =>
      prev.map((chat) => chat.id === currentChat.id
        ? {
            ...chat,
            msgs: chat.msgs.map((item) => item.id === message.id ? { ...item, reactions } : item),
          }
        : chat)
    );
    soundFx.playReaction();
    if (isReacting) triggerBubbleReaction(message.id, "❤️");
    persistReaction(conversationId, message.id, "❤️", isReacting, message.reactions?.me);
  };

  // Message Reaction Toggle & Change
  const handleToggleReaction = (msgIdx: number, emoji: string) => {
    const message = currentChat.msgs[msgIdx];
    const conversationId = currentChat.conversationId;
    if (!message || !conversationId || !/^[0-9a-f-]{36}$/i.test(message.id)) {
      showToast("This message cannot be reacted to yet.");
      return;
    }
    const isReacting = message.reactions?.me !== emoji;
    const reactions = { ...(message.reactions || {}) };
    if (isReacting) reactions.me = emoji;
    else delete reactions.me;
    triggerHaptic(12);
    setChats((prev) =>
      prev.map((chat) => chat.id === currentChat.id
        ? {
            ...chat,
            msgs: chat.msgs.map((item) => item.id === message.id ? { ...item, reactions } : item),
          }
        : chat)
    );
    if (isReacting) triggerBubbleReaction(message.id, emoji);
    soundFx.playReaction();
    persistReaction(conversationId, message.id, emoji, isReacting, message.reactions?.me);
    setContextMenu(null);
  };

  const handleVotePoll = async (messageId: string, optionId: string) => {
    const conversationId = currentChat.conversationId;
    if (!conversationId) {
      showToast("This poll is not linked to a saved conversation yet.");
      return;
    }
    if (pendingPollVotesRef.current.has(messageId)) return;
    const message = chats.find((chat) => chat.conversationId === conversationId)
      ?.msgs.find((item) => item.id === messageId);
    const originalPoll = message?.pollData;
    const voterId = currentUserId || userProfile.user.replace(/^@/, "").toLowerCase();
    if (!originalPoll) return;
    const optimisticOptions = togglePollVote(
      originalPoll.options,
      optionId,
      voterId,
      originalPoll.multiple === true,
    );
    if (!optimisticOptions) return;
    const originallyVotedOptions = originalPoll.options;
    pendingPollVotesRef.current.add(messageId);
    setPendingPollVoteIds((previous) => new Set(previous).add(messageId));
    setChats((previous) => previous.map((chat) =>
      chat.conversationId === conversationId
        ? {
            ...chat,
            msgs: chat.msgs.map((item) =>
              item.id === messageId
                ? { ...item, pollData: { ...originalPoll, options: optimisticOptions } }
                : item
            ),
          }
        : chat
    ));
    triggerHaptic(15);
    soundFx.playReaction();

    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/poll-votes`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ optionId, userId: voterId }),
        },
      );
      const result = await response.json() as { poll?: unknown; error?: { message?: string } };
      const pollData = normalizePollData(result.poll);
      if (!response.ok || !pollData) {
        throw new Error(result.error?.message || "Could not save your poll vote.");
      }

      setChats((previous) => previous.map((chat) =>
        chat.conversationId === conversationId
          ? {
              ...chat,
              msgs: chat.msgs.map((message) =>
                message.id === messageId ? { ...message, pollData } : message
              ),
            }
          : chat
      ));
      realtime.send("chat:poll_vote", {
        conversationId,
        messageId,
        optionId,
        poll: result.poll,
      }, conversationId);
    } catch (error) {
      setChats((previous) => previous.map((chat) =>
        chat.conversationId === conversationId
          ? {
              ...chat,
              msgs: chat.msgs.map((item) => {
                if (item.id !== messageId || !item.pollData) return item;
                return {
                  ...item,
                  pollData: {
                    ...item.pollData,
                    options: restorePollVote(item.pollData.options, originallyVotedOptions, voterId),
                  },
                };
              }),
            }
          : chat
      ));
      showToast(error instanceof Error ? error.message : "Could not save your poll vote.");
    } finally {
      pendingPollVotesRef.current.delete(messageId);
      setPendingPollVoteIds((previous) => {
        const next = new Set(previous);
        next.delete(messageId);
        return next;
      });
    }
  };

  // Photo Attachment Picker
  const handleSelectPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void handleSendMessage({ imageFile: file, text: "📷 Photo" });
    e.target.value = "";
  };

  const openDocumentPreview = (doc: NonNullable<ChatMessage["doc"]>) => {
    const url = doc.dataUrl;
    if (!url) {
      showToast("This PDF cannot be opened in the document viewer.");
      return;
    }
    const route = /^\/api\/conversations\/([^/]+)\/attachments\/([0-9a-f-]{36})$/i.exec(url);
    if (!route?.[1] || !route[2]) {
      showToast("This PDF cannot be opened in the document viewer.");
      return;
    }
    setDocumentPreview({
      conversationId: decodeURIComponent(route[1]),
      attachmentId: route[2],
      url,
      fileName: doc.name,
    });
  };

  // Document Attachment Picker
  const handleSelectDoc = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const sizeStr = formatFileSize(file.size);
    void handleSendMessage({
      text: file.name,
      doc: { name: file.name, size: sizeStr },
      documentFile: file,
      afterSend: () => showToast(`Document ${file.name} sent`),
    });
    e.target.value = "";
  };

  // Voice Note Recording
  const startRecordingVoice = async () => {
    let stream: MediaStream | undefined;
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Voice recording is not supported here. Use HTTPS and allow microphone access.");
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceAudioChunks.current = [];
      const preferredMimeType = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((mimeType) => MediaRecorder.isTypeSupported(mimeType));
      const mr = new MediaRecorder(
        stream,
        preferredMimeType ? { mimeType: preferredMimeType } : undefined,
      );
      voiceMediaRecorder.current = mr;
      voiceRecordingStartedAtRef.current = Date.now();
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) voiceAudioChunks.current.push(e.data);
      };
      mr.onstop = () => {
        const durationSec = Math.max(
          1,
          Math.round((Date.now() - (voiceRecordingStartedAtRef.current ?? Date.now())) / 1000),
        );
        voiceRecordingStartedAtRef.current = null;
        const mimeType = mr.mimeType || voiceAudioChunks.current[0]?.type || "audio/webm";
        const blob = new Blob(voiceAudioChunks.current, { type: mimeType });
        voiceMediaRecorder.current = null;
        stream?.getTracks().forEach((track) => track.stop());
        if (blob.size === 0) {
          showToast("The voice recording was empty. Please try again.");
          return;
        }
        const minutes = Math.floor(durationSec / 60);
        const seconds = durationSec % 60;
        void handleSendMessage({
          text: "voice",
          audioBlob: blob,
          audioDurationSec: durationSec,
          audioDuration: `${minutes}:${String(seconds).padStart(2, "0")}`,
        });
      };
      mr.start();
      setIsRecordingVoice(true);
      setRecordingSeconds(0);
      recordingIntervalRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
      showToast("Recording voice note… tap send or mic to stop");
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      voiceMediaRecorder.current = null;
      voiceRecordingStartedAtRef.current = null;
      setIsRecordingVoice(false);
      if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
      showToast(error instanceof Error ? error.message : "Could not start voice recording.");
    }
  };

  const stopRecordingVoice = () => {
    if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
    if (voiceMediaRecorder.current && voiceMediaRecorder.current.state === "recording") {
      voiceMediaRecorder.current.stop();
    } else {
      showToast("No active voice recording to send.");
    }
    setIsRecordingVoice(false);
  };

  // Play Voice Note
  const handlePlayVoice = (msgId: string) => {
    if (playingVoiceId === msgId) {
      if (currentAudioRef.current) {
        currentAudioRef.current.pause();
        currentAudioRef.current = null;
      }
      setPlayingVoiceId(null);
      return;
    }

    const message = currentChat.msgs.find((item) => item.id === msgId);
    if (!message?.audioUrl) {
      showToast("Audio for this voice note is unavailable.");
      return;
    }
    currentAudioRef.current?.pause();
    const audio = new Audio(message.audioUrl);
    audio.playbackRate = voicePlaybackRate;
    audio.onended = () => {
      currentAudioRef.current = null;
      setPlayingVoiceId(null);
    };
    audio.onerror = () => {
      currentAudioRef.current = null;
      setPlayingVoiceId(null);
      showToast("Could not play this voice note.");
    };
    currentAudioRef.current = audio;
    setPlayingVoiceId(msgId);
    void audio.play().catch(() => {
      currentAudioRef.current = null;
      setPlayingVoiceId(null);
      showToast("Could not play this voice note.");
    });
  };

  const cycleVoicePlaybackRate = () => {
    const nextRate = voicePlaybackRate === 1 ? 1.5 : voicePlaybackRate === 1.5 ? 2 : 1;
    setVoicePlaybackRate(nextRate);
    if (currentAudioRef.current) currentAudioRef.current.playbackRate = nextRate;
  };

  const updateDisappearingTimer = async (hours: number) => {
    const conversationId = currentChat.conversationId;
    if (!conversationId) {
      showToast("This conversation does not support disappearing messages.");
      return;
    }

    setIsUpdatingDisappearingTimer(true);
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/disappearing-timer`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hours }),
        },
      );
      const result = await response.json() as {
        disappearingTimerHours?: number;
        error?: { message?: string };
      };
      if (!response.ok || typeof result.disappearingTimerHours !== "number") {
        throw new Error(result.error?.message || "Could not update disappearing messages.");
      }

      const timerHours = result.disappearingTimerHours;
      setChats((previous) => previous.map((chat) =>
        chat.conversationId === conversationId
          ? { ...chat, disappearingTimerHours: timerHours }
          : chat
      ));
      realtime.send("chat:disappearing", { hours: timerHours }, conversationId);
      showToast(timerHours === 0
        ? "Disappearing messages turned off."
        : `New messages expire after ${DISAPPEARING_TIMER_CHOICES.find((choice) => choice.hours === timerHours)?.label ?? `${timerHours} hours`}.`);
    } catch (error) {
      console.error("Could not update disappearing-message timer", error);
      showToast(error instanceof Error ? error.message : "Could not update disappearing messages.");
    } finally {
      setIsUpdatingDisappearingTimer(false);
    }
  };

  const openDisappearingTimerDialog = () => {
    setDialogState({
      open: true,
      title: "Disappearing Messages",
      description: "Choose when new messages in this chat should expire, or turn the timer off.",
      options: DISAPPEARING_TIMER_CHOICES.map((choice) => choice.label),
      okLabel: "Save",
      onOk: (label) => {
        const choice = DISAPPEARING_TIMER_CHOICES.find((item) => item.label === label);
        if (!choice) {
          showToast("Choose a valid disappearing-message timer.");
          return;
        }
        void updateDisappearingTimer(choice.hours);
      },
    });
  };

  // Call System
  const persistCallRecord = async (call: CallRecordInput) => {
    const response = await fetch("/api/calls", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(call),
    });
    const result = await response.json() as {
      call?: CallRecordResponse;
      error?: { message?: string };
    };
    if (!response.ok || !result.call) {
      throw new Error(result.error?.message || "Could not save call history.");
    }

    const callItem = mapCallRecordToItem(result.call);
    callHistoryRequestIdRef.current += 1;
    setCallsList((previous) => [
      callItem,
      ...previous.filter((item) =>
        item.id !== callItem.id && (!callItem.callId || item.callId !== callItem.callId)
      ),
    ]);
  };
  persistCallRecordRef.current = persistCallRecord;

  const persistCallChatSummary = async (call: CallRecordInput) => {
    if (!call.conversationId) return;
    if (!currentUserId) throw new Error("Your session is still loading. The call could not be added to chat.");
    const duration = `${Math.floor(call.durationSeconds / 60)}:${String(call.durationSeconds % 60).padStart(2, "0")}`;
    const callType = call.type === "video" ? "Video" : "Voice";
    const summary = call.status === "completed"
      ? `${callType} call · ${duration}`
      : `${callType} call · ${call.status === "missed" ? "Missed" : "Declined"}`;
    const messageId = createUuid();
    const response = await fetch(`/api/conversations/${encodeURIComponent(call.conversationId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: messageId,
        text: summary,
        idempotencyKey: call.callId,
      }),
    });
    const result = await response.json() as {
      message?: { id?: string; createdAt?: string };
      error?: { message?: string };
    };
    if (!response.ok || !result.message?.id) {
      throw new Error(result.error?.message || "Could not add the call to chat.");
    }

    const id = result.message.id;
    const messageAt = result.message.createdAt || new Date().toISOString();
    const time = result.message.createdAt
      ? formatCallTimestamp(result.message.createdAt)
      : getNow();
    const message: ChatMessage = { id, type: "me", text: summary, time, createdAt: messageAt, status: "sent" };
    setChats((previous) => previous.map((chat) => {
      if (chat.conversationId !== call.conversationId || chat.msgs.some((item) => item.id === id)) {
        return chat;
      }
      return {
        ...chat,
        last: summary,
        t: formatConversationTimestamp(messageAt, new Date(lastSeenClock)),
        lastMessageAt: messageAt,
        msgs: [...chat.msgs, message],
      };
    }));
    const callConversation = chatsRef.current.find((item) =>
      item.conversationId === call.conversationId
    );
    const conversationType = callConversation?.type === "group" ||
      (callConversation?.type === "locked" && callConversation.unlockedType === "group")
      ? "group"
      : "direct";
    realtime.send("chat:message", {
      id,
      conversationId: call.conversationId,
      conversationType,
      senderId: currentUserId,
      sender: userProfile.name,
      senderName: userProfile.name,
      senderUsername: userProfile.user.replace(/^@/, ""),
      senderAvatar: userProfile.avatar || userProfile.name[0],
      text: summary,
      time,
    }, call.conversationId);
  };

  const handleAcceptIncomingCall = () => {
    if (!incomingCall) return;
    if (!realtime.sendCallAccept(incomingCall.callId)) {
      showToast("Could not accept the call. Check your connection and try again.");
      return;
    }
    if (incomingRingCleanupRef.current) {
      incomingRingCleanupRef.current();
      incomingRingCleanupRef.current = null;
    }
    setCallParticipants(
      currentUserId && incomingCall.callerUserId
        ? [
            { id: currentUserId, displayName: userProfile.name, avatar: "" },
            {
              id: incomingCall.callerUserId,
              displayName: incomingCall.callerName,
              avatar: incomingCall.callerAvatar || "",
            },
          ]
        : [],
    );
    const callerChat = findChatForCaller(chats, incomingCall.callerUserId, incomingCall.callerName);
    setActiveCall({
      callId: incomingCall.callId,
      name: incomingCall.callerName,
      type: incomingCall.type,
      status: "connected",
      duration: 0,
      isInitiator: false,
      ownerUserId: currentUserId ?? "",
      ...(incomingCall.callerUserId ? {
        peerUserId: incomingCall.callerUserId,
        initiatorUserId: incomingCall.callerUserId,
      } : {}),
      ...(callerChat?.conversationId ? { conversationId: callerChat.conversationId } : {}),
      peerAvatar: incomingCall.callerAvatar,
    });
    incomingCallRef.current = null;
    setIncomingCall(null);

    if (callIntervalRef.current) clearInterval(callIntervalRef.current);
    callIntervalRef.current = setInterval(() => {
      setActiveCall((prev) => (prev ? { ...prev, duration: prev.duration + 1 } : null));
    }, 1000);
  };

  const handleDeclineIncomingCall = () => {
    if (!incomingCall) return;
    if (incomingRingCleanupRef.current) {
      incomingRingCleanupRef.current();
      incomingRingCleanupRef.current = null;
    }
    soundFx.playCallEnd();
    realtime.sendCallDecline(incomingCall.callId);
    currentCallIdRef.current = null;
    setCallParticipants([]);
    incomingCallRef.current = null;
    finalizedCallIdRef.current = incomingCall.callId;
    const callerChat = findChatForCaller(chats, incomingCall.callerUserId, incomingCall.callerName);
    void persistCallRecord({
      callId: incomingCall.callId,
      peerName: incomingCall.callerName,
      ...(incomingCall.callerUserId ? {
        peerUserId: incomingCall.callerUserId,
        initiatorUserId: incomingCall.callerUserId,
      } : {}),
      ...(callerChat?.conversationId ? { conversationId: callerChat.conversationId } : {}),
      type: incomingCall.type,
      direction: "incoming",
      status: "declined",
      durationSeconds: 0,
    }).catch((error: unknown) => {
      console.error("Could not save declined call", error);
      showToast("Call declined, but call history could not be saved.");
    });
    setIncomingCall(null);
  };

  useEffect(() => {
    const url = new URL(window.location.href);
    const action = url.searchParams.get("pushAction");
    const callId = url.searchParams.get("callId");
    if (
      (action !== "accept" && action !== "decline") ||
      !callId ||
      incomingCall?.callId !== callId
    ) return;

    if (action === "accept") handleAcceptIncomingCall();
    else handleDeclineIncomingCall();
    url.searchParams.delete("pushAction");
    url.searchParams.delete("callId");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [handleAcceptIncomingCall, handleDeclineIncomingCall, incomingCall?.callId]);

  const handleMessageIncomingCaller = () => {
    if (!incomingCall) return;
    const callerChat = findChatForCaller(chats, incomingCall.callerUserId, incomingCall.callerName);
    if (!callerChat) {
      showToast("No conversation is available for this caller.");
      return;
    }
    if (callerChat.type === "locked") {
      showToast("Unlock this chat before messaging the caller.");
      return;
    }

    handleDeclineIncomingCall();
    setActiveTab("chats");
    handleSelectChat(callerChat);
  };

  const handleQuickReplyToIncomingCaller = (text: string) => {
    if (!incomingCall) return;
    const callerChat = chats.find((chat) =>
      (incomingCall.callerUserId && chat.peerUserId === incomingCall.callerUserId) ||
      normalizeConnectionIdentity(chat.n) === normalizeConnectionIdentity(incomingCall.callerName)
    );
    if (!callerChat) {
      showToast("No conversation is available for this caller.");
      return;
    }
    if (callerChat.type === "locked") {
      showToast("Unlock this chat before messaging the caller.");
      return;
    }

    setPendingIncomingQuickReply({ chatId: callerChat.id, text });
    handleDeclineIncomingCall();
    setActiveTab("chats");
    handleSelectChat(callerChat);
  };

  useEffect(() => {
    if (
      !pendingIncomingQuickReply ||
      activeTab !== "chats" ||
      currentChat.id !== pendingIncomingQuickReply.chatId
    ) return;
    const { text } = pendingIncomingQuickReply;
    setPendingIncomingQuickReply(null);
    void handleSendMessage({ text });
  }, [activeTab, currentChat.id, pendingIncomingQuickReply]);

  const handleRemindMe = () => {
    if (!incomingCall) return;
    const callerName = incomingCall.callerName;
    const reminderMinutes = new Map([
      ["In 5 minutes", 5],
      ["In 15 minutes", 15],
      ["In 30 minutes", 30],
      ["In 1 hour", 60],
    ]);
    setDialogState({
      open: true,
      title: "When should we remind you?",
      description: `Choose when to call ${callerName} back.`,
      options: [...reminderMinutes.keys()],
      onOk: (choice) => {
        const minutes = reminderMinutes.get(choice);
        if (!minutes) return;
        handleDeclineIncomingCall();
        setCallReminder({ callerName, remindAt: Date.now() + minutes * 60 * 1000 });
        showToast(`I'll remind you to call ${callerName} back in ${choice.replace("In ", "")}.`);
      },
    });
  };

  useEffect(() => {
    setStored("cs_call_reminder", callReminder);
  }, [callReminder]);

  useEffect(() => {
    if (!callReminder) return;
    const timer = window.setTimeout(() => {
      showToast(`Reminder: call ${callReminder.callerName} back.`);
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification("Call reminder", { body: `Call ${callReminder.callerName} back.` });
      }
      setCallReminder(null);
    }, Math.max(0, callReminder.remindAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [callReminder, showToast]);

  const callTimeoutRef = useRef<any>(null);

  useEffect(() => {
    if (activeCall?.status === "connected" && callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
  }, [activeCall?.status]);

  const startCall = (name: string, type: "voice" | "video", chatContext?: ChatItem) => {
    const identity = normalizeConnectionIdentity(name);
    const matchedChat = chatContext ?? chats.find((chat) =>
      [chat.n, chat.nick, chat.peerUsername]
        .some((value) => normalizeConnectionIdentity(value) === identity)
    );
    const matchedUser = platformUsers.find((user) =>
      [user.displayName, user.username, user.email]
        .some((value) => normalizeConnectionIdentity(value) === identity)
    );
    const isGroupCall = matchedChat?.type === "group" ||
      name.toLowerCase().includes("team") ||
      name.toLowerCase().includes("group") ||
      name.toLowerCase().includes("workspace");
    const targetUserId = matchedChat?.peerUserId || matchedUser?.id;
    if (!isGroupCall && connectionListStatus !== "ready") {
      showToast(connectionListStatus === "loading"
        ? "Checking your connection. Try again in a moment."
        : "Could not verify this connection. Refresh and try again.");
      return;
    }
    if (!isGroupCall && !(matchedChat ? isConnectedWithChat(matchedChat) : isConnectedWith(name))) {
      showToast(`You must be connected with ${name} to call. Connect first!`);
      soundFx.playCallEnd();
      return;
    }
    if (!isGroupCall && !targetUserId) {
      showToast("Could not identify this contact. Open their chat and try calling again.");
      return;
    }
    const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const peerAvatar = matchedUser?.avatar || matchedChat?.avatar;
    if (!realtime.sendCallInvite(callId, name, type === "video", peerAvatar, targetUserId)) {
      showToast("Call not started. Check your connection and try again.");
      return;
    }
    currentCallIdRef.current = callId;
    finalizedCallIdRef.current = null;
    setCallParticipants(
      currentUserId && targetUserId
        ? [
            { id: currentUserId, displayName: userProfile.name, avatar: "" },
            { id: targetUserId, displayName: name, avatar: peerAvatar || "" },
          ]
        : [],
    );

    setActiveCall({
      callId,
      name: isGroupCall ? `${name} (Group Call)` : name,
      type,
      status: "ringing",
      duration: 0,
      isInitiator: true,
      ownerUserId: currentUserId ?? "",
      ...(targetUserId ? { peerUserId: targetUserId } : {}),
      ...(matchedChat?.conversationId ? { conversationId: matchedChat.conversationId } : {}),
      ...(currentUserId ? { initiatorUserId: currentUserId } : {}),
      peerAvatar,
    });

    // Real 30-second ring timeout if recipient does not answer
    if (callTimeoutRef.current) clearTimeout(callTimeoutRef.current);
    callTimeoutRef.current = setTimeout(() => {
      if (currentCallIdRef.current !== callId) return;
      showToast(`${name} is unavailable`);
      endActiveCall();
    }, 30000);
  };

  const endActiveCall = (
    notifyRemote = true,
    requestedStatus?: "completed" | "missed" | "declined",
  ) => {
    const call = activeCallRef.current;
    if (!call || finalizedCallIdRef.current === call.callId) return;
    finalizedCallIdRef.current = call.callId;
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
    if (callIntervalRef.current) {
      clearInterval(callIntervalRef.current);
      callIntervalRef.current = null;
    }
    if (notifyRemote && call?.callId) {
      realtime.sendCallHangup(call.callId);
    }

    const status = requestedStatus ?? (call.status === "ringing" ? "missed" : "completed");
    const callRecord: CallRecordInput = {
      callId: call.callId,
      peerName: call.name,
      ...(call.peerUserId ? { peerUserId: call.peerUserId } : {}),
      ...(call.conversationId ? { conversationId: call.conversationId } : {}),
      ...(call.initiatorUserId ? { initiatorUserId: call.initiatorUserId } : {}),
      type: call.type,
      direction: call.isInitiator ? "outgoing" : "incoming",
      status,
      durationSeconds: call.duration,
    };
    void persistCallRecord(callRecord).catch((error: unknown) => {
      console.error("Could not save call history", error);
      showToast("Call ended, but call history could not be saved.");
    });
    if (call.isInitiator && call.conversationId) {
      void persistCallChatSummary(callRecord).catch((error: unknown) => {
        console.error("Could not add call to chat", error);
        showToast("Call ended, but its chat entry could not be saved.");
      });
    }
    const durationStr = `${Math.floor(call.duration / 60)}:${String(call.duration % 60).padStart(2, "0")}`;
    showToast(`Call ended · ${durationStr}`);

    currentCallIdRef.current = null;
    setCallParticipants([]);
    setActiveCall(null);
  };
  endActiveCallRef.current = endActiveCall;

  const clearCallsHistory = async () => {
    try {
      const response = await fetch("/api/calls", { method: "DELETE" });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not clear call history.");
      callHistoryRequestIdRef.current += 1;
      setCallsList([]);
      showToast("Call history cleared");
    } catch (error) {
      console.error("Could not clear call history", error);
      showToast(error instanceof Error ? error.message : "Could not clear call history.");
    }
  };

  // Canvas Whiteboard Logic
  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const c = canvasRef.current;
    if (!c) return [0, 0];
    const rect = c.getBoundingClientRect();
    return [
      ((e.clientX - rect.left) * c.width) / rect.width,
      ((e.clientY - rect.top) * c.height) / rect.height,
    ];
  };

  const updateEraserCursor = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (wsTool !== "er") return;
    const cursor = eraserCursorRef.current;
    const board = e.currentTarget.closest(".wsb");
    if (!cursor || !board) return;

    const boardRect = board.getBoundingClientRect();
    const canvasRect = e.currentTarget.getBoundingClientRect();
    const diameter = Math.max(8, (wsBrushWidth * 8 * canvasRect.width) / e.currentTarget.width);
    cursor.style.left = `${e.clientX - boardRect.left}px`;
    cursor.style.top = `${e.clientY - boardRect.top}px`;
    cursor.style.width = `${diameter}px`;
    cursor.style.height = `${diameter}px`;
    cursor.style.opacity = "1";
  };

  const hideEraserCursor = () => {
    if (eraserCursorRef.current) eraserCursorRef.current.style.opacity = "0";
  };

  const drawStroke = (x: number, y: number) => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalCompositeOperation = wsTool === "er" ? "destination-out" : "source-over";
    ctx.globalAlpha = wsTool === "hl" ? 0.35 : 1;
    ctx.strokeStyle = wsColor === "ink" ? (currentTheme === "dark" ? "#eaf3f0" : "#10201c") : wsColor;
    ctx.lineWidth = wsBrushWidth * 2 * (wsTool === "hl" ? 3 : wsTool === "er" ? 4 : 1);

    ctx.beginPath();
    ctx.moveTo(lastPos.current[0], lastPos.current[1]);
    ctx.lineTo(x + 0.01, y);
    ctx.stroke();
    ctx.restore();
    lastPos.current = [x, y];
  };

  const broadcastWhiteboardSegment = (
    points: { x: number; y: number }[],
    isEnd: boolean
  ) => {
    const canvas = canvasRef.current;
    if (!canvas || !whiteboardStrokeIdRef.current) return;
    realtime.sendWhiteboardStroke({
      workspaceId: workspaceId || undefined,
      points: points.map((point) => ({
        x: point.x / canvas.width,
        y: point.y / canvas.height,
      })),
      color: wsColor === "ink" ? (currentTheme === "dark" ? "#eaf3f0" : "#10201c") : wsColor,
      width: wsBrushWidth * 2 * (wsTool === "hl" ? 3 : wsTool === "er" ? 4 : 1),
      tool: wsTool,
      normalized: true,
      strokeId: whiteboardStrokeIdRef.current,
      isEnd,
    });
  };

  const handlePointerDownCanvas = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    updateEraserCursor(e);
    isDrawing.current = true;
    whiteboardStrokeIdRef.current = createUuid();
    const pt = getCanvasPoint(e);
    lastPos.current = pt;
    const c = canvasRef.current;
    if (c) {
      const ctx = c.getContext("2d");
      if (ctx) {
        canvasUndoStack.current.push(ctx.getImageData(0, 0, c.width, c.height));
        if (canvasUndoStack.current.length > 20) canvasUndoStack.current.shift();
        canvasRedoStack.current = [];
        refreshCanvasHistory();
      }
    }
    drawStroke(pt[0], pt[1]);
  };

  const handlePointerMoveCanvas = (e: React.PointerEvent<HTMLCanvasElement>) => {
    updateEraserCursor(e);
    if (!isDrawing.current) return;
    const from = lastPos.current;
    const pt = getCanvasPoint(e);
    drawStroke(pt[0], pt[1]);
    broadcastWhiteboardSegment(
      [{ x: from[0], y: from[1] }, { x: pt[0], y: pt[1] }],
      false
    );
  };

  const handlePointerUpCanvas = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawing.current) return;
    const from = lastPos.current;
    const pt = getCanvasPoint(e);
    drawStroke(pt[0], pt[1]);
    broadcastWhiteboardSegment(
      [{ x: from[0], y: from[1] }, { x: pt[0], y: pt[1] }],
      true
    );
    isDrawing.current = false;
    whiteboardStrokeIdRef.current = null;
    if (e.pointerType === "touch") hideEraserCursor();
    if (canvasRef.current) publishWhiteboardSnapshot(canvasRef.current);
  };

  const handleUndoCanvas = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    const prev = canvasUndoStack.current.pop();
    if (ctx && prev) {
      canvasRedoStack.current.push(ctx.getImageData(0, 0, c.width, c.height));
      if (canvasRedoStack.current.length > 20) canvasRedoStack.current.shift();
      ctx.putImageData(prev, 0, 0);
      refreshCanvasHistory();
      publishWhiteboardSnapshot(c);
    }
  };

  const handleRedoCanvas = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    const next = canvasRedoStack.current.pop();
    if (ctx && next) {
      canvasUndoStack.current.push(ctx.getImageData(0, 0, c.width, c.height));
      if (canvasUndoStack.current.length > 20) canvasUndoStack.current.shift();
      ctx.putImageData(next, 0, 0);
      refreshCanvasHistory();
      publishWhiteboardSnapshot(c);
    }
  };

  const handleClearCanvas = () => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (ctx) {
      canvasUndoStack.current.push(ctx.getImageData(0, 0, c.width, c.height));
      if (canvasUndoStack.current.length > 20) canvasUndoStack.current.shift();
      canvasRedoStack.current = [];
      refreshCanvasHistory();
      ctx.clearRect(0, 0, c.width, c.height);
      clearPersistedWhiteboard();
      updateWhiteboardSnapshot(null);
      realtime.sendWhiteboardClear(workspaceId || undefined);
      showToast("Canvas cleared");
    }
  };

  useEffect(() => {
    const handleWhiteboardShortcut = (event: KeyboardEvent) => {
      if (activeTab !== "workspace" || wsTab !== "board") return;
      if ((!event.metaKey && !event.ctrlKey) || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select"))
      ) return;

      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) handleRedoCanvas();
        else handleUndoCanvas();
      } else if (key === "y" && event.ctrlKey) {
        event.preventDefault();
        handleRedoCanvas();
      }
    };

    window.addEventListener("keydown", handleWhiteboardShortcut);
    return () => window.removeEventListener("keydown", handleWhiteboardShortcut);
  }, [activeTab, wsTab, canvasHistory, handleUndoCanvas, handleRedoCanvas]);

  const handleExportCanvas = () => {
    const c = canvasRef.current;
    if (!c) return;
    try {
      const link = document.createElement("a");
      link.download = `connectsphere-whiteboard-${Date.now()}.png`;
      link.href = c.toDataURL("image/png");
      link.click();
      showToast("Whiteboard exported as PNG");
    } catch {
      showToast("Could not export image");
    }
  };

  const publishStickyCards = (cards: StickyCard[]) => {
    setStickyCards(cards);
    sendWorkspaceEvent("collab:sticky", { cards });
  };

  const handleAddStickyCard = () => {
    const colors = ["#fde68a", "#bbf7d0", "#bfdbfe", "#fbcfe8"];
    const newCard: StickyCard = {
      id: Date.now(),
      x: 40 + Math.random() * 80,
      y: 60 + Math.random() * 60,
      text: "New note",
      bg: colors[stickyCards.length % colors.length] ?? "#fde68a",
    };
    publishStickyCards([...stickyCards, newCard]);
    showToast("Sticky note added");
  };

  const publishWorkspaceTasks = (tasks: [string, boolean][]) => {
    setWsTasks(tasks);
    sendWorkspaceEvent("collab:task", { tasks });
    for (const [text, checked] of tasks) {
      if (noteTaskNamesRef.current.has(text.trim())) {
        notesEditorRef.current?.setTaskCompletion(text, checked);
      }
    }
  };

  const handleNotesTasksChange = (noteTasks: { text: string; checked: boolean }[]) => {
    const previousNoteTasks = noteTaskNamesRef.current;
    const currentNoteTasks = new Set(noteTasks.map((task) => task.text.trim()));
    noteTaskNamesRef.current = currentNoteTasks;
    const mergedTasks = wsTasks
      .filter(([text]) => !previousNoteTasks.has(text.trim()))
      .map(([text, checked]) => [text, checked] as [string, boolean]);
    for (const { text, checked } of noteTasks) {
      const existing = mergedTasks.findIndex(([taskText]) => taskText.trim() === text.trim());
      if (existing >= 0) mergedTasks[existing] = [mergedTasks[existing]?.[0] ?? text, checked];
      else if (!previousNoteTasks.has(text.trim())) mergedTasks.push([text, checked]);
    }
    if (mergedTasks.length === wsTasks.length &&
      mergedTasks.every(([text, checked], index) =>
        text === wsTasks[index]?.[0] && checked === wsTasks[index]?.[1]
      )) return;
    setWsTasks(mergedTasks);
    sendWorkspaceEvent("collab:task", { tasks: mergedTasks });
  };

  const gameZoneUsers = useMemo<GameZonePlayer[]>(() => platformUsers
    .filter((user): user is PlatformUser & { id: string } =>
      Boolean(
        user.id &&
        user.id !== currentUserId &&
        !isCurrentPlatformUser(user) &&
        !isPlatformUserBlocked(user)
      )
    )
    .map((user) => ({
      id: user.id,
      displayName: user.displayName,
      username: user.username,
      ...(user.avatar ? { avatar: user.avatar } : {}),
    }    )), [
      platformUsers,
      currentUserId,
      blockedUsers,
      userProfile.name,
      userProfile.user,
      userProfile.email,
    ]);

  const searchGameZoneUsers = useCallback(async (query: string): Promise<GameZonePlayer[]> => {
    const response = await fetch(`/api/auth/users?query=${encodeURIComponent(query)}`);
    const result = await response.json() as {
      users?: PlatformUser[];
      error?: { message?: string };
    };
    if (!response.ok) throw new Error(result.error?.message || "Could not search users.");
    return (result.users ?? [])
      .filter((user): user is PlatformUser & { id: string } =>
        Boolean(
          user.id &&
          user.id !== currentUserId &&
          !isCurrentPlatformUser(user) &&
          !blockedPeerIdsRef.current.has(user.id)
        )
      )
      .map((user) => ({
        id: user.id,
        displayName: user.displayName,
        username: user.username,
        ...(user.avatar ? { avatar: user.avatar } : {}),
      }));
  }, [currentUserId, userProfile.name, userProfile.user, userProfile.email]);

  const handleGameInvite = (targetUserId: string) => {
    const target = gameZoneUsers.find((user) => user.id === targetUserId) ||
      [ticTacToeGame?.players.X, ticTacToeGame?.players.O]
        .find((player) => player?.id === targetUserId);
    if (!target) {
      showToast("Choose a valid ConnectSphere user.");
      return;
    }
    setGameInviteStatuses((previous) => ({ ...previous, [targetUserId]: "Sending…" }));
    if (!realtime.sendGameInvite(targetUserId)) {
      setGameInviteStatuses((previous) => {
        const next = { ...previous };
        delete next[targetUserId];
        return next;
      });
      showToast("Connect to the realtime server before inviting someone.");
    }
  };

  const handleGameInviteResponse = (inviteId: string, accepted: boolean) => {
    if (!realtime.respondToGameInvite(inviteId, accepted)) {
      showToast("Connect to the realtime server to respond to this invitation.");
      return;
    }
    setGameInvitations((previous) => previous.filter((invite) => invite.inviteId !== inviteId));
  };

  const handleTicTacToeMove = (cellIndex: number) => {
    if (!ticTacToeGame || !realtime.sendGameMove(ticTacToeGame.gameId, cellIndex)) {
      showToast("Connect to the realtime server to play.");
    }
  };

  const handleShareWorkspace = async (user: PlatformUser) => {
    const userId = user.id;
    if (!userId || !workspaceId || !isWorkspaceOwner || workspaceSharePendingId) return;
    setWorkspaceSharePendingId(userId);
    setWorkspaceShareError("");

    try {
      const inviteResponse = await fetch(
        `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ userId }),
        }
      );
      const inviteResult = await inviteResponse.json() as { error?: { message?: string } };
      if (!inviteResponse.ok) {
        throw new Error(inviteResult.error?.message || "Could not grant this contact workspace access.");
      }
      setWorkspaceMembers((previous) => previous.some((member) => member.id === userId)
        ? previous
        : [...previous, {
            id: userId,
            role: "member",
            displayName: user.displayName,
            username: user.username.replace(/^@/, ""),
            avatar: user.avatar,
          }]);

      const existingChat = chats.find((chat) =>
        chat.type === "dm" && (
          chat.peerUserId === user.id ||
          chat.peerUsername?.replace(/^@/, "").toLowerCase() === user.username.replace(/^@/, "").toLowerCase()
        )
      );
      let conversationId = existingChat?.conversationId;
      if (!conversationId) {
        const response = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: user.displayName,
            type: "direct",
            peerUserId: user.id,
          }),
        });
        const result = await response.json() as {
          conversation?: { id?: string };
          error?: { message?: string };
        };
        if (!response.ok || !result.conversation?.id) {
          throw new Error(result.error?.message || "Could not open this contact’s chat.");
        }
        conversationId = result.conversation.id;
      }

      const inviteUrl = new URL("/", window.location.origin);
      inviteUrl.searchParams.set("workspaceId", workspaceId);
      inviteUrl.hash = "workspace";
      const workspaceUrl = inviteUrl.toString();
      const text = `Join me in the ConnectSphere workspace: ${workspaceUrl}`;
      const messageId = createUuid();
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: messageId, idempotencyKey: messageId, text }),
      });
      const result = await response.json() as {
        message?: { id?: string; createdAt?: string };
        error?: { message?: string };
      };
      if (!response.ok || !result.message?.id) {
        throw new Error(result.error?.message || "Could not share the workspace.");
      }

      const id = result.message.id;
      const messageAt = result.message.createdAt || new Date().toISOString();
      const time = result.message.createdAt
        ? formatCallTimestamp(result.message.createdAt)
        : getNow();
      const message: ChatMessage = { id, type: "me", text, time, createdAt: messageAt, status: "sent" };
      const online = isContactOnline(user.username) || isContactOnline(user.displayName);
      const fallbackChat: ChatItem = {
        id: existingChat?.id ?? Date.now(),
        conversationId,
        peerUserId: user.id,
        peerUsername: user.username,
        n: user.displayName,
        c: existingChat?.c ?? GRADIENTS[chats.length % GRADIENTS.length]!,
        i: user.displayName[0]?.toUpperCase() || "C",
        avatar: user.avatar || existingChat?.avatar,
        on: online ? 1 : 0,
        last: text,
        t: formatConversationTimestamp(messageAt, new Date(lastSeenClock)),
        lastMessageAt: messageAt,
        u: 0,
        type: "dm",
        stat: online ? "Online" : "Offline",
        pin: existingChat?.pin ?? "",
        msgs: existingChat?.msgs ?? [],
      };
      setChats((previous) => {
        const existingIndex = previous.findIndex((chat) =>
          chat.conversationId === conversationId || chat.peerUserId === user.id
        );
        const base = existingIndex >= 0 ? previous[existingIndex]! : fallbackChat;
        const updated: ChatItem = {
          ...base,
          conversationId,
          peerUserId: user.id,
          peerUsername: user.username,
          last: `You: ${text}`,
          t: formatConversationTimestamp(messageAt, new Date(lastSeenClock)),
          lastMessageAt: messageAt,
          msgs: base.msgs.some((item) => item.id === id) ? base.msgs : [...base.msgs, message],
        };
        return [
          updated,
          ...previous.filter((_, index) => index !== existingIndex),
        ];
      });
      realtime.send("chat:message", {
        id,
        conversationId,
        conversationType: "direct",
        targetUserId: user.id,
        targetUsername: user.username,
        senderId: currentUserId || userProfile.user.replace(/^@/, "").toLowerCase(),
        sender: userProfile.name,
        senderName: userProfile.name,
        senderUsername: userProfile.user.replace(/^@/, ""),
        senderAvatar: userProfile.avatar || userProfile.name[0],
        text,
        time,
      }, conversationId);

      setWorkspaceShareOpen(false);
      setWorkspaceShareQuery("");
      showToast(`Workspace shared with ${user.displayName}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not share the workspace.";
      setWorkspaceShareError(message);
      showToast(message);
    } finally {
      setWorkspaceSharePendingId(null);
    }
  };

  const handleStartChatWithName = async (name: string) => {
    if (!name.trim()) return;
    const cleanName = name.trim();
    const cleanLookup = cleanName.replace(/^@/, "").toLowerCase();
    const matchingPeers = platformUsers.filter((user) =>
      user.username.replace(/^@/, "").toLowerCase() === cleanLookup ||
      user.displayName.toLowerCase() === cleanName.toLowerCase()
    );
    const peer = matchingPeers.find((user) =>
      user.username.replace(/^@/, "").toLowerCase() === cleanLookup
    ) ?? (matchingPeers.length === 1 ? matchingPeers[0] : undefined);

    if (
      peer &&
      ((currentUserId && peer.id === currentUserId) ||
        peer.username.replace(/^@/, "").toLowerCase() === userProfile.user.replace(/^@/, "").toLowerCase())
    ) {
      showToast("You can’t start a chat with your own account.");
      return;
    }

    const connected =
      isConnectedWith(cleanName) ||
      (peer ? isConnectedWith(peer.username) || isConnectedWith(peer.displayName) : false);

    // Must be connected to chat
    if (!connected) {
      showToast(`You need to connect with ${cleanName} before chatting.`);
      void handleSendConnectionRequest(peer || cleanName);
      return;
    }

    const existing = (peer && chats.find((chat) =>
      (peer.id && chat.peerUserId === peer.id) ||
      chat.peerUsername?.replace(/^@/, "").toLowerCase() === peer.username.replace(/^@/, "").toLowerCase()
    )) ?? chats.find(
      (chat) =>
        (!peer && chat.n.toLowerCase() === cleanName.toLowerCase()) ||
        (!peer && chat.nick?.toLowerCase() === cleanName.toLowerCase())
    );
    if (existing) {
      if (peer) {
        setChats((previous) => previous.map((chat) =>
          chat.id === existing.id
            ? {
                ...chat,
                peerUserId: peer.id ?? chat.peerUserId,
                peerUsername: peer.username,
                avatar: getSafeAvatar(peer.avatar, peer.displayName),
              }
            : chat
        ));
      }
      if (!existing.conversationId) {
        if (!peer?.id) {
          showToast(`Could not find a registered account for ${cleanName}. Refresh People and try again.`);
          return;
        }
        try {
          const response = await fetch("/api/conversations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: peer.displayName, type: "direct", peerUserId: peer.id }),
          });
          const result = await response.json() as {
            conversation?: { id?: string };
            error?: { message?: string };
          };
          if (!response.ok || !result.conversation?.id) {
            throw new Error(result.error?.message || "Could not create this conversation.");
          }
          const conversationId = result.conversation.id;
          setChats((previous) => previous.map((chat) =>
            chat.id === existing.id
              ? { ...chat, conversationId, peerUserId: peer.id }
              : chat
          ));
        } catch (error) {
          showToast(error instanceof Error ? error.message : "Could not create this conversation.");
          return;
        }
      }
      setCurrentChatId(existing.id);
      setMobileChatOpen(true);
      setNewChatModalOpen(false);
      setNewChatSearchQuery("");
      showToast(`Opened chat with ${existing.nick || existing.n}`);
      return;
    }

    if (!peer?.id) {
      showToast(`Could not find a registered account for ${cleanName}. Refresh People and try again.`);
      return;
    }

    let conversationId: string;
    try {
      const response = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: peer.displayName, type: "direct", peerUserId: peer.id }),
      });
      const result = await response.json() as {
        conversation?: { id?: string };
        error?: { message?: string };
      };
      if (!response.ok || !result.conversation?.id) {
        throw new Error(result.error?.message || "Could not create this conversation.");
      }
      conversationId = result.conversation.id;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not create this conversation.");
      return;
    }

    const createdAt = new Date().toISOString();
    const newChat: ChatItem = {
      id: Date.now(),
      conversationId,
      peerUserId: peer.id,
      peerUsername: peer.username,
      avatar: getSafeAvatar(peer.avatar, peer.displayName),
      n: cleanName,
      c: GRADIENTS[chats.length % 4] ?? GRADIENTS[0]!,
      i: cleanName[0]!.toUpperCase(),
      on: isContactOnline(cleanName) ? 1 : 0,
      last: "Chat started",
      t: formatConversationTimestamp(createdAt, new Date(lastSeenClock)),
      lastMessageAt: createdAt,
      u: 0,
      type: "dm",
      stat: isContactOnline(cleanName) ? "Online" : "Offline",
      pin: "",
      msgs: [],
    };
    setChats((prev) => [newChat, ...prev]);
    setCurrentChatId(newChat.id);
    setMobileChatOpen(true);
    setNewChatModalOpen(false);
    setNewChatSearchQuery("");
    soundFx.playSent();
    showToast(`Chat started with ${cleanName}`);
  };

  const createGroup = async () => {
    const name = newGroupName.trim();
    if (!name) {
      setGroupCreateError("Enter a name for the group.");
      return;
    }
    if (newGroupMemberIds.length === 0) {
      setGroupCreateError("Select at least one member to create a group.");
      return;
    }

    setGroupCreatePending(true);
    setGroupCreateError("");
    try {
      const response = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          type: "group",
          description: "",
          avatar: "",
          memberIds: newGroupMemberIds,
        }),
      });
      const result = await response.json() as {
        conversation?: Conversation;
        error?: { message?: string };
      };
      const conversation = result.conversation;
      if (!response.ok || !conversation?.id) {
        throw new Error(result.error?.message || "Could not create the group.");
      }

      const createdAt = new Date().toISOString();
      const group: ChatItem = {
        id: Date.now(),
        conversationId: conversation.id,
        n: conversation.name,
        c: GRADIENTS[chats.length % GRADIENTS.length]!,
        i: conversation.name[0]?.toUpperCase() || "G",
        on: 0,
        last: "Group created",
        t: formatConversationTimestamp(createdAt, new Date(lastSeenClock)),
        lastMessageAt: createdAt,
        u: 0,
        type: "group",
        stat: formatGroupOnlineCount(getOnlineGroupMemberCount(conversation.members, onlineUsersSet)),
        pin: "",
        msgs: [],
        avatar: conversation.avatar,
        members: conversation.members,
        currentUserRole: conversation.currentUserRole,
        groupPermissions: conversation.groupPermissions,
        description: conversation.description,
      };
      setChats((previous) => [group, ...previous.filter((chat) => chat.conversationId !== conversation.id)]);
      setCurrentChatId(group.id);
      setMobileChatOpen(true);
      setCreateGroupModalOpen(false);
      setNewGroupName("");
      setNewGroupSearchQuery("");
      setNewGroupMemberIds([]);
      setNewChatSearchQuery("");
      showToast(`Group "${conversation.name}" created`);
    } catch (error) {
      setGroupCreateError(error instanceof Error ? error.message : "Could not create the group.");
    } finally {
      setGroupCreatePending(false);
    }
  };

  const addGroupMembers = async () => {
    if (!currentChat.conversationId || selectedGroupMemberIds.length === 0) return;
    setGroupMemberPending(true);
    setGroupMemberError("");
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(currentChat.conversationId)}/members`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberIds: selectedGroupMemberIds }),
        },
      );
      const result = await response.json() as {
        addedMemberIds?: string[];
        error?: { message?: string };
      };
      if (!response.ok) {
        throw new Error(result.error?.message || "Could not add group members.");
      }

      const addedIds = result.addedMemberIds ?? [];
      const addedMembers: ConversationMember[] = platformUsers
        .filter((user): user is PlatformUser & { id: string } =>
          Boolean(user.id) && addedIds.includes(user.id)
        )
        .map((user) => ({
          id: user.id,
          name: user.displayName,
          avatar: getSafeAvatar(user.avatar, user.displayName),
          role: "member",
        }));
      setChats((previous) => previous.map((chat) => {
        if (chat.conversationId !== currentChat.conversationId) return chat;
        const existingIds = new Set((chat.members ?? []).map((member) => member.id));
        const members = [...(chat.members ?? []), ...addedMembers.filter((member) => !existingIds.has(member.id))];
        return {
          ...chat,
          members,
          stat: formatGroupOnlineCount(getOnlineGroupMemberCount(members, onlineUsersSet)),
        };
      }));
      setSelectedGroupMemberIds([]);
      setGroupMemberPickerOpen(false);
      setGroupMemberSearchQuery("");
      showToast(addedMembers.length > 0
        ? `Added ${addedMembers.length} member${addedMembers.length === 1 ? "" : "s"}`
        : "Those members are already in the group");
    } catch (error) {
      setGroupMemberError(error instanceof Error ? error.message : "Could not add group members.");
    } finally {
      setGroupMemberPending(false);
    }
  };

  const createGroupInviteLink = async () => {
    const conversationId = currentChat.conversationId;
    if (!conversationId || !currentUserIsGroupAdmin) return;
    if (
      groupInviteLink?.conversationId === conversationId &&
      Date.parse(groupInviteLink.expiresAt) > Date.now()
    ) {
      setGroupInviteModalOpen(true);
      return;
    }

    setGroupInviteModalOpen(true);
    setGroupInviteCreating(true);
    setGroupInviteCreateError("");
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/invites`,
        { method: "POST" },
      );
      const result = await response.json() as {
        token?: string;
        expiresAt?: string;
        error?: { message?: string };
      };
      if (!response.ok || !result.token || !result.expiresAt) {
        throw new Error(result.error?.message || "Could not create a group invite link.");
      }

      const url = new URL(window.location.href);
      url.searchParams.delete("groupInvite");
      url.hash = `groupInvite=${result.token}`;
      setGroupInviteLink({
        conversationId,
        url: url.toString(),
        expiresAt: result.expiresAt,
      });
    } catch (error) {
      setGroupInviteCreateError(
        error instanceof Error ? error.message : "Could not create a group invite link."
      );
    } finally {
      setGroupInviteCreating(false);
    }
  };

  const copyGroupInviteLink = async () => {
    if (!groupInviteLink) return;
    try {
      await navigator.clipboard.writeText(groupInviteLink.url);
      showToast("Invite link copied. Send it to the people you want to invite.");
    } catch {
      setGroupInviteCreateError("Could not copy the invite link. Use Share or select and copy it manually.");
    }
  };

  const shareGroupInviteLink = async () => {
    if (!groupInviteLink) return;
    if (!navigator.share) {
      await copyGroupInviteLink();
      return;
    }
    try {
      await navigator.share({
        title: `Join ${currentChat.nick || currentChat.n}`,
        text: `You're invited to join ${currentChat.nick || currentChat.n} on ConnectSphere.`,
        url: groupInviteLink.url,
      });
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) {
        setGroupInviteCreateError(
          error instanceof Error ? error.message : "Could not share the invite link."
        );
      }
    }
  };

  const clearIncomingGroupInvite = () => {
    setIncomingGroupInviteToken(null);
    setIncomingGroupInvite(null);
    setIncomingGroupInviteError("");
    const url = new URL(window.location.href);
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
    hashParams.delete("groupInvite");
    url.hash = hashParams.toString();
    window.history.replaceState(window.history.state, "", url);
  };

  const joinGroupFromInvite = async () => {
    if (!incomingGroupInviteToken || !currentUserId) {
      setIncomingGroupInviteError("Sign in to join this group.");
      return;
    }
    setIncomingGroupInviteJoining(true);
    setIncomingGroupInviteError("");
    try {
      const response = await fetch(
        `/api/conversations/invites/${encodeURIComponent(incomingGroupInviteToken)}/accept`,
        { method: "POST" },
      );
      const result = await response.json() as {
        alreadyMember?: boolean;
        conversation?: Conversation;
        error?: { message?: string };
      };
      const conversation = result.conversation;
      if (!response.ok || !conversation?.id) {
        throw new Error(result.error?.message || "Could not join this group.");
      }

      const existing = chats.find((chat) => chat.conversationId === conversation.id);
      const name = conversation.name || "Group";
      const group: ChatItem = {
        id: existing?.id ?? Date.now(),
        conversationId: conversation.id,
        n: name,
        c: existing?.c ?? GRADIENTS[chats.length % GRADIENTS.length]!,
        i: name[0]?.toUpperCase() || "G",
        on: existing?.on ?? 0,
        last: existing?.last ?? "Chat started",
        t: existing?.t ?? "now",
        u: existing?.u ?? 0,
        type: "group",
        stat: formatGroupOnlineCount(getOnlineGroupMemberCount(conversation.members, onlineUsersSet)),
        pin: existing?.pin ?? "",
        msgs: existing?.msgs ?? [],
        avatar: conversation.avatar,
        members: conversation.members,
        currentUserRole: conversation.currentUserRole,
        groupPermissions: conversation.groupPermissions,
        description: conversation.description,
      };
      setChats((previous) => [
        group,
        ...previous.filter((chat) => chat.conversationId !== conversation.id),
      ]);
      setCurrentChatId(group.id);
      setActiveTab("chats");
      setMobileChatOpen(true);
      setInfoOpen(false);
      clearIncomingGroupInvite();
      showToast(result.alreadyMember ? `You’re already in ${name}` : `Joined ${name}`);
    } catch (error) {
      setIncomingGroupInviteError(
        error instanceof Error ? error.message : "Could not join this group."
      );
    } finally {
      setIncomingGroupInviteJoining(false);
    }
  };

  const updateGroupMemberRole = async (
    memberId: string,
    role: Exclude<ConversationMember["role"], "owner">,
  ) => {
    const conversationId = currentChat.conversationId;
    if (!conversationId || !currentUserIsGroupAdmin) return;
    setGroupAdminActionPending(true);
    setGroupAdminActionError("");
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(memberId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role }),
        },
      );
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not update the member role.");

      setChats((previous) => previous.map((chat) => {
        if (chat.conversationId !== conversationId) return chat;
        const members = (chat.members ?? []).map((member) =>
          member.id === memberId ? { ...member, role } : member
        );
        return { ...chat, members };
      }));
      showToast("Group role updated");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not update the member role.";
      setGroupAdminActionError(message);
      showToast(message);
    } finally {
      setGroupAdminActionPending(false);
    }
  };

  const removeGroupMember = async (member: ConversationMember) => {
    const conversationId = currentChat.conversationId;
    if (!conversationId || member.id === currentUserId) return;
    if (!window.confirm(`Remove ${member.name} from this group?`)) return;
    setGroupAdminActionPending(true);
    setGroupAdminActionError("");
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(member.id)}`,
        { method: "DELETE" },
      );
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not remove the group member.");

      setChats((previous) => previous.map((chat) => {
        if (chat.conversationId !== conversationId) return chat;
        const members = (chat.members ?? []).filter((item) => item.id !== member.id);
        return {
          ...chat,
          members,
          stat: formatGroupOnlineCount(getOnlineGroupMemberCount(members, onlineUsersSet)),
        };
      }));
      showToast(`${member.name} removed from the group`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not remove the group member.";
      setGroupAdminActionError(message);
      showToast(message);
    } finally {
      setGroupAdminActionPending(false);
    }
  };

  const updateGroupPermission = async (key: keyof GroupPermissions, mode: "everyone" | "admins") => {
    const conversationId = currentChat.conversationId;
    if (!conversationId || !currentUserIsGroupAdmin) return;
    if (currentGroupPermissions[key] === mode) return;
    const groupPermissions = { ...currentGroupPermissions, [key]: mode };
    setGroupAdminActionPending(true);
    setGroupAdminActionError("");
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ groupPermissions }),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) throw new Error(result.error?.message || "Could not save group permissions.");

      setChats((previous) => previous.map((chat) =>
        chat.conversationId === conversationId ? { ...chat, groupPermissions } : chat
      ));
      showToast("Group permissions saved");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save group permissions.";
      setGroupAdminActionError(message);
      showToast(message);
    } finally {
      setGroupAdminActionPending(false);
    }
  };

  const handleGroupAvatarUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;

    const conversationId = currentChat.conversationId;
    if (currentChat.type !== "group" || !conversationId) {
      setGroupAvatarError("This group is not available to update.");
      return;
    }

    setGroupAvatarSaving(true);
    setGroupAvatarError("");
    try {
      const avatar = await createCompressedProfileAvatar(file);
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatar }),
      });
      const result = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        throw new Error(result.error?.message || "Could not save the group photo.");
      }

      setChats((previous) => previous.map((chat) =>
        chat.conversationId === conversationId ? { ...chat, avatar } : chat
      ));
      showToast("Group photo updated");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not update the group photo.";
      setGroupAvatarError(message);
      showToast(message);
    } finally {
      setGroupAvatarSaving(false);
    }
  };

  const handleDeleteStickyCard = (id: number) => {
    publishStickyCards(stickyCards.filter((card) => card.id !== id));
  };

  // App PIN Lock Handlers
  const handlePinDigit = (digit: string) => {
    if (pinEntry.length >= 4) return;
    const nextPin = pinEntry + digit;
    setPinEntry(nextPin);
    soundFx.playDtmf(digit);

    if (nextPin.length === 4) {
      void verifyAppPin(nextPin).then((verified) => {
        if (verified) {
          setIsAppLocked(false);
          setPinEntry("");
          setPinError(false);
          showToast("App unlocked");
          return;
        }
        setPinError(true);
        setTimeout(() => {
          setPinEntry("");
          setPinError(false);
        }, 500);
      });
    }
  };

  // Filtered Chats
  const filteredChats = chats
    .filter((c) => {
      const q = searchQuery.toLowerCase();
      const matchName = (c.nick || c.n).toLowerCase().includes(q);
      const matchLast = c.type !== "locked" && c.last.toLowerCase().includes(q);
      return matchName || matchLast;
    })
    .filter((c) => {
      if (chatFilter === "unread") return c.type !== "locked" && c.u > 0;
      if (chatFilter === "groups") return c.type === "group";
      if (chatFilter === "locked") return c.type === "locked";
      return true;
    });
  const emptyChatsMessage = searchQuery.trim()
    ? chatFilter === "all"
      ? "No chats match your search."
      : "No chats match this search and filter."
    : chatFilter === "unread"
      ? "You're all caught up. No unread chats."
      : chatFilter === "groups"
        ? "No group chats yet."
        : chatFilter === "locked"
          ? "No locked chats yet."
          : "No conversations yet.";
  const unreadChatsCount = chats.reduce((total, chat) => total + chat.u, 0);

  const deleteCurrentChat = async () => {
    if (currentChat.id === 0) return;
    try {
      if (currentChat.conversationId) {
        if (!currentUserId) throw new Error("Your session is still loading. Try deleting the chat again.");
        const path = currentChat.type === "group"
          ? `/api/conversations/${encodeURIComponent(currentChat.conversationId)}/members/${encodeURIComponent(currentUserId)}`
          : `/api/conversations/${encodeURIComponent(currentChat.conversationId)}`;
        const response = await fetch(path, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const result = await response.json() as { error?: { message?: string } };
        if (!response.ok) throw new Error(result.error?.message || "Could not delete this chat.");
      }

      const remaining = chats.filter((chat) => chat.id !== currentChat.id);
      setChats(remaining);
      setCurrentChatId(remaining[0]?.id ?? 0);
      setMobileChatOpen(false);
      showToast(currentChat.type === "group" ? "You left the group" : "Chat deleted");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "Could not delete this chat.");
    }
  };

  const confirmDeleteCurrentChat = () => {
    if (currentChat.id === 0) return;
    setDialogState({
      open: true,
      title: currentChat.type === "group" ? "Leave group?" : "Delete chat?",
      description: currentChat.type === "group"
        ? "You will leave this group and stop receiving its messages."
        : "This removes the chat from your list. The other person keeps their copy.",
      okLabel: currentChat.type === "group" ? "Leave group" : "Delete chat",
      isDanger: true,
      onOk: () => { void deleteCurrentChat(); },
    });
  };

  if (isAuthChecking) {
    return (
      <main className="auth-signin-transition auth-session-check" role="status" aria-live="polite">
        <div className="auth-signin-card">
          <div className="auth-signin-visual" aria-hidden="true">
            <span className="auth-signin-orbit auth-signin-orbit-outer" />
            <span className="auth-signin-orbit auth-signin-orbit-inner" />
            <div className="auth-signin-logo">
              <img src="/icon.svg" alt="" />
            </div>
          </div>
          <strong>Checking your session</strong>
          <p>Getting Connect Sphere ready</p>
          <div className="auth-session-status" aria-hidden="true">
            <span className="auth-session-status-dot" />
            <span>Verifying securely</span>
          </div>
          <div className="auth-signin-progress" aria-hidden="true">
            <span />
          </div>
        </div>
      </main>
    );
  }

  if (!isLoggedIn) {
    return (
      <WhatsAppAuth
        isOpen
        onSignedIn={(user, isNewUser) => {
          setActiveTab("chats");
          setMobileChatOpen(false);
          setCurrentUserId(user.id);
          setUserProfile((previous) => {
            const uName = user.username.replace("@", "");
            return {
              ...previous,
              name: user.displayName,
              user: `@${uName}`,
              username: uName,
              email: user.email || "",
              avatar: user.avatar || "",
              avatarConfig: user.avatarConfig || previous.avatarConfig,
            };
          });
          setIsLoggedIn(true);

          if (isNewUser) {
            // Apply required default appearance for new users: Dark Theme, Pink Accent (#e0527a), Mesh Wallpaper
            setCurrentTheme("dark");
            setAccentColor(DEFAULT_ACCENT);
            setWallpaper("mesh");
            setStored("cs_theme", "dark");
            setStored("cs_accent", DEFAULT_ACCENT);
            setStored("cs_wallpaper", "mesh");
            document.documentElement.dataset.theme = "dark";
            document.documentElement.style.setProperty("--acc", DEFAULT_ACCENT);
            document.documentElement.style.setProperty("--out", DEFAULT_ACCENT);
            document.documentElement.style.setProperty(
              "--acc2",
              `color-mix(in srgb, ${DEFAULT_ACCENT} 75%, #000)`
            );
            document.body.dataset.wp = "mesh";
          }

          showToast("Welcome to ConnectSphere!");
        }}
      />
    );
  }

  return (
    <div
      className={`app ${infoOpen && !isCurrentChatRestricted ? "info-on" : ""} ${activeTab !== "chats" ? "pg" : ""}`}
      id="app"
      style={{
        "--chat-list-width": `${chatListPaneWidth}px`,
        "--chat-info-width": `${chatInfoPaneWidth}px`,
      } as React.CSSProperties}
    >
      {/* Hidden file pickers for attachments */}
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={handleSelectPhoto}
      />
      <input
        ref={docInputRef}
        type="file"
        accept=".pdf,.doc,.docx,.txt,.zip,.png,.jpg"
        hidden
        onChange={handleSelectDoc}
      />

      {/* ===== Left Desktop Rail ===== */}
      <nav className="rail glass" aria-label="Main Navigation">
        <div
          className="logo"
          title="ConnectSphere"
          onClick={() => {
            setActiveTab("chats");
            setMobileChatOpen(false);
          }}
        >
          <img src="/icon.svg" alt="ConnectSphere" />
        </div>

        <button
          className={`nav ${activeTab === "chats" ? "on" : ""}`}
          onClick={() => {
            setActiveTab("chats");
            setMobileChatOpen(false);
          }}
          aria-current={activeTab === "chats" ? "page" : undefined}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
          </svg>
          Chats
          {unreadChatsCount > 0 && <span className="badge">{unreadChatsCount}</span>}
        </button>

        <button
          className={`nav ${activeTab === "calls" ? "on" : ""}`}
          onClick={() => setActiveTab("calls")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />
          </svg>
          Calls
        </button>

        <button
          className={`nav ${activeTab === "people" || activeTab === "spaces" ? "on" : ""}`}
          onClick={() => setActiveTab("people")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="8" r="3.5" />
            <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6" />
          </svg>
          People
          {requests.length > 0 && <span className="badge">{requests.length}</span>}
        </button>

        <button
          className={`nav ${activeTab === "workspace" ? "on" : ""}`}
          onClick={() => setActiveTab("workspace")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="m15.5 8.5-2 5-5 2 2-5z" />
          </svg>
          Workspace
        </button>

        <button
          className={`nav ${activeTab === "games" ? "on" : ""}`}
          onClick={() => setActiveTab("games")}
          aria-current={activeTab === "games" ? "page" : undefined}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6.5 8h11a4.5 4.5 0 0 1 4.3 5.8l-1 3.2a2.7 2.7 0 0 1-4.5 1.1L14 16h-4l-2.3 2.1a2.7 2.7 0 0 1-4.5-1.1l-1-3.2A4.5 4.5 0 0 1 6.5 8Z" />
            <path d="M7 11v4M5 13h4M16.5 12.5h.01M19 14.5h.01" />
          </svg>
          Games
          {gameInvitations.length > 0 && <span className="badge">{gameInvitations.length}</span>}
        </button>

        <button
          className={`nav ${activeTab === "settings" ? "on" : ""}`}
          onClick={() => {
            setActiveTab("settings");
            setSettingsDetailOpen(false);
          }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
          </svg>
          Settings
        </button>

        <div className="sp" />

        <button
          className="nav"
          onClick={() => {
            if (!appPin) {
              showToast("Set an app PIN before locking the app.");
              setActiveTab("settings");
              setSettingsSection("sec");
              setSettingsDetailOpen(true);
              return;
            }
            setIsAppLocked(true);
            setPinEntry("");
          }}
          aria-label="Lock App"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <rect x="5" y="11" width="14" height="9" rx="2.5" />
            <path d="M8 11V8a4 4 0 0 1 8 0v3" />
          </svg>
          Lock
        </button>

        <button
          className="av"
          style={{
            background: userProfile.avatar ? "transparent" : `linear-gradient(135deg, ${AVATAR_GRADIENTS[userProfile.avatarIndex]})`,
            width: 42,
            height: 42,
            marginTop: 6,
          }}
          onClick={() => {
            setActiveTab("settings");
            setSettingsSection("profile");
            setSettingsDetailOpen(true);
          }}
          aria-label="Profile and settings"
        >
          {userProfile.avatar ? (
            <img className="nav-profile-photo" src={getSafeAvatar(userProfile.avatar, userProfile.name)} alt="" />
          ) : userProfile.name[0]}
          <span
            className="dot"
            style={{ background: STATUS_LIST[userProfile.statusIndex]?.[1] ?? "#34c98b" }}
          />
        </button>
      </nav>

      <div className="rail-list-gap" aria-hidden="true" />

      {/* ===== Conversations List View ===== */}
      <section className="list glass" aria-label="Conversations">
        <div className="lh">
          <div className="lh-brand-wrap" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <img src="/logo.svg" alt="ConnectSphere" className="lh-brand-logo" />
          </div>
          <div>
            <button
              className="ibtn"
              onClick={() => setCurrentTheme((prev) => (prev === "dark" ? "light" : "dark"))}
              aria-label="Toggle theme"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />
              </svg>
            </button>
            <button className="ibtn" onClick={() => setQrModalOpen(true)} aria-label="My QR code">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="7" height="7" rx="1.5" />
                <rect x="14" y="3" width="7" height="7" rx="1.5" />
                <rect x="3" y="14" width="7" height="7" rx="1.5" />
                <path d="M14 14h3v3M21 14v.01M14 21h3M21 17v4" />
              </svg>
            </button>
            <button
              className="ibtn pri"
              onClick={() => {
                setNewChatModalOpen(true);
                setNewChatSearchQuery("");
              }}
              aria-label="New chat"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          </div>
        </div>

        <label className="search">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-4-4" />
          </svg>
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search people, messages, files"
          />
        </label>

        {/* Stories Horizontal Strip */}
        <div className="nw">
          <div className="notes" aria-label="Stories and notes">
            {visibleStoryItems.map(({ story, index: idx }) => {
              const storyIdentities = new Set([
                normalizeStoryOwner(story.n),
                normalizeStoryOwner(story.username),
              ]);
              const storyOwner = platformUsers.find((user) =>
                [user.displayName, user.username, user.email]
                  .some((identity) => storyIdentities.has(normalizeStoryOwner(identity)))
              );
              const storyChat = chats.find((chat) =>
                (story.userId && chat.peerUserId === story.userId) ||
                [chat.n, chat.nick, chat.peerUsername]
                  .some((identity) => storyIdentities.has(normalizeStoryOwner(identity)))
              );
              const isOwnAccountStory = story.me || Boolean(
                (currentUserId && story.userId === currentUserId) ||
                [story.n, story.username].some((identity) => ownStoryNames.has(normalizeStoryOwner(identity)))
              );
              const storyAvatar = isOwnAccountStory
                ? userProfile.avatar || story.avatar || storyOwner?.avatar || ""
                : story.avatar || storyOwner?.avatar || storyChat?.avatar || "";
              const storyAvatarName = isOwnAccountStory
                ? userProfile.name
                : storyOwner?.displayName || story.n;

              return (
                <button
                  key={story.n}
                  className="nt1"
                  onPointerEnter={() => {
                    if (story.sl.length) prepareStoryAudio(story.sl[0]);
                  }}
                  onClick={() => {
                    if (story.sl.length) prepareStoryAudio(story.sl[0], true);
                    if (story.me) {
                      if (!story.sl.length) {
                        setNewStoryModalOpen(true);
                      } else {
                        openStoryViewer(0);
                      }
                    } else {
                      openStoryViewer(idx);
                    }
                  }}
                  aria-label={story.me ? "Your story" : `${story.n} story`}
                >
                  <span className={`rg ${story.me && !story.sl.length ? "none" : story.seen ? "seen" : ""}`}>
                    <span
                      className="av"
                      style={{ background: storyAvatar ? "transparent" : GRADIENTS[idx % 4] }}
                    >
                      {storyAvatar ? (
                        <img className="nav-profile-photo" src={getSafeAvatar(storyAvatar, storyAvatarName)} alt="" />
                      ) : story.n[0]}
                    </span>
                    {story.me && (
                      <i
                        className="plus"
                        onClick={(e) => {
                          e.stopPropagation();
                          setNewStoryModalOpen(true);
                        }}
                      >
                        ＋
                      </i>
                    )}
                  </span>
                  <span className="nn">{story.n}</span>
                </button>
              );
            })}
          </div>
          <button
            className="nchev"
            onClick={() => {
              const el = document.querySelector(".notes");
              if (el) el.scrollBy({ left: 180, behavior: reducedMotion ? "auto" : "smooth" });
            }}
            aria-label="Scroll notes"
          >
            ›
          </button>
        </div>

        {/* Filter Chips */}
        <div className="filters">
          {(["all", "unread", "groups", "locked"] as const).map((f) => (
            <button
              key={f}
              className={`chip ${chatFilter === f ? "on" : ""}`}
              onClick={() => setChatFilter(f)}
            >
              {f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>

        {/* Rows List */}
        <div className="rows">
          {isConversationListLoading ? (
            <div className="conversation-skeletons" role="status" aria-label="Loading conversations">
              {Array.from({ length: 6 }, (_, index) => (
                <div className="conversation-skeleton-row" key={index} aria-hidden="true">
                  <span className="conversation-skeleton-avatar shimmer" />
                  <span className="conversation-skeleton-copy">
                    <span className="conversation-skeleton-line conversation-skeleton-title shimmer" />
                    <span className="conversation-skeleton-line conversation-skeleton-preview shimmer" />
                  </span>
                  <span className="conversation-skeleton-time shimmer" />
                </div>
              ))}
            </div>
          ) : filteredChats.length > 0 ? (
            <Virtuoso
              style={{ height: "100%", minHeight: 0 }}
              data={filteredChats}
              computeItemKey={(_, chat) => chat.id}
              itemContent={(_, chat) => (
                <ConversationListRow
                  chat={chat}
                  selected={chat.id === currentChat.id}
                  online={
                    chat.type === "group"
                      ? getOnlineGroupMemberCount(chat.members, onlineUsersSet) > 0
                      : isContactOnline(chat.n)
                  }
                  typing={typingConversationIds.has(String(chat.conversationId || chat.id))}
                  onSelect={handleSelectChat}
                />
              )}
            />
          ) : (
            <div className="chat-list-empty" role="status">
              <p>{emptyChatsMessage}</p>
              {(searchQuery.trim() || chatFilter !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setChatFilter("all");
                  }}
                >
                  Show all chats
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      <div
        className="pane-resizer list-pane-resizer"
        role="separator"
        aria-label="Resize conversations panel"
        aria-orientation="vertical"
        aria-valuemin={260}
        aria-valuemax={520}
        aria-valuenow={chatListPaneWidth}
        tabIndex={0}
        onPointerDown={(event) => startPaneResize("list", event)}
        onPointerMove={movePaneResize}
        onPointerUp={stopPaneResize}
        onPointerCancel={stopPaneResize}
        onKeyDown={(event) => handlePaneResizeKeyDown("list", event)}
      />

      {/* ===== Active Chat Main Pane (Sliding Drawer on Mobile) ===== */}
      <main className={`chat glass ${mobileChatOpen ? "open" : ""}`} id="chat">
        {chats.length === 0 ? (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 32, textAlign: "center" }}>
            <div style={{ width: 76, height: 76, borderRadius: "50%", background: "color-mix(in srgb, var(--acc) 14%, transparent)", display: "grid", placeItems: "center", fontSize: 34, marginBottom: 16 }}>
              💬
            </div>
            <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>ConnectSphere Chat</h2>
            <p style={{ color: "var(--mut)", maxWidth: 360, marginBottom: 22, fontSize: 14, lineHeight: 1.5 }}>
              No conversations yet. Connect with friends in the People tab or start a new chat right away.
            </p>
            <button
              className="btn pri"
              style={{ padding: "12px 24px", fontSize: 14 }}
              onClick={() => {
                setNewChatModalOpen(true);
                setNewChatSearchQuery("");
              }}
            >
              + Start New Chat
            </button>
          </div>
        ) : isCurrentChatRestricted ? (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 32, textAlign: "center" }}>
            <div style={{ width: 64, height: 64, borderRadius: "50%", background: "color-mix(in srgb, var(--acc) 14%, transparent)", display: "grid", placeItems: "center", fontSize: 28, marginBottom: 16 }}>
              🔒
            </div>
            <h2 style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>Chat locked</h2>
            <p style={{ color: "var(--mut)", marginBottom: 18 }}>Enter your app PIN to view this conversation.</p>
            <button
              className="btn pri"
              onClick={() => {
                if (
                  currentUserId &&
                  verifiedAppPinUserIdRef.current === currentUserId &&
                  appPinVerifiedUntil > Date.now()
                ) {
                  setUnlockedChatId(currentChat.id);
                  showToast("Chat unlocked");
                  return;
                }
                setChatLockModal({ chatId: currentChat.id, chatName: currentChat.nick || currentChat.n });
                setChatLockPin("");
                setChatLockError(null);
                setChatLockVerifying(false);
              }}
            >
              Unlock chat
            </button>
            <button className="btn ghost" style={{ marginTop: 10 }} onClick={() => setMobileChatOpen(false)}>
              Back to chats
            </button>
          </div>
        ) : (
          <>
        <header className="ch">
          <button
            className="ibtn back"
            onClick={() => setMobileChatOpen(false)}
            aria-label="Back to conversations list"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 5-7 7 7 7" />
            </svg>
          </button>
          <div className="av" style={{ background: currentChat.avatar ? "transparent" : currentChat.c }}>
            {currentChat.avatar ? (
              <img className="nav-profile-photo" src={getSafeAvatar(currentChat.avatar, currentChat.n)} alt="" />
            ) : currentChat.i}
            {(currentChat.type === "group" ? currentGroupOnlineCount > 0 : isContactOnline(currentChat.n))
              ? <span className="dot" />
              : null}
          </div>
          <button
            className="who"
            onClick={() => setInfoOpen((prev) => !prev)}
            aria-label="Toggle chat details"
          >
            <b>{currentChat.nick || currentChat.n}</b>
            <small
              className={
                (currentChat.type === "group" ? currentGroupOnlineCount > 0 : isContactOnline(currentChat.n)) || isTyping
                  ? "live"
                  : ""
              }
              aria-live="polite"
            >
              {currentChat.blocked
                ? "Blocked"
                : isTyping
                ? "typing…"
                : currentChat.type === "dm" &&
                  currentChat.id !== 0 &&
                  connectionListStatus === "ready" &&
                  !isConnectedWithChat(currentChat)
                ? "🔒 Not connected"
                : currentChat.type === "group"
                ? formatGroupOnlineCount(currentGroupOnlineCount)
                : isContactOnline(currentChat.n)
                ? "Online"
                : "Offline"}
            </small>
          </button>
          <button
            className="ibtn"
            onClick={() => startCall(currentChat.nick || currentChat.n, "voice", currentChat)}
            aria-label="Voice call"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />
            </svg>
          </button>
          <button
            className="ibtn"
            onClick={() => startCall(currentChat.nick || currentChat.n, "video", currentChat)}
            aria-label="Video call"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="6" width="12" height="12" rx="3" />
              <path d="m15 11 6-3v8l-6-3" />
            </svg>
          </button>
          <button
            className="ibtn"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              setChatOptionMenu({
                visible: true,
                x: Math.max(8, rect.right - 260),
                y: rect.bottom + 8,
              });
            }}
            aria-label="Chat options"
            aria-haspopup="menu"
            aria-expanded={Boolean(chatOptionMenu?.visible)}
            aria-controls="chat-options-menu"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="5" r="1" />
              <circle cx="12" cy="12" r="1" />
              <circle cx="12" cy="19" r="1" />
            </svg>
          </button>
        </header>

        {/* Pinned Banner */}
        {currentChat.pin && (
          <div className="pin">
            <i />
            <div>
              <b>Pinned</b> <span>{currentChat.pin}</span>
            </div>
          </div>
        )}

        {/* Offline Banner */}
        {isOffline && (
          <div className="off" style={{ display: "block" }}>
            You’re offline. Messages wait here and send when you reconnect.
          </div>
        )}

        {/* Messages Feed */}
        <div
          className="msgs"
          ref={setMessagesScrollElement}
          aria-live="polite"
        >
          <div className="msgs-content" ref={messagesContentRef}>
            {isCurrentChatMessagesLoading ? (
              <div className="message-skeleton-list" role="status" aria-label="Loading messages">
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <div
                    className={`message-skeleton-row ${index % 2 === 0 ? "incoming" : "outgoing"}`}
                    key={index}
                    aria-hidden="true"
                  >
                    <span className="message-skeleton-bubble">
                      <span className="message-skeleton-line message-skeleton-line-primary shimmer" />
                      {index % 3 !== 0 && (
                        <span className="message-skeleton-line message-skeleton-line-secondary shimmer" />
                      )}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <>
                {showOlderMessagesSkeleton && (
                  <div className="message-skeleton-row incoming" role="status" aria-label="Loading earlier messages">
                    <span className="message-skeleton-bubble">
                      <span className="message-skeleton-line message-skeleton-line-primary shimmer" />
                    </span>
                  </div>
                )}
                <div ref={olderMessagesSentinelRef} aria-hidden="true" style={{ height: 1 }} />
                <Virtuoso<ChatMessage, ChatMessageListContext>
            key={currentChat.conversationId || currentChat.id}
            ref={messagesVirtuosoRef}
            customScrollParent={messagesScrollParent ?? undefined}
            data={currentChat.msgs}
            computeItemKey={(index, message) => message.id || index}
            firstItemIndex={firstMessageItemIndex}
            initialTopMostItemIndex={Math.max(0, currentChat.msgs.length - 1)}
            increaseViewportBy={{ top: 600, bottom: 400 }}
            followOutput="auto"
            context={{
              isTyping,
              typingLabel: `${currentChat.nick || currentChat.n} is typing`,
            }}
            components={CHAT_MESSAGE_LIST_COMPONENTS}
            itemContent={(idx, m) => {
            const messageIndex = idx - firstMessageItemIndex;
            const layout = messageLayouts[messageIndex];
            const isMe = layout?.isOutgoing ?? m.type === "me";
            const dateDivider = layout?.dateDivider ?? "";
            const isCallSummary = /^(?:voice|video) call ·/i.test(m.text.trim());
            const messagePreviews = m.linkPreviewDisabled ? [] : getLinkPreviews(m.text);
            const isLinkOnlyMessage =
              !m.linkPreviewDisabled &&
              /^https?:\/\/\S+$/i.test(m.text.trim()) &&
              messagePreviews.length > 0;
            const reactionsList = m.reactions ? Object.values(m.reactions) : [];
            const uniqueReactions = [...new Set(reactionsList)];
            const hasInlineMeta = Boolean(
              m.text.trim() &&
              !m.image &&
              !m.doc &&
              !m.audioUrl &&
              !m.contact &&
              !m.pollData &&
              m.type !== "poll" &&
              !isCallSummary &&
              !isLinkOnlyMessage &&
              messagePreviews.length === 0
            );
            const senderProfile = layout?.senderId
              ? resolveReactionProfile(layout.senderId)
              : { name: m.senderName || "Unknown user", avatar: getSafeAvatar(m.senderAvatar, m.senderName || "Unknown user") };
            const senderName = m.senderName || senderProfile.name;
            const senderAvatar = m.senderAvatar
              ? getSafeAvatar(m.senderAvatar, senderName)
              : senderProfile.avatar;
            const clusterPosition = layout?.clusterPosition ?? "single";
            const senderColorIndex = layout?.senderColorIndex ?? 0;

            return (
              <React.Fragment>
                {dateDivider && <div className="day">{dateDivider}</div>}
                <div className={`message-entry ${isMe ? "is-outgoing" : "is-incoming"} ${isCurrentChatGroup ? "is-group" : ""} cluster-${clusterPosition}`}>
                  {!isMe && isCurrentChatGroup && (
                    <span className="message-avatar-slot" aria-hidden="true">
                      {layout?.showSenderAvatar && (
                        <img src={senderAvatar} alt="" className="message-sender-avatar" />
                      )}
                    </span>
                  )}
                  <div className="message-bubble-column">
                  <div
                  className={`m ${isMe ? "me" : ""} ${m.status === "read" ? "read" : ""} ${isCallSummary ? "call-summary" : ""} ${hasInlineMeta ? "has-inline-meta" : ""} ${layout?.showSenderName ? `has-sender-name sender-color-${senderColorIndex}` : ""} cluster-${clusterPosition} ${activeMessageOptionsId === m.id ? "message-options-open" : ""}`}
                  tabIndex={0}
                  onClick={(e) => {
                    if (
                      !(e.target instanceof Element) ||
                      e.target.closest("button, a, .m-image-wrap, audio, video, input")
                    ) {
                      return;
                    }
                    setActiveMessageOptionsId((activeId) => activeId === m.id ? null : m.id);
                  }}
                  onDoubleClick={() => {
                    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
                      handleDoubleClickMessage(m);
                    }
                  }}
                  onTouchEnd={(e) => {
                    if (
                      e.target instanceof Element &&
                      e.target.closest("button, a, .m-image-wrap, audio, video, input")
                    ) {
                      return;
                    }
                    handleMessageTouch(m);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({
                      visible: true,
                      x: Math.max(8, Math.min(e.clientX, window.innerWidth - 268)),
                      y: Math.min(e.clientY, window.innerHeight - 320),
                      msgIndex: messageIndex,
                      extended: false,
                    });
                  }}
                >
                  {/* Instagram-style Big Center Heart / Emoji Pop */}
                  {bubbleReactionPop?.msgId === m.id && (
                    <div className="insta-bubble-heart" key={bubbleReactionPop.animationId}>
                      {bubbleReactionPop.emoji}
                    </div>
                  )}

                  <button
                    className="chev"
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      setContextMenu({
                        visible: true,
                        x: Math.max(8, Math.min(rect.left, window.innerWidth - 268)),
                        y: Math.min(rect.bottom + 4, window.innerHeight - 320),
                        msgIndex: messageIndex,
                        extended: false,
                      });
                    }}
                    aria-label="Message options"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <circle cx="12" cy="5" r="1.7" fill="currentColor" />
                      <circle cx="12" cy="12" r="1.7" fill="currentColor" />
                      <circle cx="12" cy="19" r="1.7" fill="currentColor" />
                    </svg>
                  </button>

                  {/* Reply Quote Banner */}
                  {layout?.showSenderName && (
                    <span className={`message-sender-name sender-color-${senderColorIndex}`}>
                      {senderName}
                    </span>
                  )}
                  {m.replyTo && <div className="reply">{m.replyTo}</div>}

                  {/* Image Attachment */}
                  {m.image && (
                    <div className="m-image-wrap">
                      <img
                        src={m.image}
                        alt={m.imageName || "Attachment"}
                        className="m-img"
                        onClick={() => setLightboxImg({ url: m.image!, name: m.imageName || "photo-attachment" })}
                      />
                      {(m.image.startsWith("data:image/") || m.image.startsWith("/api/conversations/")) && (
                        <a
                          className="m-media-download"
                          href={m.image}
                          download={m.imageName || `photo-${m.id}`}
                          aria-label="Download photo"
                          title="Download photo"
                        >
                          ↓
                        </a>
                      )}
                    </div>
                  )}

                  {/* Document Attachment */}
                  {m.doc && (
                    <DocumentAttachmentCard doc={m.doc} onPreviewPdf={openDocumentPreview} />
                  )}

                  {/* Contact Card */}
                  {m.contact && (
                    <div className="m-contact">
                      <div className="av" style={{ width: 36, height: 36, background: GRADIENTS[1] }}>
                        {m.contact.name[0]}
                      </div>
                      <div style={{ flex: 1 }}>
                        <b>{m.contact.name}</b>
                        <small style={{ display: "block", opacity: 0.75 }}>{m.contact.username}</small>
                      </div>
                      <button
                        className="btn"
                        style={{ padding: "4px 10px", fontSize: 12 }}
                        onClick={() => showToast(`Opening contact ${m.contact?.name}`)}
                      >
                        Chat
                      </button>
                    </div>
                  )}

                  {/* Body Types */}
                  {m.type === "poll" ? (
                    <div className="poll">
                      <b>📊 {m.pollData?.question || m.text || "Poll"}</b>
                      {(m.pollData?.options || []).map((opt) => {
                        const allOpts = m.pollData?.options || [];
                        const totalVotes = allOpts.reduce((acc, o) => acc + o.votes.length, 0);
                        const pct = totalVotes > 0 ? Math.round((opt.votes.length / totalVotes) * 100) : 0;
                        const voterId = currentUserId || userProfile.user.replace(/^@/, "").toLowerCase();
                        const hasVoted = opt.votes.includes(voterId);

                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={pendingPollVoteIds.has(m.id)}
                            className="opt"
                            style={{
                              borderColor: hasVoted ? "var(--acc)" : undefined,
                              cursor: "pointer",
                            }}
                            onClick={() => handleVotePoll(m.id, opt.id)}
                          >
                            <i style={{ width: `${pct}%`, background: hasVoted ? "color-mix(in srgb, var(--acc) 50%, transparent)" : undefined }} />
                            <span>
                              <span>
                                {hasVoted && <b style={{ color: "var(--acc)", marginRight: 5 }}>✓</b>}
                                {opt.text}
                              </span>
                              <b style={{ opacity: 0.85, fontSize: 11 }}>
                                {pct}% ({opt.votes.length})
                              </b>
                            </span>
                            {opt.votes.length > 0 && (
                              <small className="poll-voters">
                                Voted by {opt.votes.map((id) => resolveReactionProfile(id).name).join(", ")}
                              </small>
                            )}
                          </button>
                        );
                      })}
                      {m.expiresAt && (
                        <small className="disappearing-badge">
                          ⏳ expires in {Math.max(1, Math.round((m.expiresAt - Date.now()) / 1000))}s
                        </small>
                      )}
                    </div>
                  ) : m.text === "voice" || m.audioUrl ? (
                    <div className="voice">
                      <button
                        onClick={() => handlePlayVoice(m.id)}
                        aria-label="Play voice note"
                      >
                        {playingVoiceId === m.id ? "⏸" : "▶"}
                      </button>
                      <div className="wave">
                        {Array.from({ length: 22 }, (_, i) => (
                          <i
                            key={i}
                            style={{
                              height: `${6 + Math.abs(Math.sin(i * 1.7)) * 18}px`,
                              opacity: playingVoiceId === m.id ? (i % 2 === 0 ? 1 : 0.4) : 0.6,
                            }}
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        className="voice-speed"
                        onClick={(event) => {
                          event.stopPropagation();
                          cycleVoicePlaybackRate();
                        }}
                        aria-label={`Playback speed ${voicePlaybackRate}x; click to change`}
                        title="Change playback speed"
                      >
                        {voicePlaybackRate}x
                      </button>
                      {m.audioUrl && (
                        <a
                          className="voice-download"
                          href={m.audioUrl}
                          download={m.audioName || `voice-note-${m.id}`}
                          aria-label="Download voice note"
                          title="Download voice note"
                        >
                          ↓
                        </a>
                      )}
                      <small>{m.audioDuration || "0:14"}</small>
                    </div>
                  ) : (
                    isLinkOnlyMessage ? null : <span className="message-text">{renderMessageLinks(m.text)}</span>
                  )}

                  {messagePreviews.map((preview) => (
                    <LinkPreviewCard
                      key={preview.url}
                      preview={preview}
                      className="message-link-preview"
                      onSizeChange={followLatestMessageIfNearBottom}
                    />
                  ))}

                  {/* Metadata & Status */}
                  <div className={`meta ${hasInlineMeta ? "meta-inline" : ""}`}>
                    {m.starred && <span>⭐</span>}
                    {m.isEdited && <small style={{ opacity: 0.72 }}>edited</small>}
                    <span>{m.time}</span>
                    {isMe && (
                      <span title={m.status}>
                        {m.status === "queued" ? (
                          <svg className="ticks" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                            <circle cx="12" cy="12" r="8" />
                            <path d="M12 8v4l3 2" />
                          </svg>
                        ) : m.status === "sent" ? (
                          <svg className="ticks" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m5 12 4 4L19 6" />
                          </svg>
                        ) : (
                          <svg className="ticks" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m2 13 4 4L14 8M10 15l2 2 8-9" />
                          </svg>
                        )}
                      </span>
                    )}
                  </div>
                  </div>

                  {/* Keep a fixed reaction slot so toggling reactions cannot shift messages. */}
                  <div
                    className={`rxo ${isMe ? "me" : ""}${reactionsList.length > 0 ? " anim-pop" : " empty"}`}
                    aria-hidden={reactionsList.length === 0}
                  >
                    {reactionsList.length > 0 && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setMsgReactionsModal(m);
                          setMsgReactionsFilter("all");
                        }}
                        aria-label="View who reacted"
                      >
                        {uniqueReactions.slice(0, 3).map((em, i) => (
                          <span key={i} className="rx-em">
                            {em}
                          </span>
                        ))}
                        {reactionsList.length > 1 && <small>{reactionsList.length}</small>}
                      </button>
                    )}
                  </div>
                  </div>
                </div>
              </React.Fragment>
            );
            }}
                />
              </>
            )}

          </div>
        </div>

        {/* Replying Banner Bar */}
        {replyToText && (
          <div className="rbar glass">
            <i />
            <div>
              <b>Replying</b>
              <span>{replyToText}</span>
            </div>
            <button
              className="ibtn"
              onClick={() => setReplyToText(null)}
              aria-label="Cancel reply"
            >
              ✕
            </button>
          </div>
        )}

        {scheduledMessages
          .filter((scheduled) => scheduled.conversationId === currentChat.id)
          .map((scheduled) => (
            <div className="scheduled-banner" key={scheduled.id}>
              <span>
                🕒 <b>Scheduled:</b> “{scheduled.text}” · {new Date(scheduled.scheduledTime).toLocaleString()}
              </span>
              <button
                type="button"
                className="scheduled-banner-btn"
                onClick={() => void cancelScheduledMessage(scheduled)}
              >
                ✕ Cancel
              </button>
            </div>
          ))}

        {/* Message Composer */}
        {isLoggedIn &&
          currentChat.type === "dm" &&
          currentChat.id !== 0 &&
          connectionListStatus === "loading" ? (
          <div className="comp glass" role="status" aria-live="polite">
            <span style={{ padding: "12px 16px", color: "var(--mut)" }}>Checking connection…</span>
          </div>
        ) : isLoggedIn &&
          currentChat.type === "dm" &&
          currentChat.id !== 0 &&
          connectionListStatus === "error" ? (
          <div className="comp glass" role="alert">
            <span style={{ padding: "12px 16px", color: "var(--mut)" }}>
              Could not verify this connection. Refresh and try again.
            </span>
          </div>
        ) : isLoggedIn &&
          currentChat.type === "dm" &&
          currentChat.id !== 0 &&
          connectionListStatus === "ready" &&
          !isConnectedWithChat(currentChat) ? (
          <div
            className="comp glass"
            style={{
              padding: "16px 20px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 14,
              borderTop: "1px solid rgba(255,255,255,0.08)",
              background: "rgba(18, 24, 38, 0.75)",
              borderRadius: 16,
              margin: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: "50%",
                  background: "rgba(255,255,255,0.06)",
                  display: "grid",
                  placeItems: "center",
                  fontSize: 20,
                  flexShrink: 0,
                }}
              >
                🔒
              </div>
              <div>
                <b style={{ fontSize: 14, display: "block", color: "var(--txt)" }}>
                  Not connected with {currentChat.nick || currentChat.n}
                </b>
                <small style={{ color: "var(--mut)", fontSize: 12 }}>
                  In ConnectSphere, users must connect before chatting or calling.
                </small>
              </div>
            </div>
            {sentRequests.some((s) => s.toLowerCase() === currentChat.n.toLowerCase()) ? (
              <button
                className="btn btn-requested"
                style={{ fontSize: 13, padding: "8px 18px", whiteSpace: "nowrap", flexShrink: 0 }}
                onClick={() => { void handleCancelConnectionRequest(currentChat.n); }}
                title="Click to cancel request"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
                Requested
              </button>
            ) : (
              <button
                className="btn pri"
                style={{ fontSize: 13, padding: "8px 18px", whiteSpace: "nowrap", flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 6 }}
                onClick={() => { void handleSendConnectionRequest(currentChat.n); }}
              >
                <span>＋</span> Connect
              </button>
            )}
          </div>
        ) : (
        <div className="comp glass">
          {/* Attach Popup Grid */}
          <div ref={attachMenuRef} className={`pop glass ${attachMenuOpen ? "open" : ""}`}>
            <button
              disabled={!canSendGroupMessages || !canSendGroupMedia || !!currentChat.blocked}
              onClick={() => {
                setAttachMenuOpen(false);
                photoInputRef.current?.click();
              }}
            >
              <em style={{ background: "#5b6cf022" }}>🖼️</em>Photo
            </button>
            <button
              disabled={!canSendGroupMessages || !canSendGroupMedia || !!currentChat.blocked}
              onClick={() => {
                setAttachMenuOpen(false);
                docInputRef.current?.click();
              }}
            >
              <em style={{ background: "#e0a53a33" }}>📄</em>Document
            </button>
            <button
              disabled={!!currentChat.blocked}
              aria-disabled={!canCreateGroupPoll}
              title={!canCreateGroupPoll ? "Only group admins can create polls." : "Create a poll"}
              onClick={() => {
                setAttachMenuOpen(false);
                if (!canCreateGroupPoll) {
                  showToast("Only group admins can create polls.");
                  return;
                }
                setPollQuestion("");
                setPollOptions(["", ""]);
                setPollAllowMultiple(false);
                setCreatePollModalOpen(true);
              }}
            >
              <em style={{ background: "#12a67a33" }}>📊</em>
              <span>Poll</span>
              {!canCreateGroupPoll && <small className="attach-restriction">Admins only</small>}
            </button>
            <button
              disabled={!canSendGroupMessages || !!currentChat.blocked}
              onClick={() => {
                setAttachMenuOpen(false);
                setDialogState({
                  open: true,
                  title: "Share Contact",
                  description: "Pick a contact to share:",
                  options: visibleConnectionsList.map((p) => p[0]),
                  onOk: (name) => {
                    handleSendMessage({
                      text: `Shared contact: ${name}`,
                      contact: { name, username: `@${name.toLowerCase().replace(/\s+/g, "")}` },
                    });
                    showToast(`Contact ${name} shared`);
                  },
                });
              }}
            >
              <em style={{ background: "#ef5a5a22" }}>👤</em>Contact
            </button>
            <button
              disabled={!canSendGroupMessages || !!currentChat.blocked}
              onClick={() => {
                setAttachMenuOpen(false);
                setScheduleMessageText("");
                setScheduleTimeChoice("In 30 seconds");
                setScheduleMessageChatId(currentChat.id);
              }}
            >
              <em style={{ background: "#5b6cf022" }}>🕒</em>Schedule
            </button>
            <button
              onClick={() => {
                setAttachMenuOpen(false);
                openDisappearingTimerDialog();
              }}
            >
              <em style={{ background: "#e0a53a33" }}>⏳</em>Timer
            </button>
          </div>

          {composerLinkPreviews.map((preview) => (
            <LinkPreviewCard
              key={preview.url}
              preview={preview}
              className="composer-link-preview"
              onDismiss={() => setDismissedComposerLinkUrl(preview.url)}
            />
          ))}

          <button
            ref={attachToggleRef}
            className="ibtn"
            disabled={
              !!currentChat.blocked ||
              (!canSendGroupMessages && !canSendGroupMedia && !canCreateGroupPoll)
            }
            onClick={() => setAttachMenuOpen((prev) => !prev)}
            aria-label="Attach options"
            aria-expanded={attachMenuOpen}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>

          {isRecordingVoice ? (
            <div style={{ flex: 1, display: "flex", alignItems: "center", gap: 10, padding: "0 8px", color: "#ef5a5a" }}>
              <span className="dot" style={{ position: "static", background: "#ef5a5a", animation: "b 1s infinite" }} />
              <b>Recording: 0:{String(recordingSeconds).padStart(2, "0")}</b>
            </div>
          ) : (
            <input
              id="in"
              value={inputText}
              onChange={(e) => {
                const nextText = e.target.value;
                setInputText(nextText);
                if (
                  dismissedComposerLinkUrl &&
                  !getLinkPreviews(nextText).some((link) => link.url === dismissedComposerLinkUrl)
                ) {
                  setDismissedComposerLinkUrl(null);
                }
                realtime.sendTyping(currentChat.conversationId || String(currentChat.id), true);
                if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
                typingTimeoutRef.current = setTimeout(() => {
                  realtime.sendTyping(currentChat.conversationId || String(currentChat.id), false);
                }, 1800);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSendMessage();
              }}
              disabled={!!currentChat.blocked || !canSendGroupMessages}
              placeholder={
                currentChat.blocked
                  ? "You blocked this contact"
                  : currentChat.type === "group" && !canSendGroupMessages
                  ? "Only admins can send messages"
                  : "Message"
              }
              autoComplete="off"
              aria-label="Message text"
            />
          )}

          <button
            type="button"
            className="timer"
            title={`Disappearing messages: ${formatDisappearingTimerBadge(currentChat.disappearingTimerHours)}`}
            aria-label={`Disappearing messages: ${formatDisappearingTimerBadge(currentChat.disappearingTimerHours)}`}
            disabled={isUpdatingDisappearingTimer}
            onClick={openDisappearingTimerDialog}
          >
            ⏳ {formatDisappearingTimerBadge(currentChat.disappearingTimerHours)}
          </button>

          <button
            type="button"
            className="ibtn composer-camera"
            disabled={!canSendGroupMessages || !canSendGroupMedia || !!currentChat.blocked}
            onClick={() => photoInputRef.current?.click()}
            aria-label="Choose photo"
            title="Choose photo"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
          </button>

          <button
            className={`ibtn ${isRecordingVoice ? "pri" : ""}`}
            disabled={!canSendGroupMessages || !canSendGroupMedia || !!currentChat.blocked}
            onClick={isRecordingVoice ? stopRecordingVoice : startRecordingVoice}
            aria-label="Voice note"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <rect x="9" y="3" width="6" height="12" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </button>

          {(inputText.trim() || isRecordingVoice) && (
            <button
              className="ibtn pri"
              id="send"
              onClick={isRecordingVoice ? stopRecordingVoice : () => handleSendMessage()}
              disabled={
                !!currentChat.blocked ||
                !canSendGroupMessages ||
                (isRecordingVoice && !canSendGroupMedia)
              }
              aria-label={isRecordingVoice ? "Finish voice note" : "Send message"}
              style={{ borderRadius: "50%" }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </button>
          )}
        </div>
        )}
          </>
        )}
      </main>

      {infoOpen && !isCurrentChatRestricted && (
        <div
          className="pane-resizer info-pane-resizer"
          role="separator"
          aria-label="Resize chat details panel"
          aria-orientation="vertical"
          aria-valuemin={240}
          aria-valuemax={460}
          aria-valuenow={chatInfoPaneWidth}
          tabIndex={0}
          onPointerDown={(event) => startPaneResize("info", event)}
          onPointerMove={movePaneResize}
          onPointerUp={stopPaneResize}
          onPointerCancel={stopPaneResize}
          onKeyDown={(event) => handlePaneResizeKeyDown("info", event)}
        />
      )}

      {/* ===== Right Details / Info Panel ===== */}
      <aside className="info glass" aria-label="Chat details" hidden={isCurrentChatRestricted}>
        {/* Top Navigation Bar with Back & Close Button */}
        <div
          className="info-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 16,
            paddingBottom: 10,
            borderBottom: "1px solid var(--bdr)",
          }}
        >
          <button
            className="ibtn"
            onClick={() => setInfoOpen(false)}
            aria-label="Back to chat"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              width: "auto",
              flex: "0 0 auto",
              padding: "6px 12px",
              borderRadius: 99,
              background: "var(--glass2)",
              color: "var(--tx)",
              fontWeight: 600,
              fontSize: 14,
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
              <path d="m15 18-6-6 6-6" />
            </svg>
            <span>Back</span>
          </button>
          <span style={{ fontSize: 16, fontWeight: 700 }}>Contact info</span>
          <button
            className="ibtn"
            onClick={() => setInfoOpen(false)}
            aria-label="Close details"
            style={{ borderRadius: "50%", background: "var(--glass2)" }}
          >
            ✕
          </button>
        </div>

        <div className="big">
          <div className="av info-avatar" style={{ background: currentChat.avatar ? "transparent" : currentChat.c }}>
            {currentChat.avatar ? (
              <img className="nav-profile-photo" src={getSafeAvatar(currentChat.avatar, currentChat.n)} alt="" />
            ) : currentChat.i}
            {currentChat.type === "group" && (
              <>
                <input
                  ref={groupAvatarInputRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(event) => void handleGroupAvatarUpload(event)}
                />
                {canEditGroupInfo && (
                  <button
                    type="button"
                    className="inline-group-avatar-edit"
                    title="Change group photo"
                    aria-label="Change group photo"
                    disabled={groupAvatarSaving}
                    onClick={() => groupAvatarInputRef.current?.click()}
                  >
                    {groupAvatarSaving ? "…" : (
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M4 7h3l1.5-2h7L17 7h3v12H4z" />
                        <circle cx="12" cy="13" r="3.5" />
                      </svg>
                    )}
                  </button>
                )}
              </>
            )}
            {!currentChat.blocked && (currentChat.type === "group"
              ? currentGroupOnlineCount > 0
              : /online/i.test(currentChat.stat)) && (
              <span className="info-online-indicator" />
            )}
          </div>
          <b className="info-name" style={{ fontSize: 18 }}>{currentChat.nick || currentChat.n}</b>
          <div className="sub info-profile-status" style={{ justifyContent: "center" }}>
            <strong>
              {currentChat.blocked
                ? "Blocked"
                : currentChat.type === "group"
                ? formatGroupOnlineCount(currentGroupOnlineCount)
                : currentChat.on === 1 || /online/i.test(currentChat.stat)
                  ? "Online"
                  : formatLastSeen(currentChat.lastSeen, new Date(lastSeenClock))}
            </strong>
          </div>
          {currentChat.type === "group" && groupAvatarError && (
            <p className="inline-group-error" role="alert">{groupAvatarError}</p>
          )}
        </div>

        {currentChat.type === "group" && (
          <div className="sec inline-group-members">
            <div className="inline-group-heading">
              <div>
                <h3>Members</h3>
                <small>
                  {currentChat.members?.length ?? 0} participant{currentChat.members?.length === 1 ? "" : "s"}
                </small>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 6 }}>
                {currentUserIsGroupAdmin && (
                  <button
                    type="button"
                    className="inline-group-add-button"
                    onClick={() => void createGroupInviteLink()}
                  >
                    Invite link
                  </button>
                )}
                {canAddGroupMembers && (
                  <button
                    type="button"
                    className="inline-group-add-button"
                    onClick={() => {
                      setGroupMemberError("");
                      setSelectedGroupMemberIds([]);
                      setGroupMemberPickerOpen((open) => !open);
                    }}
                    aria-expanded={groupMemberPickerOpen}
                  >
                    {groupMemberPickerOpen ? "Close" : "+ Add"}
                  </button>
                )}
              </div>
            </div>

            {groupMemberPickerOpen && (
              <div className="inline-group-picker">
                <input
                  type="search"
                  value={groupMemberSearchQuery}
                  onChange={(event) => setGroupMemberSearchQuery(event.target.value)}
                  placeholder="Search registered members"
                  aria-label="Search members to add"
                />
                <div className="inline-group-picker-list">
                  {platformUsers
                    .filter((user): user is PlatformUser & { id: string } =>
                      Boolean(user.id) &&
                      !isCurrentPlatformUser(user) &&
                      !isPlatformUserBlocked(user) &&
                      !(currentChat.members ?? []).some((member) => member.id === user.id) &&
                      [user.displayName, user.username, user.email]
                        .some((value) => value?.toLowerCase().includes(groupMemberSearchQuery.trim().toLowerCase()))
                    )
                    .map((user) => (
                      <label key={user.id} className="inline-group-member-choice">
                        <input
                          type="checkbox"
                          checked={selectedGroupMemberIds.includes(user.id)}
                          onChange={(event) => setSelectedGroupMemberIds((previous) =>
                            event.target.checked
                              ? [...previous, user.id]
                              : previous.filter((id) => id !== user.id)
                          )}
                        />
                        <img src={getSafeAvatar(user.avatar, user.displayName)} alt="" />
                        <span>{user.displayName}</span>
                      </label>
                    ))}
                  {platformUsers.filter((user) =>
                    user.id &&
                    !isCurrentPlatformUser(user) &&
                    !isPlatformUserBlocked(user) &&
                    !(currentChat.members ?? []).some((member) => member.id === user.id) &&
                    [user.displayName, user.username, user.email]
                      .some((value) => value?.toLowerCase().includes(groupMemberSearchQuery.trim().toLowerCase()))
                  ).length === 0 && (
                    <p className="inline-group-empty">
                      {groupMemberSearchQuery.trim()
                        ? "No members match this search."
                        : "No other registered members are available to add."}
                    </p>
                  )}
                </div>
                {groupMemberError && <p className="inline-group-error" role="alert">{groupMemberError}</p>}
                <button
                  type="button"
                  className="inline-group-submit"
                  disabled={groupMemberPending || selectedGroupMemberIds.length === 0}
                  onClick={() => void addGroupMembers()}
                >
                  {groupMemberPending ? "Adding…" : `Add selected (${selectedGroupMemberIds.length})`}
                </button>
              </div>
            )}

            <div className="inline-group-list">
              {(currentChat.members ?? []).map((member) => {
                const canChangeRole = currentUserIsGroupAdmin &&
                  member.role !== "owner" &&
                  (currentChat.currentUserRole === "owner" || member.role !== "admin");
                const canRemove =
                  member.id !== currentUserId &&
                  (currentChat.currentUserRole === "owner" ||
                    ((currentChat.currentUserRole === "admin" || currentChat.currentUserRole === "moderator") &&
                      member.role === "member"));
                const availableRoles: Array<"member" | "moderator" | "admin"> =
                  currentChat.currentUserRole === "owner"
                    ? ["member", "moderator", "admin"]
                    : ["member", "moderator"];
                return (
                  <div className="inline-group-member" key={member.id}>
                    <img src={getSafeAvatar(member.avatar, member.name)} alt="" />
                    <span>{member.name}{member.id === currentUserId ? " (You)" : ""}</span>
                    <div className="inline-group-member-actions">
                      {canChangeRole ? (
                        <details className="inline-group-role-menu">
                          <summary aria-label={`Change role for ${member.name}`}>
                            <span>{member.role}</span>
                            <ChevronDown size={14} aria-hidden="true" />
                          </summary>
                          <div className="inline-group-role-options" role="group" aria-label={`Role for ${member.name}`}>
                            {availableRoles.map((role) => (
                              <button
                                key={role}
                                type="button"
                                aria-pressed={member.role === role}
                                disabled={groupAdminActionPending}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void updateGroupMemberRole(member.id, role);
                                  event.currentTarget.closest("details")?.removeAttribute("open");
                                }}
                              >
                                {role}
                              </button>
                            ))}
                          </div>
                        </details>
                      ) : (
                        <small>{member.role}</small>
                      )}
                      {canRemove && (
                        <button
                          type="button"
                          className="inline-group-remove"
                          aria-label={`Remove ${member.name}`}
                          title={`Remove ${member.name}`}
                          disabled={groupAdminActionPending}
                          onClick={() => void removeGroupMember(member)}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="inline-group-permissions">
              <h4>Group permissions</h4>
              {GROUP_PERMISSION_SETTINGS.map(({ key, label }) => (
                <div key={key} className="inline-group-permission">
                  <span>{label}</span>
                  <div className="inline-group-permission-options" role="group" aria-label={`${label} access`}>
                    <button
                      type="button"
                      aria-pressed={currentGroupPermissions[key] === "everyone"}
                      disabled={!currentUserIsGroupAdmin || groupAdminActionPending}
                      onClick={() => void updateGroupPermission(key, "everyone")}
                    >
                      Everyone
                    </button>
                    <button
                      type="button"
                      aria-pressed={currentGroupPermissions[key] === "admins"}
                      disabled={!currentUserIsGroupAdmin || groupAdminActionPending}
                      onClick={() => void updateGroupPermission(key, "admins")}
                    >
                      Admins only
                    </button>
                  </div>
                </div>
              ))}
            </div>
            {groupAdminActionError && <p className="inline-group-error" role="alert">{groupAdminActionError}</p>}
          </div>
        )}

        <div className="sec shared-section">
          <h3 className="info-section-heading">
            <span>Shared</span>
            <button type="button" onClick={() => setShowAllSharedItems((showAll) => !showAll)}>
              {showAllSharedItems ? "Show less" : "See all"}
            </button>
          </h3>
          <div className={`shared-grid ${showAllSharedItems ? "expanded" : ""}`}>
            {visibleSharedItems.map((message) => {
              const label = message.imageName || message.doc?.name || "Voice note";
              if (message.image) {
                return (
                  <button
                    type="button"
                    className="shared-preview"
                    key={message.id}
                    onClick={() => setLightboxImg({ url: message.image!, name: message.imageName || "shared-photo" })}
                    aria-label={`View ${label}`}
                  >
                    <img src={message.image} alt={label} />
                  </button>
                );
              }
              if (message.audioUrl) {
                return (
                  <a
                    className="shared-preview shared-preview-icon"
                    key={message.id}
                    href={message.audioUrl}
                    download={message.audioName || `voice-note-${message.id}`}
                    aria-label="Download shared voice note"
                  >
                    🎤
                  </a>
                );
              }
              return (
                <div className="shared-preview shared-preview-icon" key={message.id} aria-label={label}>
                  📄
                </div>
              );
            })}
            {!showAllSharedItems && sharedMediaMessages.length > visibleSharedItems.length && (
              <button
                type="button"
                className="shared-preview shared-more"
                onClick={() => setShowAllSharedItems(true)}
                aria-label={`Show ${sharedMediaMessages.length - visibleSharedItems.length} more shared items`}
              >
                +{sharedMediaMessages.length - visibleSharedItems.length}
              </button>
            )}
            {sharedMediaMessages.length === 0 && (
              <div className="shared-empty">No shared media yet</div>
            )}
          </div>
        </div>

        <div className="sec chat-controls-section">
          <h3>Chat controls</h3>
          <div className="tg">
            <span className="info-control-label">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="13" r="8" />
                <path d="M12 9v4l2.5 1.5M9 2h6M12 2v3" />
              </svg>
              <span>
                Disappearing messages
                <small className="info-control-detail">
                  ({formatDisappearingTimerBadge(currentChat.disappearingTimerHours)})
                </small>
              </span>
            </span>
            <button
              className={`sw2 ${(currentChat.disappearingTimerHours ?? 0) > 0 ? "on" : ""}`}
              disabled={isUpdatingDisappearingTimer}
              onClick={() => (currentChat.disappearingTimerHours ?? 0) > 0
                ? void updateDisappearingTimer(0)
                : openDisappearingTimerDialog()
              }
              aria-label="Disappearing messages"
              aria-pressed={(currentChat.disappearingTimerHours ?? 0) > 0}
            />
          </div>
          <div className="tg">
            <span className="info-control-label">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="4" y="10" width="16" height="11" rx="2" />
                <path d="M8 10V7a4 4 0 0 1 8 0v3" />
              </svg>
              <span>Lock this chat</span>
            </span>
            <button
              className={`sw2 ${currentChat.type === "locked" ? "on" : ""}`}
              onClick={toggleCurrentChatLock}
              aria-label="Lock this chat"
              aria-pressed={currentChat.type === "locked"}
            />
          </div>
          <div className="tg">
            <span className="info-control-label">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0" />
              </svg>
              <span>Mute messages</span>
            </span>
            <button
              className={`sw2 ${currentChat.mute ? "on" : ""}`}
              onClick={() => void updateConversationMute(currentChat, !currentChat.mute)}
              aria-label="Mute messages"
              aria-pressed={Boolean(currentChat.mute)}
            />
          </div>
        </div>

        <div className="sec">
          <h3>Accent color</h3>
          <div className="sw">
            {ACCENTS.map((color) => (
              <button
                key={color}
                style={{ background: color }}
                className={(getAccentColor(currentChat.accentColorId) ?? accentColor) === color ? "on" : ""}
                onClick={() => void updateConversationAccent(currentChat, color)}
                aria-label={`Accent ${color}`}
              />
            ))}
          </div>
        </div>

        <div className="sec cmx">
          <button
            className="li"
            hidden={currentChat.type === "group"}
            onClick={() => {
              setDialogState({
                open: true,
                title: "Nickname",
                description: "Only you can see this nickname.",
                inputVal: currentChat.nick || "",
                inputPlaceholder: currentChat.n,
                okLabel: "Save",
                onOk: (v) => {
                  void updateConversationNickname(currentChat, v.trim());
                },
              });
            }}
          >
            <svg className="info-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 5 4 4M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20z" />
            </svg>
            <b>Nicknames</b>
            <svg className="info-action-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
          <button
            className="li"
            hidden={currentChat.type === "group"}
            onClick={() => {
              if (currentChat.blocked) {
                void updateChatBlock(currentChat, false);
              } else {
                setDialogState({
                  open: true,
                  title: `Block ${currentChat.nick || currentChat.n}?`,
                  description: "They can’t message or call you. They aren’t told you blocked them.",
                  okLabel: "Block",
                  isDanger: true,
                  onOk: () => {
                    void updateChatBlock(currentChat, true);
                  },
                });
              }
            }}
          >
            <svg className="info-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="m5.6 5.6 12.8 12.8" />
            </svg>
            <b>{currentChat.blocked ? "Unblock" : "Block"}</b>
            <svg className="info-action-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
          <button
            className="li dng"
            hidden={currentChat.type === "group"}
            onClick={() => {
              setDialogState({
                open: true,
                title: "Report",
                description: "Why are you reporting this chat?",
                options: ["Spam", "Harassment or bullying", "Fake account", "Something else"],
                onOk: () => showToast("Report sent. Thanks for telling us"),
              });
            }}
          >
            <svg className="info-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 21V4m0 1h13l-2.5 4L18 13H5" />
            </svg>
            <b>Report</b>
          </button>
          <button
            className="li dng"
            onClick={confirmDeleteCurrentChat}
          >
            <svg className="info-action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 7h16M10 11v6M14 11v6M5 7l1 14h12l1-14M9 7V4h6v3" />
            </svg>
            <b>{currentChat.type === "group" ? "Leave group" : "Delete chat"}</b>
          </button>
        </div>


      </aside>

      {/* ===== Other Primary Pages (Calls, People, Workspace, Settings) ===== */}
      <section
        className={`page glass ${activeTab === "people" || activeTab === "spaces" ? "people-page" : ""}`}
        id="page"
        hidden={activeTab === "chats"}
      >
        {/* --- Calls Page --- */}
        {activeTab === "calls" && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <h1 className="pgt">Calls</h1>
                <p className="pgs">Search connections to call & recent logs</p>
              </div>
              {callsList.length > 0 && (
                <button
                  className="btn ghost"
                  style={{ fontSize: 13 }}
                  onClick={() => void clearCallsHistory()}
                >
                  Clear history
                </button>
              )}
            </div>

            {/* Connection Search Bar */}
            <label className="search" style={{ margin: "14px 0" }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.35-4.35" />
              </svg>
              <input
                value={callSearchQuery}
                onChange={(e) => setCallSearchQuery(e.target.value)}
                placeholder="Search connections to call…"
                aria-label="Search connections to call"
              />
              {callSearchQuery && (
                <button
                  type="button"
                  className="ibtn"
                  onClick={() => setCallSearchQuery("")}
                  style={{ fontSize: 13 }}
                  aria-label="Clear search"
                >
                  ✕
                </button>
              )}
            </label>

            {/* Search / Connections List */}
            <div style={{ marginBottom: 22 }}>
              <h3 className="h3" style={{ marginBottom: 8 }}>
                {callSearchQuery ? "Matching Connections" : "Connections"}
              </h3>
              <div className="cardx">
                {visibleConnectionsList
                  .filter(([name]) =>
                    name.toLowerCase().includes(callSearchQuery.toLowerCase().trim())
                  )
                  .map(([name, online, statusText], idx) => {
                    const avatar = getCallAvatar(name);
                    return (
                      <div className="pr" key={idx}>
                        <div
                          className="av"
                          style={{
                            background: GRADIENTS[idx % 4],
                            position: "relative",
                          }}
                        >
                          <img className="call-avatar-image" src={avatar} alt="" />
                          {isContactOnline(name) && (
                            <span
                              style={{
                                position: "absolute",
                                bottom: 0,
                                right: 0,
                                width: 10,
                                height: 10,
                                background: "#10b981",
                                borderRadius: "50%",
                                border: "2px solid var(--card)",
                              }}
                            />
                          )}
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b style={{ display: "block" }}>{name}</b>
                          <small>{statusText}</small>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            className="ibtn"
                            onClick={() => startCall(name, "voice")}
                            aria-label={`Voice call ${name}`}
                            title={`Voice call ${name}`}
                            style={{
                              background: "rgba(18, 166, 122, 0.15)",
                              color: "var(--acc)",
                            }}
                          >
                            <Phone size={18} aria-hidden="true" />
                          </button>
                          <button
                            className="ibtn"
                            onClick={() => startCall(name, "video")}
                            aria-label={`Video call ${name}`}
                            title={`Video call ${name}`}
                            style={{
                              background: "rgba(91, 108, 240, 0.15)",
                              color: "#5b6cf0",
                            }}
                          >
                            <Video size={18} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                {visibleConnectionsList.filter(([name]) =>
                  name.toLowerCase().includes(callSearchQuery.toLowerCase().trim())
                ).length === 0 && (
                  <p className="pgs" style={{ textAlign: "center", padding: "16px 0" }}>
                    No connections found for "{callSearchQuery}"
                  </p>
                )}
              </div>
            </div>

            {/* Recent Calls History */}
            <div>
              <h3 className="h3" style={{ marginBottom: 8 }}>Recent Calls</h3>
              <div className="cardx">
                {callsList.map((call, idx) => {
                  const isGroupCall = call.name.toLowerCase().includes("(group call)");
                  const avatar = isGroupCall ? null : getCallAvatar(call.name, call.peerUserId);
                  return (
                    <div className="pr" key={call.id || call.callId || idx}>
                      <div className="av" style={{ background: GRADIENTS[idx % 4] }}>
                        {avatar
                          ? <img className="call-avatar-image" src={avatar} alt="" />
                          : call.name[0]}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <b
                          style={{
                            display: "block",
                            color: call.status === "missed" || call.status === "declined" ? "#ef5a5a" : "inherit",
                          }}
                        >
                          {call.name}
                        </b>
                        <small>
                          {call.dir === "in" && "↙ Incoming"}
                          {call.dir === "out" && "↗ Outgoing"}
                          {call.status === "missed" && " · Missed"}
                          {call.status === "declined" && " · Declined"}{" "}
                          {call.type}
                          {call.duration && ` · ${call.duration}`}
                        </small>
                      </div>
                      <small>{call.time}</small>
                      <button
                        className="ibtn"
                        onClick={() => startCall(call.name, call.type)}
                        aria-label={`Call ${call.name}`}
                        title={`Call ${call.name}`}
                      >
                        {call.type === "video"
                          ? <Video size={18} aria-hidden="true" />
                          : <Phone size={18} aria-hidden="true" />}
                      </button>
                    </div>
                  );
                })}
                {callsList.length === 0 && (
                  <p className="pgs" style={{ textAlign: "center", padding: "16px 0" }}>
                    No recent calls
                  </p>
                )}
              </div>
            </div>
          </>
        )}

        {/* --- People & Spaces Page --- */}
        {(activeTab === "people" || activeTab === "spaces") && (
          <>
            <div className="seg">
              <button
                className={peopleSubTab === "connections" ? "on" : ""}
                onClick={() => setPeopleSubTab("connections")}
              >
                Connections
              </button>
              <button
                className={peopleSubTab === "blocked" ? "on" : ""}
                onClick={() => setPeopleSubTab("blocked")}
              >
                Blocked{blockedUsers.length > 0 ? ` · ${blockedUsers.length}` : ""}
              </button>
              <button
                className={peopleSubTab === "spaces" ? "on" : ""}
                onClick={() => setPeopleSubTab("spaces")}
              >
                Spaces
              </button>
            </div>

            {peopleSubTab === "connections" ? (
              <>
                <h1 className="pgt">People</h1>
                <p className="pgs">Connections, requests and your invite link</p>
                <div className="cols solo">
                  <div>
                    <label className="search" style={{ margin: "0 0 10px" }}>
                      <input
                        value={peopleSearch}
                        onChange={(e) => setPeopleSearch(e.target.value)}
                        placeholder="Search by name, username or email"
                        aria-label="Search people"
                      />
                      {peopleSearch && (
                        <button
                          type="button"
                          className="ibtn"
                          onClick={() => setPeopleSearch("")}
                          style={{ fontSize: 13 }}
                          aria-label="Clear search"
                        >
                          ✕
                        </button>
                      )}
                    </label>

                    {/* Dedicated User Discovery / Connect Cards for Real Registered Members when searching */}
                    {peopleSearch.trim() && (() => {
                      const q = peopleSearch.trim().toLowerCase().replace(/^@/, "");
                      const availableMembers = platformUsers.filter((u) => !isCurrentPlatformUser(u));

                      const matchedMembers = availableMembers.filter(
                        (u) => !isPlatformUserBlocked(u) && (
                          u.displayName.toLowerCase().includes(q) ||
                          u.username.toLowerCase().includes(q) ||
                          Boolean(u.email?.toLowerCase().includes(q))
                        )
                      );
                      const blockedMatch = blockedUsers.some((user) =>
                        [user.displayName, user.username, user.email]
                          .some((alias) => alias?.toLowerCase().replace(/^@/, "").includes(q))
                      );

                      if (matchedMembers.length === 0) {
                        return (
                          <div
                            style={{
                              margin: "0 0 14px",
                              padding: "20px 16px",
                              borderRadius: 16,
                              background: "rgba(255, 255, 255, 0.03)",
                              border: "1px dashed var(--line)",
                              textAlign: "center",
                            }}
                          >
                            <div style={{ fontSize: 26, marginBottom: 6 }}>🔍</div>
                            <b style={{ display: "block", fontSize: 14, color: "var(--tx)", marginBottom: 4 }}>
                              {blockedMatch
                                ? `"${peopleSearch.trim()}" is blocked`
                                : `No registered member found for "${peopleSearch.trim()}"`}
                            </b>
                            <small style={{ color: "var(--mut)", fontSize: 12 }}>
                              {blockedMatch
                                ? "Unblock them from the Blocked tab before sending a new connection request."
                                : 'Requests can only be sent to existing ConnectSphere members. Try searching "alex", "aman", "riya", "vikas", "sneha", or "kunal".'}
                            </small>
                          </div>
                        );
                      }

                      return (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--acc)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                            Matching Members ({matchedMembers.length})
                          </div>
                          {matchedMembers.map((user, idx) => {
                            const isConn = isConnectedWith(user.displayName) || isConnectedWith(user.username);
                            const isReqSent = isUserRequested(user);
                            const incomingIdx = requests.findIndex(
                              ([rName]) => rName.toLowerCase() === user.displayName.toLowerCase() || rName.toLowerCase() === user.username.toLowerCase()
                            );
                            const isOnline = isContactOnline(user.username) || isContactOnline(user.displayName);

                            return (
                              <div
                                key={user.id || user.username || idx}
                                style={{
                                  padding: "12px 14px",
                                  borderRadius: 16,
                                  background: isConn
                                    ? "color-mix(in srgb, var(--acc) 12%, transparent)"
                                    : isReqSent
                                    ? "color-mix(in srgb, var(--gold, #f59e0b) 12%, transparent)"
                                    : "rgba(255, 255, 255, 0.05)",
                                  border: `1px solid ${
                                    isConn
                                      ? "color-mix(in srgb, var(--acc) 35%, transparent)"
                                      : isReqSent
                                      ? "color-mix(in srgb, var(--gold, #f59e0b) 35%, transparent)"
                                      : "rgba(255, 255, 255, 0.1)"
                                  }`,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 12,
                                }}
                              >
                                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                                  <div
                                    className="av"
                                    style={{
                                      background: user.avatar ? "transparent" : GRADIENTS[idx % 4],
                                      fontSize: 15,
                                      fontWeight: 700,
                                      display: "grid",
                                      placeItems: "center",
                                      color: "#fff",
                                      position: "relative",
                                      flexShrink: 0,
                                    }}
                                  >
                                    {user.avatar ? (
                                      <img className="nav-profile-photo" src={getSafeAvatar(user.avatar, user.displayName)} alt="" />
                                    ) : user.displayName[0]?.toUpperCase()}
                                    {isOnline && <span className="dot" />}
                                  </div>
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                      <b style={{ fontSize: 14 }}>{user.displayName}</b>
                                      <span style={{ fontSize: 11, color: "var(--mut)" }}>@{user.username}</span>
                                      {isConn ? (
                                        <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 8, background: "var(--acc)", color: "#fff", fontWeight: 700 }}>
                                          CONNECTED
                                        </span>
                                      ) : isReqSent ? (
                                        <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 8, background: "rgba(18, 166, 122, 0.15)", border: "1px solid rgba(18, 166, 122, 0.4)", color: "var(--acc)", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 4 }}>
                                          ✓ REQUESTED
                                        </span>
                                      ) : incomingIdx !== -1 ? (
                                        <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 8, background: "#5b6cf0", color: "#fff", fontWeight: 700 }}>
                                          WANTS TO CONNECT
                                        </span>
                                      ) : (
                                        <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 8, background: "rgba(255,255,255,0.08)", color: "var(--mut)", fontWeight: 600 }}>
                                          NOT CONNECTED
                                        </span>
                                      )}
                                    </div>
                                    <small style={{ color: isConn ? (isOnline ? "var(--acc)" : "var(--mut)") : isReqSent ? "var(--acc)" : "var(--mut)", fontSize: 12, display: "block", textOverflow: "ellipsis", overflow: "hidden", whiteSpace: "nowrap" }}>
                                      {isConn
                                        ? isOnline ? "🟢 Online now" : "Connected contact"
                                        : isReqSent
                                        ? "✓ Request sent · Waiting for approval"
                                        : incomingIdx !== -1
                                        ? "Sent you a connection request"
                                        : user.bio || "🔒 Send request to connect, chat & call"}
                                    </small>
                                  </div>
                                </div>

                                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                                  {isConn ? (
                                    <>
                                      <button
                                        className="btn pri"
                                        style={{ fontSize: 12, padding: "6px 14px" }}
                                        onClick={() => {
                                          const matched = chats.find(
                                            (c) => c.n.toLowerCase() === user.displayName.toLowerCase()
                                          );
                                          if (matched) setCurrentChatId(matched.id);
                                          else handleStartChatWithName(user.displayName);
                                          setActiveTab("chats");
                                          setMobileChatOpen(true);
                                        }}
                                      >
                                        💬 Chat
                                      </button>
                                      <button
                                        className="ibtn"
                                        onClick={() => startCall(user.displayName, "voice")}
                                        aria-label={`Call ${user.displayName}`}
                                      >
                                        📞
                                      </button>
                                    </>
                                  ) : isReqSent ? (
                                    <button
                                      className="btn btn-requested"
                                      style={{ fontSize: 12, padding: "6px 14px" }}
                                      onClick={() => handleCancelConnectionRequest(user)}
                                      title="Click to cancel request"
                                    >
                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="20 6 9 17 4 12" />
                                      </svg>
                                      Requested
                                    </button>
                                  ) : incomingIdx !== -1 ? (
                                    <button
                                      className="btn pri"
                                      style={{ fontSize: 12, padding: "6px 14px" }}
                                      onClick={() => { void handleAcceptConnectionRequest(requests[incomingIdx]!); }}
                                    >
                                      Accept
                                    </button>
                                  ) : (
                                    <button
                                      className="btn pri"
                                      style={{ fontSize: 12, padding: "6px 16px", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 5 }}
                                      onClick={() => handleSendConnectionRequest(user)}
                                    >
                                      <span style={{ fontSize: 14 }}>＋</span> Connect
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}

                    {/* Incoming Connection Requests */}
                    <h3 className="h3" style={{ margin: "10px 0 6px" }}>Requests · {requests.length}</h3>
                    {requests.length > 0 ? (
                      <div className="cardx">
                        {requests.map((r, i) => (
                          <div className="pr" key={i}>
                            <div className="av" style={{ background: GRADIENTS[(i + 1) % 4] }}>
                              {r[0][0]}
                            </div>
                            <div style={{ flex: 1 }}>
                              <b style={{ display: "block" }}>{r[0]}</b>
                              <small>{r[1]}</small>
                            </div>
                            <button
                              className="btn pri"
                              style={{ fontSize: 12, padding: "6px 14px" }}
                              onClick={() => { void handleAcceptConnectionRequest(r); }}
                            >
                              Accept
                            </button>
                            <button
                              className="btn ghost"
                              style={{ fontSize: 12, padding: "6px 12px" }}
                              onClick={() => { void handleDeclineConnectionRequest(r); }}
                            >
                              Decline
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="cardx" style={{ padding: "12px 14px", color: "var(--mut)", fontSize: 12, textAlign: "center" }}>
                        No pending incoming connection requests.
                      </div>
                    )}

                    {/* Sent Requests (Pending approval) */}
                    {sentRequests.length > 0 && (
                      <>
                        <h3 className="h3" style={{ margin: "14px 0 6px" }}>Sent Requests · {sentRequests.length}</h3>
                        <div className="cardx">
                          {sentRequests.map((name, i) => (
                            <div className="pr" key={i}>
                              <div className="av" style={{ background: GRADIENTS[(i + 2) % 4] }}>
                                {name[0]?.toUpperCase()}
                              </div>
                              <div style={{ flex: 1 }}>
                                <b style={{ display: "block" }}>{name}</b>
                                <small style={{ color: "var(--mut)" }}>⏳ Awaiting user approval</small>
                              </div>
                              <button
                                className="btn ghost"
                                style={{ fontSize: 11, padding: "4px 10px", whiteSpace: "nowrap" }}
                                onClick={() => { void handleCancelConnectionRequest(name); }}
                              >
                                Cancel
                              </button>
                            </div>
                          ))}
                        </div>
                      </>
                    )}

                    {/* Connections List */}
                    <h3 className="h3" style={{ margin: "14px 0 6px" }}>Connections · {visibleConnectionsList.length}</h3>
                    <div className="cardx">
                      {visibleConnectionsList.filter(
                        (p) =>
                          p[0].toLowerCase().includes(peopleSearch.toLowerCase()) ||
                          p[2].toLowerCase().includes(peopleSearch.toLowerCase())
                      ).length === 0 ? (
                        <div style={{ padding: "20px 14px", textAlign: "center", color: "var(--mut)", fontSize: 13 }}>
                          {peopleSearch.trim()
                            ? `No connected contacts match "${peopleSearch.trim()}". Use the Connect card above to send them a request!`
                            : "No connections yet. Search a user above to connect!"}
                        </div>
                      ) : (
                        visibleConnectionsList
                          .filter(
                            (p) =>
                              p[0].toLowerCase().includes(peopleSearch.toLowerCase()) ||
                              p[2].toLowerCase().includes(peopleSearch.toLowerCase())
                          )
                          .map((p, i) => (
                            <div className="pr" key={i}>
                              <div style={{ position: "relative" }}>
                                <div className="av" style={{ background: GRADIENTS[i % 4] }}>
                                  {p[0][0]}
                                </div>
                                {isContactOnline(p[0]) ? <span className="dot" /> : null}
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <b style={{ display: "block" }}>{p[0]}</b>
                                <small>{p[2]}</small>
                              </div>
                              <button
                                className="ibtn"
                                onClick={() => {
                                  const matched = chats.find(
                                    (c) => c.n.toLowerCase() === p[0].toLowerCase()
                                  );
                                  if (matched) {
                                    setCurrentChatId(matched.id);
                                  } else {
                                    handleStartChatWithName(p[0]);
                                  }
                                  setActiveTab("chats");
                                  setMobileChatOpen(true);
                                }}
                                aria-label={`Chat with ${p[0]}`}
                              >
                                💬
                              </button>
                              <button
                                className="ibtn"
                                onClick={() => startCall(p[0], "voice")}
                                aria-label={`Call ${p[0]}`}
                              >
                                📞
                              </button>
                            </div>
                          ))
                      )}
                    </div>

                    {/* Suggested Members to Connect */}
                    {!peopleSearch.trim() && (() => {
                      const availableMembers = platformUsers.filter((u) => !isCurrentPlatformUser(u));
                      const suggested = availableMembers.filter(
                        (u) => !isPlatformUserBlocked(u) && !isConnectedWith(u.displayName) && !isConnectedWith(u.username)
                      );
                      if (suggested.length === 0) return null;

                      return (
                        <>
                          <h3 className="h3" style={{ margin: "20px 0 8px" }}>✨ Suggested Members to Connect · {suggested.length}</h3>
                          <div className="cardx">
                            {suggested.map((user, idx) => {
                              const isReqSent = isUserRequested(user);
                              const isOnline = isContactOnline(user.username) || isContactOnline(user.displayName);
                              return (
                                <div className="pr" key={user.id || user.username || idx} style={{ padding: "10px 12px" }}>
                                  <div style={{ position: "relative" }}>
                                    <div className="av" style={{ background: user.avatar ? "transparent" : GRADIENTS[(idx + 1) % 4] }}>
                                      {user.avatar ? (
                                        <img className="nav-profile-photo" src={getSafeAvatar(user.avatar, user.displayName)} alt="" />
                                      ) : user.displayName[0]?.toUpperCase()}
                                    </div>
                                    {isOnline && <span className="dot" />}
                                  </div>
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                      <b style={{ display: "block", fontSize: 14 }}>{user.displayName}</b>
                                      <small style={{ color: "var(--mut)", fontSize: 11 }}>@{user.username}</small>
                                    </div>
                                    <small style={{ color: isOnline ? "var(--acc)" : "var(--mut)", fontSize: 12 }}>
                                      {user.bio || (isOnline ? "🟢 Online" : "ConnectSphere Member")}
                                    </small>
                                  </div>
                                  {isReqSent ? (
                                    <button
                                      className="btn btn-requested"
                                      style={{ fontSize: 12, padding: "6px 14px" }}
                                      onClick={() => handleCancelConnectionRequest(user)}
                                      title="Click to cancel request"
                                    >
                                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                                        <polyline points="20 6 9 17 4 12" />
                                      </svg>
                                      Requested
                                    </button>
                                  ) : (
                                    <button
                                      className="btn pri"
                                      style={{ fontSize: 12, padding: "6px 16px", display: "inline-flex", alignItems: "center", gap: 5 }}
                                      onClick={() => handleSendConnectionRequest(user)}
                                    >
                                      <span style={{ fontSize: 14 }}>＋</span> Connect
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>
              </>
            ) : peopleSubTab === "spaces" ? (
              <>
                <h1 className="pgt">Spaces</h1>
                <p className="pgs">Campus and guild communities</p>
                <div className="grid3">
                  {[
                    ["Campus Guild", "128 members", ["general", "events", "placements"]],
                    ["Dev Circle", "64 members", ["general", "help", "projects"]],
                    ["Hackathon 2026", "212 members", ["general", "teams", "news"]],
                  ].map((s, idx) => (
                    <div className="cardx sp" key={idx}>
                      <div className="ban" style={{ background: GRADIENTS[idx % 4] }} />
                      <b>{s[0]}</b>
                      <small>{s[1]}</small>
                      <div className="chs">
                        {(s[2] as string[]).map((c) => (
                          <span className="chip" key={c}>
                            #{c}
                          </span>
                        ))}
                      </div>
                      <button
                        className="btn"
                        onClick={() => {
                          const spaceName = s[0] as string;
                          const matched = chats.find((c) => c.n.toLowerCase().includes(spaceName.toLowerCase()));
                          if (matched) {
                            setCurrentChatId(matched.id);
                            setActiveTab("chats");
                            setMobileChatOpen(true);
                          } else {
                            showToast(`Opening space ${s[0]}`);
                          }
                        }}
                      >
                        Open
                      </button>
                    </div>
                  ))}
                  <button
                    className="cardx sp add"
                    onClick={() => {
                      setDialogState({
                        open: true,
                        title: "Create Space",
                        description: "Spaces group communities together with dedicated channels:",
                        inputPlaceholder: "Space name (e.g. AI Explorers)",
                        okLabel: "Create",
                        onOk: (name) => {
                          if (!name.trim()) return;
                          showToast(`Space "${name.trim()}" created with #general channel`);
                        },
                      });
                    }}
                  >
                    ＋
                    <b style={{ fontSize: 16, color: "var(--tx)" }}>Create space</b>
                    <small>Starts with #general</small>
                  </button>
                </div>
              </>
            ) : (
              <>
                <h1 className="pgt">Blocked contacts</h1>
                <p className="pgs">Blocked contacts can’t message or call you. Unblock someone to send a new connection request.</p>
                <div className="cardx">
                  {blockedUsers.length === 0 ? (
                    <div style={{ padding: "20px 14px", textAlign: "center", color: "var(--mut)", fontSize: 13 }}>
                      You have not blocked any contacts.
                    </div>
                  ) : (
                    blockedUsers.map((user) => (
                      <div className="pr" key={user.id || user.username}>
                        <div className="av" style={{ background: user.avatar ? "transparent" : GRADIENTS[0] }}>
                          {user.avatar ? (
                            <img className="nav-profile-photo" src={getSafeAvatar(user.avatar, user.displayName)} alt="" />
                          ) : user.displayName[0]?.toUpperCase()}
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b style={{ display: "block" }}>{user.displayName}</b>
                          <small>@{user.username}</small>
                        </div>
                        <button
                          className="btn ghost"
                          style={{ fontSize: 12, padding: "6px 14px" }}
                          onClick={() => { void persistBlockStatus(user, false); }}
                        >
                          Unblock
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </>
        )}

        {/* --- Workspace Page --- */}
        {activeTab === "workspace" && (
          <>
            <div className="wsh">
              <div>
                <h1 className="pgt">Workspace</h1>
                <p className="pgs">Draw, write and plan together</p>
              </div>
              <div className="wsa">
                <button
                  type="button"
                  className="chip workspace-online-chip"
                  aria-label={`View workspace sharing and online contacts. ${workspaceOnlineCount} online`}
                  onClick={() => {
                    setWorkspaceShareError("");
                    setWorkspaceShareOpen(true);
                  }}
                >
                  ● {workspaceOnlineCount} online
                </button>
                <button
                  className="btn ghost"
                  onClick={() => {
                    setWorkspaceShareError("");
                    setWorkspaceShareOpen(true);
                  }}
                >
                  Share workspace
                </button>
                <button
                  className="btn"
                  onClick={() => startCall("Workspace Call", "video")}
                >
                  <Phone size={15} /> Start a call
                </button>
              </div>
            </div>

            {workspaceStateReady ? (
              <>
            <div className="seg">
              {[
                ["board", "Whiteboard"],
                ["notes", "Notes"],
                ["tasks", "Tasks"],
                ["summary", "Summary"],
              ].map((t) => (
                <button
                  key={t[0]}
                  className={wsTab === t[0] ? "on" : ""}
                  onClick={() => setWsTab(t[0] as any)}
                >
                  {t[1]}
                </button>
              ))}
            </div>

            {wsTab === "board" && (
              <div className={`wsb ${wsTool === "er" ? "wsb-erasing" : ""}`}>
                <div className="cv" id="cv">
                  <canvas
                    ref={canvasRef}
                    id="bd"
                    width={1600}
                    height={1000}
                    style={{
                      width: `${100 * wsZoom}%`,
                      height: `${100 * wsZoom}%`,
                    }}
                    onPointerDown={handlePointerDownCanvas}
                    onPointerMove={handlePointerMoveCanvas}
                    onPointerUp={handlePointerUpCanvas}
                    onPointerCancel={handlePointerUpCanvas}
                    onPointerEnter={updateEraserCursor}
                    onPointerLeave={hideEraserCursor}
                  />

                  {/* Sticky Cards on Canvas */}
                  {stickyCards.map((card) => (
                    <div
                      key={card.id}
                      className="stk"
                      style={{
                        left: card.x,
                        top: card.y,
                        background: card.bg,
                      }}
                    >
                      <button
                        className="stk-del"
                        onClick={() => handleDeleteStickyCard(card.id)}
                        aria-label="Delete sticky card"
                      >
                        ✕
                      </button>
                      <i
                        className="dh"
                        onPointerDown={(e) => {
                          const target = e.currentTarget.parentElement;
                          if (!target) return;
                          const shiftX = e.clientX - target.getBoundingClientRect().left;
                          const shiftY = e.clientY - target.getBoundingClientRect().top;
                          const handleMove = (moveEv: PointerEvent) => {
                            const cvRect = document.getElementById("cv")?.getBoundingClientRect();
                            if (!cvRect) return;
                            const x = moveEv.clientX - cvRect.left - shiftX;
                            const y = moveEv.clientY - cvRect.top - shiftY;
                            target.style.left = `${x}px`;
                            target.style.top = `${y}px`;
                            sendWorkspaceEvent("collab:sticky", { action: "move", id: card.id, x, y });
                          };
                          const handleUp = () => {
                            window.removeEventListener("pointermove", handleMove);
                            window.removeEventListener("pointerup", handleUp);
                            const x = Number.parseFloat(target.style.left);
                            const y = Number.parseFloat(target.style.top);
                            if (Number.isFinite(x) && Number.isFinite(y)) {
                              publishStickyCards(stickyCards.map((item) =>
                                item.id === card.id ? { ...item, x, y } : item
                              ));
                            }
                          };
                          window.addEventListener("pointermove", handleMove);
                          window.addEventListener("pointerup", handleUp);
                        }}
                      >
                        ⠿
                      </i>
                      <div
                        contentEditable
                        suppressContentEditableWarning
                        onBlur={(e) => {
                          const updated = e.currentTarget.innerText;
                          publishStickyCards(stickyCards.map((item) =>
                            item.id === card.id ? { ...item, text: updated } : item
                          ));
                        }}
                      >
                        {card.text}
                      </div>
                    </div>
                  ))}
                </div>
                {wsTool === "er" && (
                  <div ref={eraserCursorRef} className="eraser-cursor" aria-hidden="true" />
                )}

                {/* Zoom Control */}
                <div className="zoom glass">
                  <button onClick={() => setWsZoom((prev) => Math.max(0.5, prev - 0.25))} aria-label="Zoom out">
                    −
                  </button>
                  <span id="zl" style={{ minWidth: 44, textAlign: "center" }}>
                    {Math.round(wsZoom * 100)}%
                  </span>
                  <button onClick={() => setWsZoom((prev) => Math.min(3, prev + 0.25))} aria-label="Zoom in">
                    +
                  </button>
                </div>

                {/* Drawing Toolbar */}
                <div className="tbar glass">
                  {[
                    ["pen", "✏️ Pen"],
                    ["hl", "🖍 Highlight"],
                    ["er", "🧽 Erase"],
                  ].map((tool) => (
                    <button
                      key={tool[0]}
                      className={`tl2 ${wsTool === tool[0] ? "on" : ""}`}
                      onClick={() => setWsTool(tool[0] as any)}
                    >
                      {tool[1]}
                    </button>
                  ))}

                  {["#12a67a", "#5b6cf0", "#e0527a", "#e0a53a", "#35b0d8", "ink"].map((col) => (
                    <button
                      key={col}
                      className={`sc ${wsColor === col ? "on" : ""}`}
                      style={{ background: col === "ink" ? "var(--tx)" : col }}
                      onClick={() => setWsColor(col)}
                      aria-label="Color"
                    />
                  ))}

                  <input
                    id="wd"
                    type="range"
                    min="2"
                    max="16"
                    value={wsBrushWidth}
                    onChange={(e) => setWsBrushWidth(Number(e.target.value))}
                    aria-label="Brush width"
                  />

                  <button onClick={handleUndoCanvas} disabled={canvasHistory.undo === 0} title="Undo (Ctrl/Cmd+Z)">↶ Undo</button>
                  <button onClick={handleRedoCanvas} disabled={canvasHistory.redo === 0} title="Redo (Ctrl/Cmd+Shift+Z)">↷ Redo</button>
                  <button onClick={handleAddStickyCard}>＋ Card</button>
                  <button onClick={handleClearCanvas}>Clear</button>
                  <button onClick={handleExportCanvas}>Export PNG</button>
                </div>
              </div>
            )}

            {wsTab === "notes" && (
              <div className="notes-card glass">
                <div className="notes-header">
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ color: "var(--acc)", fontSize: 13, animation: "p 1.5s infinite" }}>●</span>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>Synced with everyone</span>
                  </div>
                  {hasVisibleNotes(wsNotes) && (
                    <button
                      className="notes-btn"
                      aria-label="Clear notes"
                      style={{ color: "#ef5a5a", borderColor: "rgba(239, 90, 90, 0.3)" }}
                      onClick={() => {
                        setDialogState({
                          open: true,
                          title: "Clear Notes?",
                          description: "Are you sure you want to clear all shared notes? This will sync for everyone in the workspace.",
                          okLabel: "Clear",
                          isDanger: true,
                          onOk: () => {
                            notesEditorRef.current?.clear();
                            showToast("Notes cleared");
                          },
                        });
                      }}
                      title="Clear notes"
                    >
                      <Trash2 size={15} /><span>Clear</span>
                    </button>
                  )}
                </div>
                <React.Suspense fallback={<div className="route-skeleton" aria-label="Loading notes" />}>
                  <WorkspaceNotesEditor
                    key={workspaceId ?? "local"}
                    ref={notesEditorRef}
                    workspaceId={workspaceId}
                    initialNotes={wsNotes}
                    onContentChange={setWsNotes}
                    onTasksChange={handleNotesTasksChange}
                    onCopy={() => {
                      showToast("Rich notes copied to clipboard");
                      soundFx.playSent();
                    }}
                  />
                </React.Suspense>
                {!hasVisibleNotes(wsNotes) && (
                  <div className="notes-quick-start">
                    <span>Quick start</span>
                    <div className="notes-quick-start-options">
                      {[
                        {
                          label: "Meeting notes",
                          content: `# Meeting notes\nDate: ${new Date().toLocaleDateString()}\n\n## Attendees\n- \n\n## Discussion\n- \n\n## Decisions\n- \n\n## Action items\n- [ ] `,
                        },
                        {
                          label: "To-do list",
                          content: "# To-do list\n\n- [ ] \n- [ ] \n- [ ] ",
                        },
                        {
                          label: "Agenda",
                          content: "# Agenda\n\n1. \n2. \n3. ",
                        },
                      ].map((template) => (
                        <button
                          key={template.label}
                          type="button"
                          className="notes-quick-start-button"
                          onClick={() => {
                            notesEditorRef.current?.setMarkdown(template.content);
                            showToast(`${template.label} template added`);
                          }}
                        >
                          {template.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {wsTab === "tasks" && (
              <div className="cardx" style={{ padding: "6px 16px" }}>
                {wsTasks.map((t, idx) => (
                  <div key={idx} style={{ display: "flex", alignItems: "center" }}>
                    <button
                      className={`tk ${t[1] ? "done" : ""}`}
                      style={{ flex: 1 }}
                      onClick={() => {
                        publishWorkspaceTasks(
                          wsTasks.map((item, i) => (i === idx ? [item[0], !item[1]] : item))
                        );
                        soundFx.playReaction();
                      }}
                    >
                      <i>{t[1] ? "✓" : ""}</i>
                      <span>{t[0]}</span>
                    </button>
                    <button
                      style={{ color: "var(--mut)", padding: "0 8px", fontSize: 14 }}
                      onClick={() =>
                        publishWorkspaceTasks(wsTasks.filter((_, i) => i !== idx))
                      }
                      aria-label="Delete task"
                    >
                      ✕
                    </button>
                  </div>
                ))}

                <label className="search" style={{ margin: "10px 0" }}>
                  <input
                    value={newTaskInput}
                    onChange={(e) => setNewTaskInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && newTaskInput.trim()) {
                        publishWorkspaceTasks([...wsTasks, [newTaskInput.trim(), false]]);
                        setNewTaskInput("");
                        soundFx.playSent();
                      }
                    }}
                    placeholder="Add a task and press Enter"
                    aria-label="New task"
                  />
                </label>
              </div>
            )}

            {wsTab === "summary" && (
              <div className="cardx" style={{ padding: "8px 16px 16px" }}>
                <div className="tg">
                  <span>
                    Call summary
                    <small className="d">Only runs when everyone agrees</small>
                  </span>
                  <button
                    className={`sw2 ${wsSummaryEnabled ? "on" : ""}`}
                    onClick={() => {
                      setWsSummaryEnabled((prev) => !prev);
                      showToast(wsSummaryEnabled ? "Call summary disabled" : "Call summary enabled");
                    }}
                    aria-label="Call summary"
                  />
                </div>
                {wsSummaryEnabled ? (
                  <div style={{ marginTop: 14 }}>
                    <b>Auto-Generated Call Summary</b>
                    <ul style={{ margin: "8px 0 0 18px", color: "var(--tx)", lineHeight: 1.6 }}>
                      <li>Sprint demo is set for Friday, 4 PM.</li>
                      <li>{wsTasks.filter((t) => !t[1]).length} task(s) still open out of {wsTasks.length} total tasks.</li>
                      <li>Whiteboard sketch updated with user feedback.</li>
                      <li>Next sync call scheduled for Monday 10:00 AM.</li>
                    </ul>
                  </div>
                ) : (
                  <p className="pgs" style={{ margin: "12px 0 0" }}>
                    Turn this on to get notes and action items after a call. Everyone is asked first.
                  </p>
                )}
              </div>
            )}
              </>
            ) : (
              <div className="cardx" role={workspaceLoadError ? "alert" : "status"} style={{ padding: 20 }}>
                {workspaceLoadError || "Loading shared workspace…"}
              </div>
            )}
          </>
        )}

        {activeTab === "games" && (
          <React.Suspense fallback={<div className="route-skeleton" aria-label="Loading games" />}>
            <GameZone
              currentUserId={currentUserId}
              users={gameZoneUsers}
              searchUsers={searchGameZoneUsers}
              invitations={gameInvitations}
              game={ticTacToeGame}
              score={ticTacToeScore}
              inviteStatuses={gameInviteStatuses}
              isOnline={(user) =>
                isContactOnline(user.id) ||
                isContactOnline(user.username) ||
                isContactOnline(user.displayName)
              }
              onInvite={handleGameInvite}
              onPlayAgain={handleGameInvite}
              onRespond={handleGameInviteResponse}
              onMove={handleTicTacToeMove}
            />
          </React.Suspense>
        )}

        {/* --- Settings Page --- */}
        {activeTab === "settings" && (
          <div className={`set ${settingsDetailOpen ? "det" : ""}`}>
            {/* Left navigation column */}
            <div className="sl">
              <h1 className="pgt">Settings</h1>
              <p className="pgs">Identity, privacy and accessibility</p>
              <div className="cardx" style={{ padding: 8 }}>
                {[
                  ["profile", "👤", "Profile and account", "Name, avatar, email"],
                  ["appear", "🎨", "Appearance", "Theme, accent, wallpaper"],
                  ["sec", "🔒", "Security and app lock", "PIN, locked chats, alerts"],
                  ["acc", "♿", "Accessibility", "Contrast, motion, captions"],
                ].map((s) => (
                  <button
                    key={s[0]}
                    className={`li ${settingsSection === s[0] ? "on" : ""}`}
                    onClick={() => {
                      setSettingsSection(s[0] as any);
                      setSettingsDetailOpen(true);
                    }}
                  >
                    <span className="ic">{s[1]}</span>
                    <span>
                      <b>{s[2]}</b>
                      <small>{s[3]}</small>
                    </span>
                    <span className="ch">›</span>
                  </button>
                ))}
              </div>
              <button
                className="out"
                onClick={() => {
                  setDialogState({
                    open: true,
                    title: "Sign Out",
                    description: "Are you sure you want to sign out of ConnectSphere?",
                    okLabel: "Sign out",
                    isDanger: true,
                    onOk: () => handleSignOut(),
                  });
                }}
              >
                Sign out
              </button>
            </div>

            {/* Right detail column */}
            <div className="sd">
              <button
                className="ibtn bk"
                onClick={() => setSettingsDetailOpen(false)}
                aria-label="Back to settings"
              >
                ‹
              </button>

              {settingsSection === "profile" && (
                <>
                  <h2 style={{ fontSize: 22, marginBottom: 12 }}>Profile and account</h2>
                  <div className="cardx idc">
                    <button
                      type="button"
                      className="mav profile-avatar-trigger"
                      style={{
                        background: userProfile.avatar ? "transparent" : `linear-gradient(135deg, ${AVATAR_GRADIENTS[userProfile.avatarIndex]})`,
                      }}
                      onClick={() => {
                        setAvatarUploadError(null);
                        setProfileAvatarPickerOpen((open) => !open);
                      }}
                      aria-label="Choose profile photo"
                      aria-expanded={profileAvatarPickerOpen}
                      aria-controls="profile-avatar-picker"
                      title="Change profile photo"
                    >
                      {userProfile.avatar ? (
                        <img className="profile-custom-avatar" src={getSafeAvatar(userProfile.avatar, userProfile.name)} alt="" />
                      ) : (
                        <svg viewBox="0 0 40 40">
                          <circle cx="20" cy="20" r="14" fill="rgba(255,255,255,.2)" stroke="#fff" strokeWidth="2" />
                          <circle cx="15" cy="17" r="1.8" fill="#fff" />
                          <circle cx="25" cy="17" r="1.8" fill="#fff" />
                          <path d="M13 23q7 7 14 0" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" />
                        </svg>
                      )}
                      <span
                        className="dot"
                        style={{ background: STATUS_LIST[userProfile.statusIndex]?.[1] ?? "#34c98b" }}
                      />
                    </button>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <b style={{ fontSize: 19 }}>{userProfile.name}</b>
                      <small style={{ display: "block", color: "var(--mut)", margin: "2px 0 6px" }}>
                        {userProfile.user}
                      </small>
                      <button
                        className="st"
                        onClick={() =>
                          setUserProfile((prev) => ({
                            ...prev,
                            statusIndex: (prev.statusIndex + 1) % STATUS_LIST.length,
                          }))
                        }
                        aria-label="Change status"
                      >
                        {STATUS_LIST[userProfile.statusIndex]?.[0]}
                      </button>
                    </div>
                  </div>

                  <div className="cardx" style={{ marginTop: 12, padding: "14px 16px" }}>
                    ✉️&nbsp; {userProfile.email}
                  </div>



                  {profileAvatarPickerOpen && (
                    <section id="profile-avatar-picker" className="profile-avatar-picker" aria-label="Choose your avatar">
                      <h3 className="h3">Choose your avatar</h3>
                      <div className="cardx" style={{ padding: "0 14px" }}>
                        <div className="mg">
                          <input
                            ref={avatarInputRef}
                            type="file"
                            accept="image/*"
                            hidden
                            onChange={(event) => void handleCustomAvatarUpload(event)}
                          />
                          <button
                            className="mt up"
                            disabled={isSavingAvatar}
                            onClick={() => avatarInputRef.current?.click()}
                            aria-label="Upload custom avatar photo"
                            title="Upload custom avatar photo"
                          >
                            {isSavingAvatar ? "…" : "＋"}
                          </button>
                          {MEMOJI_AVATARS.map((avatar, i) => (
                            <button
                              key={avatar.id}
                              className={`mt ${getSafeAvatar(userProfile.avatar, userProfile.name) === avatar.url ? "sel" : ""}`}
                              disabled={isSavingAvatar}
                              onClick={() => void handlePresetAvatarSelect(i)}
                              aria-label={avatar.label}
                              title={avatar.label}
                            >
                              <img src={avatar.url} alt="" />
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="avatar-upload-cta"
                          disabled={isSavingAvatar}
                          onClick={() => avatarInputRef.current?.click()}
                        >
                          {isSavingAvatar ? "Saving custom avatar…" : "Upload custom avatar"}
                        </button>
                        {avatarUploadError && <p className="avatar-upload-error" role="alert">{avatarUploadError}</p>}
                      </div>
                    </section>
                  )}

                  <h3 className="h3">Account credentials</h3>
                  <div className="cardx">
                    <div className="tg">
                      <span>
                        Name
                        <small className="d">{userProfile.name}</small>
                      </span>
                      <button
                        className="btn ghost"
                        onClick={() => {
                          setDialogState({
                            open: true,
                            title: "Edit Name",
                            inputVal: userProfile.name,
                            okLabel: "Save",
                            onOk: (v) => {
                              if (!v.trim()) return;
                              setUserProfile((prev) => ({ ...prev, name: v.trim() }));
                              showToast("Name updated");
                            },
                          });
                        }}
                      >
                        Edit
                      </button>
                    </div>
                    <div className="tg">
                      <span>
                        Username
                        <small className="d">{userProfile.user}</small>
                      </span>
                      <button
                        className="btn ghost"
                        onClick={() => {
                          setNewUsernameInput(userProfile.user.replace(/^@/, ""));
                          setUsernameCheckStatus("available");
                          setUsernameCheckMessage("This is your current username.");
                          setEditUsernameModalOpen(true);
                        }}
                      >
                        Edit
                      </button>
                    </div>
                    <div className="tg">
                      <span>
                        Phone
                        <small className="d">Used for OTP sign-in</small>
                      </span>
                      <button
                        className="btn ghost"
                        onClick={() => showToast("We’ll text you a verification code")}
                      >
                        Change
                      </button>
                    </div>
                    <div className="tg">
                      <span>Profile QR code</span>
                      <button className="btn ghost" onClick={() => setQrModalOpen(true)}>
                        Show
                      </button>
                    </div>

                    <div className="tg" style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--bdr)" }}>
                      <span style={{ color: "#ef5a5a", fontWeight: 600 }}>
                        Session
                        <small className="d">Sign out from this device</small>
                      </span>
                      <button
                        className="btn ghost"
                        style={{ color: "#ef5a5a", borderColor: "rgba(239, 90, 90, 0.4)" }}
                        onClick={() => {
                          setDialogState({
                            open: true,
                            title: "Sign Out",
                            description: "Are you sure you want to sign out of ConnectSphere?",
                            okLabel: "Sign out",
                            isDanger: true,
                            onOk: () => handleSignOut(),
                          });
                        }}
                      >
                        🚪 Sign out
                      </button>
                    </div>
                    <div className="tg">
                      <span style={{ color: "#ef5a5a", fontWeight: 600 }}>
                        Delete account
                        <small className="d">Permanently remove your account and data</small>
                      </span>
                      <button
                        className="btn bad"
                        onClick={() => void beginAccountDeletion()}
                        disabled={isDeletingAccount}
                      >
                        {isDeletingAccount ? "Deleting…" : "Delete account"}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {settingsSection === "appear" && (
                <>
                  <h2 style={{ fontSize: 22, marginBottom: 12 }}>Appearance</h2>
                  <div className="cardx">
                    <div className="tg">
                      <span>Theme</span>
                      <span className="pkw">
                        {(["light", "dark", "system"] as const).map((th) => (
                          <button
                            key={th}
                            className={`chip ${currentTheme === th ? "on" : ""}`}
                            onClick={() => setCurrentTheme(th)}
                          >
                            {th === "light" ? "Light" : th === "dark" ? "Dark" : "Auto"}
                          </button>
                        ))}
                      </span>
                    </div>

                    <div className="tg">
                      <span>Accent color</span>
                      <span className="sw">
                        {ACCENTS.map((c) => (
                          <button
                            key={c}
                            style={{ background: c }}
                            className={accentColor === c ? "on" : ""}
                            onClick={() => setAccentColor(c)}
                            aria-label={`Accent ${c}`}
                          />
                        ))}
                      </span>
                    </div>

                    <div className="tg">
                      <span>Chat wallpaper</span>
                      <span className="pkw">
                        {(["aurora", "mesh", "plain"] as const).map((wp) => (
                          <button
                            key={wp}
                            className={`chip ${wallpaper === wp ? "on" : ""}`}
                            onClick={() => {
                              setWallpaper(wp);
                              showToast(`Wallpaper changed to ${wp}`);
                            }}
                          >
                            {wp.charAt(0).toUpperCase() + wp.slice(1)}
                          </button>
                        ))}
                      </span>
                    </div>
                  </div>
                </>
              )}

              {settingsSection === "sec" && (
                <>
                  <h2 style={{ fontSize: 22, marginBottom: 12 }}>Security and app lock</h2>
                  <div className="cardx">
                    <div className="tg">
                      <span>
                        App PIN lock
                        <small className="d">{appPin ? "PIN protection is active." : "No app PIN is set."}</small>
                      </span>
                      <button
                        className="btn ghost"
                        onClick={promptToChangeAppPin}
                      >
                        {appPin ? "Change PIN" : "Set PIN"}
                      </button>
                    </div>
                    {appPin && (
                      <div className="tg">
                        <span>Remove app PIN</span>
                        <button className="btn ghost" onClick={promptToRemoveAppPin}>Remove PIN</button>
                      </div>
                    )}

                    <div className="tg">
                      <span>Lock app now</span>
                      <button
                        className="btn"
                        disabled={!appPin}
                        onClick={() => {
                          setIsAppLocked(true);
                          setPinEntry("");
                        }}
                      >
                        Lock Now
                      </button>
                    </div>

                    <React.Suspense fallback={<div className="settings-inline-loading" aria-hidden="true" />}>
                      <PushNotificationSettings />
                    </React.Suspense>
                  </div>
                </>
              )}

              {settingsSection === "acc" && (
                <>
                  <h2 style={{ fontSize: 22, marginBottom: 12 }}>Accessibility</h2>
                  <div className="cardx">
                    <div className="tg">
                      <span>High contrast</span>
                      <button
                        className={`sw2 ${highContrast ? "on" : ""}`}
                        onClick={() => {
                          setHighContrast((prev) => !prev);
                          showToast(highContrast ? "High contrast off" : "High contrast on");
                        }}
                        aria-label="High contrast"
                      />
                    </div>

                    <div className="tg">
                      <span>Reduce motion</span>
                      <button
                        className={`sw2 ${reducedMotion ? "on" : ""}`}
                        onClick={() => {
                          setReducedMotion((prev) => !prev);
                          showToast(reducedMotion ? "Standard motion" : "Reduced motion on");
                        }}
                        aria-label="Reduce motion"
                      />
                    </div>

                    <div className="tg">
                      <span>
                        Read messages aloud
                        <small className="d">Text-to-speech for incoming messages</small>
                      </span>
                      <button
                        className={`sw2 ${tts ? "on" : ""}`}
                        onClick={() => {
                          setTts((prev) => !prev);
                          showToast(tts ? "Text-to-speech off" : "Text-to-speech enabled");
                        }}
                        aria-label="Read messages aloud"
                      />
                    </div>

                    <div className="tg">
                      <span>Captions in calls</span>
                      <button
                        className={`sw2 ${captions ? "on" : ""}`}
                        onClick={() => {
                          setCaptions((prev) => !prev);
                          showToast(captions ? "Captions disabled" : "Live captions enabled");
                        }}
                        aria-label="Captions in calls"
                      />
                    </div>
                  </div>

                  <h3 className="h3">App</h3>
                  <div className="cardx">
                    <div className="tg">
                      <span>
                        Install ConnectSphere
                        <small className="d">Add it to your home screen or desktop</small>
                      </span>
                      <button
                        className="btn"
                        onClick={() => showToast("Use your browser’s Install option in the address bar")}
                      >
                        Install
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ===== Floating Mobile Tabbar ===== */}
      <nav className="tabbar glass" aria-label="Main mobile navigation">
        <button
          className={`nav ${activeTab === "chats" ? "on" : ""}`}
          onClick={() => {
            setActiveTab("chats");
            setMobileChatOpen(false);
          }}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
          </svg>
          Chats
          {unreadChatsCount > 0 && <span className="badge">{unreadChatsCount}</span>}
        </button>

        <button
          className={`nav ${activeTab === "calls" ? "on" : ""}`}
          onClick={() => setActiveTab("calls")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />
          </svg>
          Calls
        </button>

        <button
          className={`nav ${activeTab === "people" || activeTab === "spaces" ? "on" : ""}`}
          onClick={() => setActiveTab("people")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="8" r="3.5" />
            <path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6" />
          </svg>
          People
          {requests.length > 0 && <span className="badge">{requests.length}</span>}
        </button>

        <button
          className={`nav ${activeTab === "workspace" ? "on" : ""}`}
          onClick={() => setActiveTab("workspace")}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="m15.5 8.5-2 5-5 2 2-5z" />
          </svg>
          Workspace
        </button>

        <button
          className={`nav ${activeTab === "games" ? "on" : ""}`}
          onClick={() => setActiveTab("games")}
          aria-current={activeTab === "games" ? "page" : undefined}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6.5 8h11a4.5 4.5 0 0 1 4.3 5.8l-1 3.2a2.7 2.7 0 0 1-4.5 1.1L14 16h-4l-2.3 2.1a2.7 2.7 0 0 1-4.5-1.1l-1-3.2A4.5 4.5 0 0 1 6.5 8Z" />
            <path d="M7 11v4M5 13h4M16.5 12.5h.01M19 14.5h.01" />
          </svg>
          Games
          {gameInvitations.length > 0 && <span className="badge">{gameInvitations.length}</span>}
        </button>

        <button
          className={`nav ${activeTab === "settings" ? "on" : ""}`}
          onClick={() => {
            setActiveTab("settings");
            setSettingsDetailOpen(false);
          }}
        >
          {userProfile.avatar ? (
            <img className="nav-profile-photo" src={getSafeAvatar(userProfile.avatar, userProfile.name)} alt="" />
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
            </svg>
          )}
          Me
        </button>
      </nav>

      {/* ===== Context Menu for Message ===== */}
      {contextMenu?.visible && (
        <>
          <button
            type="button"
            className="ctx-backdrop"
            aria-label="Close message options"
            onClick={() => setContextMenu(null)}
          />
          <div
            className="ctx glass"
            ref={contextMenuRef}
            style={{ left: contextMenu.x, top: contextMenu.y }}
            role="menu"
            onClick={(e) => e.stopPropagation()}
          >
          {/* Reaction Emojis */}
          <div className="rx">
            {["👍", "❤️", "😂", "😮", "😢", "🙏"].map((emoji) => {
              const currentMsg = currentChat.msgs[contextMenu.msgIndex];
              const isSelected = currentMsg?.reactions?.me === emoji;
              return (
                <button
                  key={emoji}
                  className={isSelected ? "sel" : ""}
                  onClick={() => handleToggleReaction(contextMenu.msgIndex, emoji)}
                  aria-label={emoji}
                >
                  {emoji}
                </button>
              );
            })}
            <button
              className="more"
              onClick={() =>
                setContextMenu((prev) => (prev ? { ...prev, extended: !prev.extended } : null))
              }
              aria-label="More emoji"
            >
              +
            </button>
          </div>

          {contextMenu.extended && (
            <div className="rx2">
              {["🔥", "🎉", "👏", "😍", "🤔", "😡", "😎", "🥳", "💯", "🙌", "😭", "🤝"].map((emoji) => (
                <button
                  key={emoji}
                  onClick={() => handleToggleReaction(contextMenu.msgIndex, emoji)}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}

          {/* Action List */}
          <button
            className="it"
            onClick={() => {
              const msg = currentChat.msgs[contextMenu.msgIndex];
              if (msg) {
                setReplyToText(msg.text || "Message");
                document.getElementById("in")?.focus();
              }
              setContextMenu(null);
            }}
          >
            <span>↩</span>Reply
          </button>

          <button
            className="it"
            onClick={() => {
              setChats((prev) =>
                prev.map((c) => {
                  if (c.id === currentChat.id) {
                    const msgs = [...c.msgs];
                    const target = msgs[contextMenu.msgIndex];
                    if (target) {
                      msgs[contextMenu.msgIndex] = { ...target, starred: !target.starred };
                    }
                    return { ...c, msgs };
                  }
                  return c;
                })
              );
              const isStarred = !currentChat.msgs[contextMenu.msgIndex]?.starred;
              showToast(isStarred ? "Message starred" : "Star removed");
              setContextMenu(null);
            }}
          >
            <span>☆</span>
            {currentChat.msgs[contextMenu.msgIndex]?.starred ? "Unstar message" : "Star message"}
          </button>

          <button
            className="it"
            onClick={() => {
              const msg = currentChat.msgs[contextMenu.msgIndex];
              if (msg) {
                setChats((prev) =>
                  prev.map((c) =>
                    c.id === currentChat.id ? { ...c, pin: msg.text || "Message" } : c
                  )
                );
                showToast("Message pinned");
              }
              setContextMenu(null);
            }}
          >
            <span>📌</span>Pin message
          </button>

          <button
            className="it"
            onClick={() => {
              const msg = currentChat.msgs[contextMenu.msgIndex];
              if (msg) {
                navigator.clipboard?.writeText(msg.text).catch(() => {});
                showToast("Copied to clipboard");
              }
              setContextMenu(null);
            }}
          >
            <span>⧉</span>Copy text
          </button>

          <button
            className="it"
            onClick={() => {
              const msg = currentChat.msgs[contextMenu.msgIndex];
              if (msg) {
                setForwardModalMsg(msg);
              }
              setContextMenu(null);
            }}
          >
            <span>↪</span>Forward
          </button>

          <button
            className="it"
            onClick={() => {
              const msg = currentChat.msgs[contextMenu.msgIndex];
              if (msg) {
                setSelectedMessageForInfo(msg);
              }
              setContextMenu(null);
            }}
          >
            <span>ⓘ</span>Message info
          </button>

          {(() => {
            const message = currentChat.msgs[contextMenu.msgIndex];
            const canEdit =
              message?.type === "me" &&
              !message.isDeleted &&
              message.status !== "queued" &&
              !message.audioUrl &&
              !message.image &&
              !message.doc &&
              !message.pollData;
            return canEdit ? (
              <button
                className="it"
                onClick={() => message && startEditingMessage(message)}
              >
                <span>✎</span>Edit message
              </button>
            ) : null;
          })()}

          {tts && (
            <button
              className="it"
              onClick={() => {
                const msg = currentChat.msgs[contextMenu.msgIndex];
                if (msg) speakMessage(msg.text);
                setContextMenu(null);
              }}
            >
              <span>🔊</span>Read aloud
            </button>
          )}

          <button
            className="it del"
            onClick={() => {
              const message = currentChat.msgs[contextMenu.msgIndex];
              if (message) requestDeleteMessage(message);
              else setContextMenu(null);
            }}
          >
            <span>🗑</span>Delete message
          </button>
          </div>
        </>
      )}

      {/* ===== Chat Header 3-Dots Dropdown Menu ===== */}
      {chatOptionMenu?.visible && (
        <>
          <button
            type="button"
            className="chat-options-backdrop"
            aria-label="Close chat options"
            onClick={() => setChatOptionMenu(null)}
          />
          <div
            ref={chatOptionMenuRef}
            id="chat-options-menu"
            className="ctx glass chat-options-menu"
            style={{ left: chatOptionMenu.x, top: chatOptionMenu.y }}
            role="menu"
            aria-label="Chat options"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="chat-options-heading" role="presentation">
              <strong>Chat options</strong>
              <button
                type="button"
                role="menuitem"
                onClick={() => setChatOptionMenu(null)}
                aria-label="Close chat options"
              >
                <X size={18} />
              </button>
            </div>
            <button
              className="it"
              role="menuitem"
              onClick={() => {
                setInfoOpen((prev) => !prev);
                setChatOptionMenu(null);
              }}
            >
              Chat info
            </button>
            <button
              className="it"
              role="menuitem"
              onClick={() => {
                setChatOptionMenu(null);
                setDialogState({
                  open: true,
                  title: "Nickname",
                  description: "Only you can see this nickname.",
                  inputVal: currentChat.nick || "",
                  inputPlaceholder: currentChat.n,
                  okLabel: "Save",
                  onOk: (v) => {
                    void updateConversationNickname(currentChat, v.trim());
                  },
                });
              }}
            >
              Nicknames
            </button>
            <button
              className="it"
              role="menuitem"
              onClick={() => {
                setChatOptionMenu(null);
                if (currentChat.blocked) {
                  void updateChatBlock(currentChat, false);
                } else {
                  setDialogState({
                    open: true,
                    title: `Block ${currentChat.nick || currentChat.n}?`,
                    description: "They can’t message or call you. They aren’t told you blocked them.",
                    okLabel: "Block",
                    isDanger: true,
                    onOk: () => {
                      void updateChatBlock(currentChat, true);
                    },
                  });
                }
              }}
            >
              {currentChat.blocked ? "Unblock" : "Block"}
            </button>
            <button
              className="it del"
              role="menuitem"
              onClick={() => {
                setChatOptionMenu(null);
                setDialogState({
                  open: true,
                  title: "Report",
                  description: "Why are you reporting this chat?",
                  options: ["Spam", "Harassment or bullying", "Fake account", "Something else"],
                  onOk: () => showToast("Report sent. Thanks for telling us"),
                });
              }}
            >
              Report
            </button>
            <button
              className="it del"
              role="menuitem"
              onClick={() => {
                setChatOptionMenu(null);
                confirmDeleteCurrentChat();
              }}
            >
              Delete chat
            </button>
          </div>
        </>
      )}

      {/* ===== Forward Message Modal ===== */}
      {forwardModalMsg && (
        <>
          <div
            className="mib"
            onClick={() => {
              if (forwardingChatId === null) setForwardModalMsg(null);
            }}
          />
          <div className="dlg glass" role="dialog">
            <h3 style={{ fontSize: 18, marginBottom: 8 }}>Forward message to</h3>
            <p className="pgs" style={{ margin: "0 0 14px" }}>
              "{forwardModalMsg.text || (forwardModalMsg.image ? "📷 Photo" : forwardModalMsg.doc ? "📄 Document" : forwardModalMsg.audioUrl ? "🎤 Voice note" : "Message")}"
            </p>
            <div className="dgo">
              {chats.map((c) => (
                <button
                  key={c.id}
                  className="li"
                  disabled={forwardingChatId !== null}
                  onClick={() => void handleForwardMessage(c)}
                >
                  <div className="av" style={{ width: 36, height: 36, background: c.avatar ? "transparent" : c.c, fontSize: 14 }}>
                    {c.avatar ? <img className="nav-profile-photo" src={getSafeAvatar(c.avatar, c.n)} alt="" /> : c.i}
                  </div>
                  <b>{forwardingChatId === c.id ? "Sending…" : c.nick || c.n}</b>
                </button>
              ))}
            </div>
            <div className="dga">
              <button
                className="btn ghost"
                disabled={forwardingChatId !== null}
                onClick={() => setForwardModalMsg(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </>
      )}

      {/* ===== Message Info Sliding Sheet ===== */}
      {selectedMessageForInfo && (
        <>
          <div
            className="mib"
            onClick={() => setSelectedMessageForInfo(null)}
          />
          <aside className="sheet glass" role="dialog" aria-label="Message info">
            <div className="sheet-handle" aria-hidden="true" />
            <div className="sheet-header">
              <h2>Message info</h2>
              <button
                className="ibtn"
                onClick={() => setSelectedMessageForInfo(null)}
                aria-label="Close message info"
              >
                ✕
              </button>
            </div>

            <div
              className={`m message-info-preview ${selectedMessageForInfo.type === "me" ? "me" : ""}`}
            >
              <span className="message-info-preview-content">
                {selectedMessageForInfo.type === "poll"
                  ? "📊 Poll"
                  : selectedMessageForInfo.audioUrl || selectedMessageForInfo.text === "voice"
                  ? (
                    <span className="message-info-attachment">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="9" y="3" width="6" height="12" rx="3" />
                        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
                      </svg>
                      Voice note · {selectedMessageForInfo.audioDuration || "0:14"}
                    </span>
                  )
                  : selectedMessageForInfo.image
                  ? "📷 Photo"
                  : selectedMessageForInfo.text === "link"
                  ? "🔗 Link preview"
                  : selectedMessageForInfo.text}
              </span>
              <div className="meta">
                <span>{selectedMessageForInfo.time}</span>
              </div>
            </div>

            {selectedMessageForInfo.type !== "poll" && (
              <div className="sec">
                <h3 className="message-info-section-title">
                  {selectedMessageForInfo.type === "me" ? "Delivery" : "Received"}
                </h3>
                <div className="tl">
                  {selectedMessageForInfo.type === "me" ? (
                    selectedMessageForInfo.status === "queued" ? (
                      <div>
                        <b>Waiting to send</b>
                        <small>You’re offline. It sends when you reconnect</small>
                      </div>
                    ) : (
                      <>
                        {selectedMessageForInfo.status === "read" && (
                          <div className="rd">
                            <b>Read</b>
                            <small>{addMinutes(selectedMessageForInfo.time, 2)}</small>
                          </div>
                        )}
                        <div>
                          <b>Delivered</b>
                          <small>{addMinutes(selectedMessageForInfo.time, 1)}</small>
                        </div>
                        <div>
                          <b>Sent</b>
                          <small>{selectedMessageForInfo.time}</small>
                        </div>
                      </>
                    )
                  ) : (
                    <>
                      <div className="rd">
                        <b>Read by you</b>
                        <small>{addMinutes(selectedMessageForInfo.time, 1)}</small>
                      </div>
                      <div>
                        <b>Received</b>
                        <small>{selectedMessageForInfo.time}</small>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {selectedPollData && (
              <div className="sec poll-info">
                <h3>Poll votes</h3>
                <p className="pgs poll-info-question">{selectedPollData.question}</p>
                {selectedPollData.options.map((option) => (
                  <div className="poll-info-option" key={option.id}>
                    <div className="poll-info-option-title">
                      <b>{option.text}</b>
                      {option.votes.length > 0 ? (
                        <button
                          type="button"
                          className="poll-vote-toggle"
                          aria-expanded={expandedPollOptionId === option.id}
                          aria-label={`${expandedPollOptionId === option.id ? "Hide" : "Show"} voters for ${option.text}`}
                          onClick={() => setExpandedPollOptionId((current) =>
                            current === option.id ? null : option.id
                          )}
                        >
                          {option.votes.length} vote{option.votes.length === 1 ? "" : "s"}
                          <span>{expandedPollOptionId === option.id ? "Hide" : "View voters"}</span>
                        </button>
                      ) : (
                        <small>No votes</small>
                      )}
                    </div>
                    {expandedPollOptionId === option.id && option.votes.length > 0 && (
                      option.votes.map((userId, voterIndex) => {
                        const profile = resolveReactionProfile(userId);
                        return (
                          <div className="poll-voter-row" key={userId}>
                            <div className="av" style={{ background: GRADIENTS[voterIndex % 4] }}>
                              <img className="nav-profile-photo" src={profile.avatar} alt="" />
                            </div>
                            <b>{profile.name}</b>
                          </div>
                        );
                      })
                    )}
                  </div>
                ))}
              </div>
            )}

            {selectedMessageForInfo.reactions && Object.keys(selectedMessageForInfo.reactions).length > 0 && (
              <div className="sec message-info-reactions">
                <h3>Reactions</h3>
                {Object.entries(selectedMessageForInfo.reactions).map(([uKey, emoji], i) => {
                  const profile = resolveReactionProfile(uKey);
                  return (
                    <div className="pr" key={uKey}>
                      <div className="av" style={{ background: GRADIENTS[i % 4] }}>
                        <img className="nav-profile-photo" src={profile.avatar} alt="" />
                      </div>
                      <b style={{ flex: 1 }}>{profile.name}</b>
                      <span style={{ fontSize: 22 }}>{emoji}</span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="sec">
              <h3>Details</h3>
              <div className="tg">
                <span>Disappears</span>
                <small style={{ color: "var(--mut)" }}>
                  {selectedMessageForInfo.expiresAt
                    ? selectedMessageForInfo.expiresAt > Date.now()
                      ? `Expires ${new Date(selectedMessageForInfo.expiresAt).toLocaleString([], {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}`
                      : "Expired"
                    : "Off"}
                </small>
              </div>
              <div className="tg">
                <span>Starred</span>
                <small style={{ color: "var(--mut)" }}>
                  {selectedMessageForInfo.starred ? "Yes" : "No"}
                </small>
              </div>
              <div className="tg">
                <span>Pinned</span>
                <small style={{ color: "var(--mut)" }}>
                  {currentChat.pin === selectedMessageForInfo.text ? "Yes" : "No"}
                </small>
              </div>
            </div>
          </aside>
        </>
      )}

      {workspaceShareOpen && (
        <>
          <div
            className="mib"
            style={{ zIndex: 130 }}
            onClick={() => setWorkspaceShareOpen(false)}
          />
          <aside
            className="sheet glass workspace-share-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Share workspace"
            onKeyDown={(event) => {
              if (event.key === "Escape") setWorkspaceShareOpen(false);
            }}
            style={{ zIndex: 135, maxWidth: 440, maxHeight: "85vh", display: "flex", flexDirection: "column" }}
          >
            <div className="sheet-header">
              <h2>Workspace sharing</h2>
              <button
                className="ibtn"
                aria-label="Close"
                onClick={() => setWorkspaceShareOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <p className="workspace-share-description">
              See invite recipients and send the workspace link to another contact.
            </p>
            {workspaceMembers.some((member) => member.role !== "owner") && (
              <div className="workspace-share-sent">
                <h3>Shared with</h3>
                {workspaceMembers.filter((member) => member.role !== "owner").map((member) => {
                  const online = isContactOnline(member.username) || isContactOnline(member.displayName);
                  return (
                    <div className="workspace-share-sent-row" key={member.id}>
                      {member.avatar ? (
                        <img className="workspace-share-avatar" src={member.avatar} alt="" />
                      ) : (
                        <div className="workspace-share-avatar workspace-share-avatar-fallback">
                          {member.displayName[0]?.toUpperCase() || "C"}
                        </div>
                      )}
                      <div className="workspace-share-identity">
                        <b>{member.displayName}</b>
                        <small>@{member.username.replace(/^@/, "")}</small>
                      </div>
                      <span className={`workspace-share-presence${online ? " online" : ""}`}>
                        <i />
                        {online ? "Online" : "Offline"}
                      </span>
                      <small className="workspace-share-invited-label">Invited</small>
                    </div>
                  );
                })}
              </div>
            )}
            <input
              className="workspace-share-search"
              type="search"
              placeholder="Search contacts"
              aria-label="Search contacts"
              value={workspaceShareQuery}
              onChange={(event) => setWorkspaceShareQuery(event.target.value)}
            />
            {workspaceShareError && (
              <p className="workspace-share-error" role="alert">{workspaceShareError}</p>
            )}
            {isWorkspaceOwner ? <div className="workspace-share-contacts">
              {workspaceShareContacts
                .filter((user) => {
                  const query = workspaceShareQuery.trim().toLowerCase().replace(/^@/, "");
                  return !query || user.displayName.toLowerCase().includes(query) ||
                    user.username.replace(/^@/, "").toLowerCase().includes(query);
                })
                .map((user) => {
                  const online = isContactOnline(user.username) || isContactOnline(user.displayName);
                  return (
                    <div className="workspace-share-contact" key={user.id}>
                      {user.avatar ? (
                        <img className="workspace-share-avatar" src={user.avatar} alt="" />
                      ) : (
                        <div className="workspace-share-avatar workspace-share-avatar-fallback">
                          {user.displayName[0]?.toUpperCase() || "C"}
                        </div>
                      )}
                      <div className="workspace-share-identity">
                        <b>{user.displayName}</b>
                        <small>@{user.username.replace(/^@/, "")}</small>
                      </div>
                      <span className={`workspace-share-presence${online ? " online" : ""}`}>
                        <i />
                        {online ? "Online" : "Offline"}
                      </span>
                      <button
                        className="btn"
                        disabled={
                          !workspaceId ||
                          workspaceSharePendingId !== null ||
                          workspaceMembers.some((member) => member.id === user.id)
                        }
                        onClick={() => void handleShareWorkspace(user)}
                      >
                        {workspaceSharePendingId === user.id
                          ? "Sending…"
                          : workspaceMembers.some((member) => member.id === user.id) ? "Invited" : "Share"}
                      </button>
                    </div>
                  );
                })}
              {workspaceShareContacts.length === 0 ? (
                <p className="workspace-share-empty">No connected contacts to share with yet.</p>
              ) : workspaceShareContacts.every((user) => {
                const query = workspaceShareQuery.trim().toLowerCase().replace(/^@/, "");
                return query && !user.displayName.toLowerCase().includes(query) &&
                  !user.username.replace(/^@/, "").toLowerCase().includes(query);
              }) ? (
                <p className="workspace-share-empty">No contacts match your search.</p>
              ) : null}
            </div> : (
              <p className="workspace-share-empty">Only the workspace owner can invite contacts.</p>
            )}
          </aside>
        </>
      )}

      {/* ===== Dedicated New Chat / User Search Modal (WhatsApp / Instagram Style) ===== */}
      {newChatModalOpen && (
        <>
          <div
            className="mib"
            style={{ zIndex: 120 }}
            onClick={() => {
              setNewChatModalOpen(false);
              setNewChatSearchQuery("");
            }}
          />
          <aside
            className="sheet glass"
            role="dialog"
            aria-label="New Conversation"
            style={{ zIndex: 125, maxWidth: 440, maxHeight: "85vh", display: "flex", flexDirection: "column" }}
          >
            {/* Header */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
              <div>
                <h3 style={{ fontSize: 19, margin: 0 }}>New Conversation</h3>
                <small style={{ color: "var(--mut)" }}>Search any user or choose from connections</small>
              </div>
              <button
                className="ibtn"
                onClick={() => {
                  setNewChatModalOpen(false);
                  setNewChatSearchQuery("");
                }}
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Live Search Input Bar */}
            <label className="search" style={{ margin: "0 0 14px", width: "100%" }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="11" cy="11" r="8" />
                <path d="m21 21-4.35-4.35" />
              </svg>
              <input
                autoFocus
                value={newChatSearchQuery}
                onChange={(e) => setNewChatSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newChatSearchQuery.trim()) {
                    const q = newChatSearchQuery.trim().toLowerCase().replace(/^@/, "");
                    const conn = visibleConnectionsList.find(([c]) => c.toLowerCase().replace(/^@/, "") === q);
                    if (conn) {
                      setNewChatModalOpen(false);
                      handleStartChatWithName(conn[0]);
                    } else {
                      const matched = platformUsers.find(
                        (u) =>
                          u.username.toLowerCase() === q ||
                          u.displayName.toLowerCase() === q ||
                          (u.email && u.email.toLowerCase() === q)
                      );
                      if (matched) {
                        if (isConnectedWith(matched.displayName) || isConnectedWith(matched.username)) {
                          setNewChatModalOpen(false);
                          handleStartChatWithName(matched.displayName);
                        } else {
                          handleSendConnectionRequest(matched);
                        }
                      } else {
                        showToast(`No registered member found for "${newChatSearchQuery.trim()}"`);
                      }
                    }
                  }
                }}
                placeholder="Search by name, @username or email…"
                aria-label="Search users"
              />
              {newChatSearchQuery && (
                <button
                  type="button"
                  className="ibtn"
                  onClick={() => setNewChatSearchQuery("")}
                  style={{ fontSize: 13 }}
                  aria-label="Clear"
                >
                  ✕
                </button>
              )}
            </label>

            {/* Quick Actions (New Group) */}
            {!newChatSearchQuery && (
              <div style={{ marginBottom: 14 }}>
                <button
                  className="pr"
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    padding: "10px 14px",
                    borderRadius: 14,
                    background: "color-mix(in srgb, var(--tx) 5%, transparent)",
                    border: "1px solid var(--line)",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                  onClick={() => {
                    setNewChatModalOpen(false);
                    setNewChatSearchQuery("");
                    setNewGroupName("");
                    setNewGroupMemberIds([]);
                    setGroupCreateError("");
                    setCreateGroupModalOpen(true);
                  }}
                >
                  <div
                    className="av"
                    style={{
                      background: "linear-gradient(135deg, #12a67a, #0b7d5c)",
                      display: "grid",
                      placeItems: "center",
                      color: "#fff",
                      fontSize: 18,
                    }}
                  >
                    👥
                  </div>
                  <div>
                    <b style={{ display: "block", fontSize: 14 }}>New Group</b>
                    <small style={{ color: "var(--mut)", fontSize: 12 }}>Create a shared group with multiple members</small>
                  </div>
                </button>
              </div>
            )}

            {/* Scrollable User Results / Connections List */}
            <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, minHeight: 180 }}>
              {/* Member Search & Discovery */}
              {(() => {
                const q = newChatSearchQuery.trim().toLowerCase().replace(/^@/, "");
                const availableMembers = platformUsers.filter(
                  (u) => !isCurrentPlatformUser(u) && !isPlatformUserBlocked(u)
                );

                if (q) {
                  const matched = availableMembers.filter(
                    (u) =>
                      (u.displayName && u.displayName.toLowerCase().includes(q)) ||
                      (u.username && u.username.toLowerCase().includes(q)) ||
                      (u.email && u.email.toLowerCase().includes(q))
                  );

                  if (matched.length === 0) {
                    return (
                      <div
                        style={{
                          textAlign: "center",
                          padding: "26px 14px",
                          background: "rgba(255,255,255,0.03)",
                          borderRadius: 14,
                          border: "1px dashed var(--line)",
                          margin: "4px 0 12px",
                        }}
                      >
                        <div style={{ fontSize: 28, marginBottom: 8 }}>🔍</div>
                        <b style={{ display: "block", fontSize: 14, color: "var(--tx)", marginBottom: 4 }}>
                          No registered member found for "{newChatSearchQuery.trim()}"
                        </b>
                        <small style={{ color: "var(--mut)", fontSize: 12, display: "block", lineHeight: 1.4 }}>
                          Requests can only be sent to existing ConnectSphere members. Try searching "alex", "aman", "riya", "vikas", "sneha", or "kunal".
                        </small>
                      </div>
                    );
                  }

                  return (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: "var(--acc)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                        Matching Members ({matched.length})
                      </div>
                      {matched.map((user, idx) => {
                        const isConn = isConnectedWith(user.displayName) || isConnectedWith(user.username);
                        const isReqSent = isUserRequested(user);
                        const isOnline = isContactOnline(user.username) || isContactOnline(user.displayName);
                        return (
                          <div
                            key={user.id || user.username || idx}
                            style={{
                              padding: "12px 14px",
                              borderRadius: 14,
                              background: isConn
                                ? "color-mix(in srgb, var(--acc) 10%, transparent)"
                                : isReqSent
                                ? "color-mix(in srgb, var(--gold, #f59e0b) 10%, transparent)"
                                : "color-mix(in srgb, var(--mut) 8%, transparent)",
                              border: `1px solid ${
                                isConn
                                  ? "color-mix(in srgb, var(--acc) 30%, transparent)"
                                  : isReqSent
                                  ? "color-mix(in srgb, var(--gold, #f59e0b) 30%, transparent)"
                                  : "color-mix(in srgb, var(--mut) 20%, transparent)"
                              }`,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 10,
                            }}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                              <div
                                className="av"
                                style={{
                                  background: user.avatar ? "transparent" : GRADIENTS[idx % 4],
                                  fontSize: 15,
                                  display: "grid",
                                  placeItems: "center",
                                  color: "#fff",
                                  flexShrink: 0,
                                  position: "relative",
                                }}
                              >
                                {user.avatar ? (
                                  <img className="nav-profile-photo" src={getSafeAvatar(user.avatar, user.displayName)} alt="" />
                                ) : user.displayName[0]?.toUpperCase()}
                                {isOnline && <span className="dot" />}
                              </div>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <b style={{ fontSize: 14 }}>{user.displayName}</b>
                                  <span style={{ fontSize: 11, color: "var(--mut)" }}>@{user.username}</span>
                                  {isConn ? (
                                    <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 8, background: "var(--acc)", color: "#fff", fontWeight: 700 }}>
                                      CONNECTED
                                    </span>
                                  ) : isReqSent ? (
                                    <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 8, background: "rgba(18, 166, 122, 0.15)", border: "1px solid rgba(18, 166, 122, 0.4)", color: "var(--acc)", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 4 }}>
                                      ✓ REQUESTED
                                    </span>
                                  ) : (
                                    <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 8, background: "rgba(255,255,255,0.08)", color: "var(--mut)", fontWeight: 600 }}>
                                      NOT CONNECTED
                                    </span>
                                  )}
                                </div>
                                <small style={{ color: isConn ? (isOnline ? "var(--acc)" : "var(--mut)") : isReqSent ? "var(--acc)" : "var(--mut)", fontSize: 12, display: "block", textOverflow: "ellipsis", overflow: "hidden", whiteSpace: "nowrap" }}>
                                  {isConn
                                    ? isOnline ? "🟢 Online now" : "Connected · Ready to chat"
                                    : isReqSent
                                    ? "✓ Request sent · Waiting for approval"
                                    : user.bio || "🔒 Connect first to unlock chat and calls"}
                                </small>
                              </div>
                            </div>

                            <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                              {isConn ? (
                                <button
                                  className="btn pri"
                                  style={{ padding: "6px 14px", fontSize: 12 }}
                                  onClick={() => {
                                    setNewChatModalOpen(false);
                                    handleStartChatWithName(user.displayName);
                                  }}
                                >
                                  💬 Chat
                                </button>
                              ) : isReqSent ? (
                                <button
                                  className="btn btn-requested"
                                  style={{ padding: "6px 14px", fontSize: 12 }}
                                  onClick={() => handleCancelConnectionRequest(user)}
                                  title="Click to cancel request"
                                >
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="20 6 9 17 4 12" />
                                  </svg>
                                  Requested
                                </button>
                              ) : (
                                <button
                                  className="btn pri"
                                  style={{ padding: "6px 16px", fontSize: 12, display: "inline-flex", alignItems: "center", gap: 5 }}
                                  onClick={() => handleSendConnectionRequest(user)}
                                  title="Send Connection Request"
                                >
                                  <span style={{ fontSize: 14 }}>＋</span> Connect
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                }

                // Empty Query: Show Suggested Members to Connect
                const suggested = availableMembers.filter(
                  (u) => !isConnectedWith(u.displayName) && !isConnectedWith(u.username)
                );

                return (
                  <>
                    {suggested.length > 0 && (
                      <div style={{ marginBottom: 12 }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: "var(--acc)", margin: "2px 4px 8px", display: "flex", alignItems: "center", gap: 6 }}>
                          <span>✨ Suggested Members to Connect</span>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          {suggested.slice(0, 5).map((user, idx) => {
                            const isReqSent = isUserRequested(user);
                            const isOnline = isContactOnline(user.username) || isContactOnline(user.displayName);
                            return (
                              <div
                                key={user.id || user.username || idx}
                                className="pr"
                                style={{
                                  padding: "8px 10px",
                                  borderRadius: 12,
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 10,
                                  background: "rgba(255,255,255,0.03)",
                                  border: "1px solid var(--line)",
                                }}
                              >
                                <div
                                  className="av"
                                  style={{
                                    background: user.avatar ? "transparent" : GRADIENTS[(idx + 1) % 4],
                                    position: "relative",
                                    flexShrink: 0,
                                  }}
                                >
                                  {user.avatar ? (
                                    <img className="nav-profile-photo" src={getSafeAvatar(user.avatar, user.displayName)} alt="" />
                                  ) : user.displayName[0]?.toUpperCase()}
                                  {isOnline && <span className="dot" />}
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <b style={{ fontSize: 13, textOverflow: "ellipsis", overflow: "hidden", whiteSpace: "nowrap" }}>{user.displayName}</b>
                                    <span style={{ fontSize: 11, color: "var(--mut)" }}>@{user.username}</span>
                                  </div>
                                  <small style={{ color: "var(--mut)", fontSize: 11, display: "block", textOverflow: "ellipsis", overflow: "hidden", whiteSpace: "nowrap" }}>
                                    {user.bio || (isOnline ? "🟢 Online" : "ConnectSphere Member")}
                                  </small>
                                </div>
                                {isReqSent ? (
                                  <button
                                    className="btn btn-requested"
                                    style={{ padding: "4px 10px", fontSize: 11 }}
                                    onClick={() => handleCancelConnectionRequest(user)}
                                    title="Click to cancel request"
                                  >
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                                      <polyline points="20 6 9 17 4 12" />
                                    </svg>
                                    Requested
                                  </button>
                                ) : (
                                  <button
                                    className="btn pri"
                                    style={{ padding: "4px 12px", fontSize: 11, display: "inline-flex", alignItems: "center", gap: 4 }}
                                    onClick={() => handleSendConnectionRequest(user)}
                                  >
                                    <span>＋</span> Connect
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {/* Connections matching search */}
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--mut)", margin: "4px 4px 6px" }}>
                {newChatSearchQuery ? "Matching Connections" : "Your Connections"}
              </div>

              {visibleConnectionsList
                .filter(([name]) =>
                  name.toLowerCase().includes(newChatSearchQuery.toLowerCase().trim())
                )
                .map(([name, online, stat], idx) => {
                  const isOnline = isContactOnline(name);
                  return (
                    <div
                      key={idx}
                      className="pr"
                      style={{
                        padding: "8px 10px",
                        borderRadius: 12,
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        transition: "background 0.15s",
                      }}
                      onClick={() => handleStartChatWithName(name)}
                    >
                      <div
                        className="av"
                        style={{
                          background: GRADIENTS[idx % 4],
                          position: "relative",
                        }}
                      >
                        {name[0]}
                        {isOnline && <span className="dot" />}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <b style={{ display: "block", fontSize: 14 }}>{name}</b>
                        <small style={{ color: isOnline ? "var(--acc)" : "var(--mut)", fontSize: 12 }}>
                          {isOnline ? "Online" : stat || "Offline"}
                        </small>
                      </div>
                      <button
                        className="btn ghost"
                        style={{ padding: "4px 10px", fontSize: 12 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleStartChatWithName(name);
                        }}
                      >
                        Chat
                      </button>
                    </div>
                  );
                })}

              {visibleConnectionsList.filter(([name]) =>
                name.toLowerCase().includes(newChatSearchQuery.toLowerCase().trim())
              ).length === 0 && !newChatSearchQuery.trim() && (
                <div style={{ textAlign: "center", padding: "16px 12px", color: "var(--mut)" }}>
                  <p style={{ fontSize: 13, marginBottom: 4 }}>No connections yet</p>
                  <small>Send a connection request to suggested members above to start chatting!</small>
                </div>
              )}
            </div>
          </aside>
        </>
      )}

      {createGroupModalOpen && (
        <>
          <div
            className="mib"
            style={{ zIndex: 130 }}
            onClick={() => {
              if (!groupCreatePending) setCreateGroupModalOpen(false);
            }}
          />
          <aside
            className="sheet glass"
            role="dialog"
            aria-modal="true"
            aria-label="Create group"
            style={{ zIndex: 135, maxWidth: 440, maxHeight: "85vh", display: "flex", flexDirection: "column" }}
          >
            <div className="inline-group-modal-header">
              <div>
                <h3>Create a group</h3>
                <small>Name your group and choose its members.</small>
              </div>
              <button
                type="button"
                className="ibtn"
                aria-label="Close create group"
                disabled={groupCreatePending}
                onClick={() => setCreateGroupModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <input
              className="inline-group-name-input"
              value={newGroupName}
              onChange={(event) => setNewGroupName(event.target.value)}
              placeholder="Group name"
              maxLength={80}
              aria-label="Group name"
              autoFocus
            />
            <input
              className="inline-group-name-input"
              type="search"
              value={newGroupSearchQuery}
              onChange={(event) => setNewGroupSearchQuery(event.target.value)}
              placeholder="Search registered members"
              aria-label="Search registered members"
            />
            <div className="inline-group-picker-list inline-group-create-list">
              {platformUsers
                .filter((user): user is PlatformUser & { id: string } =>
                  Boolean(user.id) &&
                  !isCurrentPlatformUser(user) &&
                  !isPlatformUserBlocked(user) &&
                  [user.displayName, user.username, user.email]
                    .some((value) => value?.toLowerCase().includes(newGroupSearchQuery.trim().toLowerCase()))
                )
                .map((user) => (
                  <label key={user.id} className="inline-group-member-choice">
                    <input
                      type="checkbox"
                      checked={newGroupMemberIds.includes(user.id)}
                      onChange={(event) => setNewGroupMemberIds((previous) =>
                        event.target.checked
                          ? [...previous, user.id]
                          : previous.filter((id) => id !== user.id)
                      )}
                    />
                    <img src={getSafeAvatar(user.avatar, user.displayName)} alt="" />
                    <span>
                      {user.displayName}
                      <small>@{user.username}</small>
                    </span>
                  </label>
                ))}
              {platformUsers.filter((user) =>
                user.id &&
                !isCurrentPlatformUser(user) &&
                !isPlatformUserBlocked(user) &&
                [user.displayName, user.username, user.email]
                  .some((value) => value?.toLowerCase().includes(newGroupSearchQuery.trim().toLowerCase()))
              ).length === 0 && (
                <p className="inline-group-empty">
                  {newGroupSearchQuery.trim()
                    ? "No members match this search."
                    : "No other registered members are available yet."}
                </p>
              )}
            </div>
            {groupCreateError && <p className="inline-group-error" role="alert">{groupCreateError}</p>}
            <div className="inline-group-modal-footer">
              <span>{newGroupMemberIds.length} selected</span>
              <button
                type="button"
                className="inline-group-submit"
                disabled={groupCreatePending || !newGroupName.trim() || newGroupMemberIds.length === 0}
                onClick={() => void createGroup()}
              >
                {groupCreatePending ? "Creating…" : "Create group"}
              </button>
            </div>
          </aside>
        </>
      )}

      {editingMessage && (
        <>
          <div
            className="mib"
            style={{ zIndex: 140 }}
            onClick={() => !isSavingMessageEdit && setEditingMessage(null)}
          />
          <div
            className="dlg glass"
            role="dialog"
            aria-modal="true"
            aria-label="Edit message"
            style={{ zIndex: 145 }}
          >
            <h3 style={{ fontSize: 18, marginBottom: 8 }}>Edit message</h3>
            <textarea
              className="dgi"
              value={editedMessageText}
              onChange={(event) => setEditedMessageText(event.target.value)}
              autoFocus
              rows={4}
              maxLength={4000}
              aria-label="Message text"
              style={{ minHeight: 110, resize: "vertical" }}
            />
            <div className="dga">
              <button
                className="btn ghost"
                onClick={() => setEditingMessage(null)}
                disabled={isSavingMessageEdit}
              >
                Cancel
              </button>
              <button
                className="btn pri"
                onClick={() => void saveEditedMessage()}
                disabled={isSavingMessageEdit || !editedMessageText.trim()}
              >
                {isSavingMessageEdit ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ===== Global Dialog Modal ===== */}
      {dialogState?.open && (
        <>
          <div className="mib" style={{ zIndex: 160 }} onClick={dismissDialog} />
          <div className="dlg glass" role="dialog" aria-modal="true" style={{ zIndex: 161 }}>
            <h3 style={{ fontSize: 18, marginBottom: 6 }}>{dialogState.title}</h3>
            {dialogState.description && (
              <p className="pgs" style={{ margin: "0 0 12px" }}>
                {dialogState.description}
              </p>
            )}

            {(dialogState.inputVal !== undefined || dialogState.inputPlaceholder !== undefined) && (
              <input
                className="dgi"
                type={dialogState.inputType ?? "text"}
                defaultValue={dialogState.inputVal || ""}
                placeholder={dialogState.inputPlaceholder}
                autoFocus
                id="modalInput"
              />
            )}

            {dialogState.options && (
              <div className="dgo">
                {dialogState.options.map((opt, i) => (
                  <button
                    key={i}
                    className="li"
                    onClick={() => {
                      dialogState.onOk?.(opt);
                      setDialogState(null);
                    }}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}

            <div className="dga">
              <button className="btn ghost" onClick={dismissDialog}>
                Cancel
              </button>
              {dialogState.okLabel && (
                <button
                  className={`btn ${dialogState.isDanger ? "bad" : ""}`}
                  onClick={() => {
                    const inputEl = document.getElementById("modalInput") as HTMLInputElement | null;
                    dialogState.onOk?.(inputEl ? inputEl.value : "");
                    setDialogState(null);
                  }}
                >
                  {dialogState.okLabel}
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {groupInviteModalOpen && (
        <>
          <div
            className="mib"
            style={{ zIndex: 130 }}
            onClick={() => {
              if (!groupInviteCreating) setGroupInviteModalOpen(false);
            }}
          />
          <div
            className="dlg glass"
            role="dialog"
            aria-modal="true"
            aria-label="Invite people to group"
            style={{
              zIndex: 135,
              maxWidth: 440,
              width: "calc(100% - 32px)",
              maxHeight: "calc(100vh - 32px)",
              overflowY: "auto",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <h3 style={{ fontSize: 18, margin: 0 }}>Invite to {currentChat.nick || currentChat.n}</h3>
              <button
                type="button"
                className="ibtn"
                aria-label="Close invite dialog"
                disabled={groupInviteCreating}
                onClick={() => setGroupInviteModalOpen(false)}
              >
                ✕
              </button>
            </div>
            <p className="pgs" style={{ margin: "10px 0 14px" }}>
              Share this link with people you want to invite. Anyone with the link can join until it expires.
            </p>
            {groupInviteCreating ? (
              <p className="pgs" role="status">Creating a secure invite link…</p>
            ) : groupInviteLink?.conversationId === currentChat.conversationId ? (
              <>
                <input
                  className="dgi"
                  readOnly
                  value={groupInviteLink.url}
                  onFocus={(event) => event.currentTarget.select()}
                  aria-label="Group invite link"
                />
                <p className="pgs" style={{ margin: "8px 0 0", fontSize: 12 }}>
                  Expires {new Date(groupInviteLink.expiresAt).toLocaleString()}.
                </p>
                <div className="dga">
                  <button type="button" className="btn ghost" onClick={() => void copyGroupInviteLink()}>
                    Copy link
                  </button>
                  <button type="button" className="btn" onClick={() => void shareGroupInviteLink()}>
                    Share
                  </button>
                </div>
              </>
            ) : null}
            {groupInviteCreateError && (
              <p className="inline-group-error" role="alert">{groupInviteCreateError}</p>
            )}
          </div>
        </>
      )}

      {incomingGroupInviteToken && (
        <>
          <div
            className="mib"
            style={{ zIndex: 130 }}
            onClick={() => {
              if (!incomingGroupInviteJoining) clearIncomingGroupInvite();
            }}
          />
          <div
            className="dlg glass"
            role="dialog"
            aria-modal="true"
            aria-label="Join group from invite"
            style={{
              zIndex: 135,
              maxWidth: 420,
              width: "calc(100% - 32px)",
              maxHeight: "calc(100vh - 32px)",
              overflowY: "auto",
              textAlign: "center",
            }}
          >
            {incomingGroupInviteLoading ? (
              <p className="pgs" role="status">Loading group invitation…</p>
            ) : incomingGroupInvite ? (
              <>
                <div
                  className="av"
                  style={{
                    width: 64,
                    height: 64,
                    margin: "0 auto 12px",
                    background: incomingGroupInvite.avatar ? "transparent" : "var(--acc)",
                  }}
                >
                  {incomingGroupInvite.avatar ? (
                    <img
                      className="nav-profile-photo"
                      src={getSafeAvatar(incomingGroupInvite.avatar, incomingGroupInvite.name)}
                      alt=""
                    />
                  ) : incomingGroupInvite.name[0]?.toUpperCase() || "G"}
                </div>
                <h3 style={{ fontSize: 20, margin: "0 0 6px" }}>Join {incomingGroupInvite.name}</h3>
                <p className="pgs" style={{ margin: "0 0 10px" }}>
                  {incomingGroupInvite.memberCount} participant{incomingGroupInvite.memberCount === 1 ? "" : "s"}
                </p>
                {incomingGroupInvite.description && (
                  <p className="pgs" style={{ margin: "0 0 10px" }}>{incomingGroupInvite.description}</p>
                )}
                <p className="pgs" style={{ margin: "0 0 14px", fontSize: 12 }}>
                  This invitation expires {new Date(incomingGroupInvite.expiresAt).toLocaleString()}.
                </p>
              </>
            ) : (
              <h3 style={{ fontSize: 18, margin: "0 0 12px" }}>Group invitation unavailable</h3>
            )}
            {incomingGroupInviteError && (
              <p className="inline-group-error" role="alert">{incomingGroupInviteError}</p>
            )}
            <div className="dga" style={{ justifyContent: "center" }}>
              <button
                type="button"
                className="btn ghost"
                disabled={incomingGroupInviteJoining}
                onClick={clearIncomingGroupInvite}
              >
                Not now
              </button>
              {incomingGroupInvite && (
                <button
                  type="button"
                  className="btn"
                  disabled={incomingGroupInviteJoining || !currentUserId}
                  onClick={() => void joinGroupFromInvite()}
                >
                  {incomingGroupInviteJoining ? "Joining…" : !currentUserId ? "Sign in to join" : "Join group"}
                </button>
              )}
            </div>
          </div>
        </>
      )}

      {scheduleMessageChatId !== null && (
        <>
          <div
            className="mib"
            style={{ zIndex: 130 }}
            onClick={() => {
              if (!scheduleMessagePending) closeScheduleMessageModal();
            }}
          />
          <div
            className="dlg glass"
            role="dialog"
            aria-modal="true"
            aria-label="Schedule Message"
            style={{ zIndex: 135, maxWidth: 440, width: "calc(100% - 32px)" }}
          >
            <h3 style={{ fontSize: 18, marginBottom: 6 }}>Schedule Message</h3>
            <p className="pgs" style={{ margin: "0 0 12px" }}>
              Schedule a message for {
                chats.find((chat) => chat.id === scheduleMessageChatId)?.nick ||
                chats.find((chat) => chat.id === scheduleMessageChatId)?.n ||
                "this conversation"
              }.
            </p>
            <textarea
              className="dgi"
              value={scheduleMessageText}
              onChange={(event) => setScheduleMessageText(event.target.value)}
              placeholder="Enter message to send..."
              maxLength={4000}
              rows={4}
              autoFocus
              style={{ width: "100%", minHeight: 96, resize: "vertical", font: "inherit" }}
            />
            <div className="dgo" style={{ marginTop: 12 }}>
              {SCHEDULE_TIME_OPTIONS.map((option) => (
                <button
                  type="button"
                  key={option}
                  className="li"
                  aria-pressed={scheduleTimeChoice === option}
                  onClick={() => setScheduleTimeChoice(option)}
                  style={{
                    borderColor: scheduleTimeChoice === option ? "var(--acc)" : undefined,
                    background: scheduleTimeChoice === option
                      ? "color-mix(in srgb, var(--acc) 16%, transparent)"
                      : undefined,
                  }}
                >
                  {option}
                </button>
              ))}
            </div>
            <p className="pgs" style={{ margin: "10px 0 0", fontSize: 12 }}>
              Once scheduled, delivery runs on the server—even if you close the app or go offline. You need to be online to create the schedule.
            </p>
            <div className="dga">
              <button
                type="button"
                className="btn ghost"
                disabled={scheduleMessagePending}
                onClick={closeScheduleMessageModal}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn"
                disabled={scheduleMessagePending || !scheduleMessageText.trim() || isOffline}
                onClick={() => void handleScheduleMessage()}
              >
                {scheduleMessagePending ? "Scheduling..." : "Schedule"}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ===== Dedicated Edit Username Modal with Realtime Auto-Check ===== */}
      {editUsernameModalOpen && (
        <>
          <div className="mib" style={{ zIndex: 130 }} onClick={() => setEditUsernameModalOpen(false)} />
          <div className="dlg glass" role="dialog" aria-label="Change Username" style={{ zIndex: 135, maxWidth: 400 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <h3 style={{ fontSize: 18, margin: 0 }}>Change Username</h3>
              <button
                className="ibtn"
                onClick={() => setEditUsernameModalOpen(false)}
                style={{ fontSize: 13 }}
                aria-label="Close"
              >
                ✕
              </button>
            </div>
            <p className="pgs" style={{ margin: "0 0 14px", fontSize: 13 }}>
              Choose a unique username handle for your ConnectSphere profile.
            </p>

            <div style={{ position: "relative", marginBottom: 8 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  background: "rgba(255, 255, 255, 0.05)",
                  border: `1.5px solid ${
                    usernameCheckStatus === "available"
                      ? "var(--acc)"
                      : usernameCheckStatus === "unavailable"
                      ? "#ef4444"
                      : "var(--line)"
                  }`,
                  borderRadius: 12,
                  padding: "0 12px",
                  transition: "border-color 0.2s",
                }}
              >
                <span style={{ fontSize: 16, fontWeight: 700, color: "var(--mut)", userSelect: "none" }}>@</span>
                <input
                  autoFocus
                  style={{
                    flex: 1,
                    background: "transparent",
                    border: "none",
                    outline: "none",
                    padding: "10px 8px",
                    color: "var(--tx)",
                    fontSize: 15,
                    fontWeight: 600,
                  }}
                  value={newUsernameInput}
                  onChange={(e) => setNewUsernameInput(e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, ""))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && usernameCheckStatus === "available") {
                      handleSaveUsername();
                    }
                  }}
                  placeholder="new_username"
                />
                {usernameCheckStatus === "checking" && (
                  <span style={{ fontSize: 14, color: "var(--mut)" }}>⟳</span>
                )}
                {usernameCheckStatus === "available" && (
                  <span style={{ color: "var(--acc)", fontWeight: 700, fontSize: 16 }}>✓</span>
                )}
                {usernameCheckStatus === "unavailable" && (
                  <span style={{ color: "#ef4444", fontWeight: 700, fontSize: 16 }}>✕</span>
                )}
              </div>
            </div>

            {/* Live Auto-Check Status Indicator */}
            <div style={{ minHeight: 22, marginBottom: 16 }}>
              {usernameCheckStatus === "checking" && (
                <small style={{ color: "var(--mut)", display: "flex", alignItems: "center", gap: 5, fontSize: 12 }}>
                  <span>⟳</span> Checking availability…
                </small>
              )}
              {usernameCheckStatus === "available" && (
                <small style={{ color: "var(--acc)", fontWeight: 600, display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                  <span>✓</span> {usernameCheckMessage}
                </small>
              )}
              {usernameCheckStatus === "unavailable" && (
                <small style={{ color: "#ef4444", fontWeight: 600, display: "flex", alignItems: "center", gap: 4, fontSize: 12 }}>
                  <span>✕</span> {usernameCheckMessage}
                </small>
              )}
              {usernameCheckStatus === "idle" && (
                <small style={{ color: "var(--mut)", fontSize: 12 }}>
                  Usernames can contain letters, numbers, underscores and dots.
                </small>
              )}
            </div>

            <div className="dga" style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button className="btn ghost" onClick={() => setEditUsernameModalOpen(false)}>
                Cancel
              </button>
              <button
                className="btn pri"
                disabled={usernameCheckStatus !== "available" || !newUsernameInput.trim()}
                onClick={handleSaveUsername}
                style={{
                  opacity: usernameCheckStatus !== "available" || !newUsernameInput.trim() ? 0.5 : 1,
                  cursor: usernameCheckStatus !== "available" || !newUsernameInput.trim() ? "not-allowed" : "pointer",
                }}
              >
                Save Username
              </button>
            </div>
          </div>
        </>
      )}

      {/* ===== Incoming Voice / Video Call Modal ===== */}
      {incomingCall && (
        <div className="call-overlay incoming-call-overlay">
          <section
            className="incoming-call-screen"
            role="dialog"
            aria-modal="true"
            aria-live="assertive"
            aria-label={`Incoming ${incomingCall.type} call from ${incomingCall.callerName}`}
          >
            <span className="incoming-call-label">
              Incoming {incomingCall.type} call
            </span>
            <div className="incoming-call-avatar-ring" aria-hidden="true">
              <div className="incoming-call-avatar">
                {incomingCall.callerName.trim().charAt(0).toUpperCase() || "?"}
              </div>
            </div>
            <div className="incoming-call-copy">
              <h2>{incomingCall.callerName}</h2>
              <p>ConnectSphere {incomingCall.type} call</p>
            </div>
            <div className="incoming-call-primary-actions">
              <button
                type="button"
                className="incoming-call-action"
                onClick={handleDeclineIncomingCall}
                aria-label="Decline call"
                title="Decline"
              >
                <span className="incoming-call-action-icon decline">
                  <PhoneOff size={23} />
                </span>
                <span>Decline</span>
              </button>
              <button
                type="button"
                className="incoming-call-action"
                onClick={handleAcceptIncomingCall}
                aria-label="Accept call"
                title="Accept"
              >
                <span className="incoming-call-action-icon accept">
                  {incomingCall.type === "video" ? <Video size={23} /> : <Phone size={23} />}
                </span>
                <span>Accept</span>
              </button>
            </div>
            <div className="incoming-call-secondary-actions">
              <button type="button" onClick={handleMessageIncomingCaller}>
                <MessageCircle size={15} />
                <span>Message</span>
              </button>
              <button type="button" onClick={handleRemindMe}>
                <Clock3 size={15} />
                <span>Remind me</span>
              </button>
              <button
                type="button"
                onClick={() => setDialogState({
                  open: true,
                  title: "Send a quick reply",
                  description: "Your reply will be sent when you confirm.",
                  inputPlaceholder: "Write a message",
                  okLabel: "Send reply",
                  onOk: (text) => {
                    if (text.trim()) handleQuickReplyToIncomingCaller(text.trim());
                  },
                })}
              >
                <Send size={15} />
                <span>Custom reply</span>
              </button>
            </div>
            <div className="incoming-call-quick-replies" aria-label="Quick replies">
              {["Can't talk now", "I'll call you back", "Call me later"].map((reply) => (
                <button
                  key={reply}
                  type="button"
                  onClick={() => handleQuickReplyToIncomingCaller(reply)}
                >
                  {reply}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {activeCall?.resumePending && (
        <div className="call-resume-overlay" role="status" aria-live="polite">
          <div className="call-resume-card">
            <span className="call-resume-spinner" aria-hidden="true" />
            <strong>Reconnecting call</strong>
            <span>Rejoining {activeCall.name}...</span>
          </div>
        </div>
      )}

      {activeCall && !activeCall.resumePending && (
        <React.Suspense fallback={null}>
          <CallModal
            isOpen
            callId={activeCall.callId}
            currentUserId={currentUserId ?? ""}
            isInitiator={activeCall.isInitiator}
            isAccepted={activeCall.status === "connected"}
            initialDuration={activeCall.duration}
            onHangup={() => endActiveCall(false)}
            peerName={activeCall.name}
            peerAvatar={activeCall.peerAvatar}
            isVideo={activeCall.type === "video"}
            participants={callParticipants}
            availableContacts={platformUsers
              .filter((user): user is PlatformUser & { id: string } =>
                Boolean(
                  user.id &&
                  user.id !== currentUserId &&
                  (isConnectedWith(user.displayName) || isConnectedWith(user.username))
                )
              )
              .map((user): Conversation => ({
                id: user.id,
                type: "direct",
                name: user.displayName,
                avatar: user.avatar || "",
                peerUserId: user.id,
                peerUsername: user.username,
                isOnline: isContactOnline(user.username) || isContactOnline(user.displayName),
                unreadCount: 0,
              }))}
          />
        </React.Suspense>
      )}

      {/* ===== Create Dynamic Custom Poll Modal ===== */}
      {createPollModalOpen && (
        <div className="modal-backdrop" onClick={() => setCreatePollModalOpen(false)}>
          <div
            className="create-poll-card glass"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-poll-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
              <h2 id="create-poll-title" style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>📊 Create a Poll</h2>
              <button
                type="button"
                className="ibtn"
                style={{ width: 32, height: 32 }}
                onClick={() => setCreatePollModalOpen(false)}
                aria-label="Close poll creator"
              >
                ✕
              </button>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: 12, fontWeight: 600, color: "var(--mut)", display: "block", marginBottom: 6 }}>
                Poll Question
              </label>
              <input
                type="text"
                placeholder="Ask something... (e.g. Lunch plan?)"
                maxLength={500}
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                style={{
                  width: "100%",
                  background: "rgba(0,0,0,0.25)",
                  border: "1px solid var(--line)",
                  borderRadius: 14,
                  padding: "10px 14px",
                  color: "var(--tx)",
                  fontSize: 14,
                  outline: "none",
                }}
              />
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: 12, fontWeight: 600, color: "var(--mut)", display: "block", marginBottom: 6 }}>
                Options ({pollOptions.length}/6)
              </label>
              {pollOptions.map((opt, idx) => (
                <div key={idx} className="poll-option-row">
                  <input
                    type="text"
                    placeholder={`Option ${idx + 1}`}
                    maxLength={200}
                    value={opt}
                    onChange={(e) => {
                      const next = [...pollOptions];
                      next[idx] = e.target.value;
                      setPollOptions(next);
                    }}
                  />
                  {pollOptions.length > 2 && (
                    <button
                      type="button"
                      className="poll-del-btn"
                      onClick={() => setPollOptions((prev) => prev.filter((_, i) => i !== idx))}
                      title="Remove option"
                    >
                      ✕
                    </button>
                  )}
                </div>
              ))}

              {pollOptions.length < 6 && (
                <button
                  type="button"
                  className="btn ghost"
                  style={{ width: "100%", marginTop: 4, padding: "8px", fontSize: 13 }}
                  onClick={() => setPollOptions((prev) => [...prev, ""])}
                >
                  + Add Option
                </button>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
              <span style={{ fontSize: 13, fontWeight: 500 }}>Allow multiple answers</span>
              <button
                type="button"
                className={`sw2 ${pollAllowMultiple ? "on" : ""}`}
                onClick={() => setPollAllowMultiple((prev) => !prev)}
              />
            </div>

            <button
              type="button"
              className="btn pri"
              style={{ width: "100%", padding: "12px", fontSize: 14 }}
              onClick={() => {
                if (!pollQuestion.trim()) {
                  showToast("Please enter a question");
                  return;
                }
                const validOptions = pollOptions.filter((o) => o.trim().length > 0);
                if (validOptions.length < 2) {
                  showToast("Please add at least 2 options");
                  return;
                }

                const newPollMsg: ChatMessage = {
                  id: createUuid(),
                  type: "poll",
                  ...(currentUserId ? { senderId: currentUserId } : {}),
                  senderName: userProfile.name,
                  senderAvatar: userProfile.avatar || userProfile.name[0] || "",
                  text: pollQuestion.trim(),
                  time: getNow(),
                  pollData: {
                    question: pollQuestion.trim(),
                    multiple: pollAllowMultiple,
                    options: validOptions.map((optText, i) => ({
                      id: `opt_${i}`,
                      text: optText.trim(),
                      votes: [],
                    })),
                  },
                };

                void handleSendMessage({
                  ...newPollMsg,
                  afterSend: () => setCreatePollModalOpen(false),
                });
              }}
            >
              Post Poll
            </button>
          </div>
        </div>
      )}

      {/* ===== Dedicated Individual Chat Lock PIN Modal ===== */}
      {chatLockModal && (
        <div className="lock-screen" style={{ zIndex: 120 }}>
          <div className="lock-card glass" aria-busy={chatLockVerifying}>
            <div
              className="av pulse-ring"
              style={{
                width: 68,
                height: 68,
                fontSize: 28,
                margin: "0 auto 12px",
                background: "linear-gradient(135deg, #12a67a, #5b6cf0)",
              }}
            >
              🔒
            </div>
            <h2 style={{ fontSize: 22, fontWeight: 700 }}>
              Unlock {chatLockModal.chatName}
            </h2>
            <p style={{ color: "var(--mut)", marginTop: 4, fontSize: 13 }}>
              Enter your 4-digit PIN to access this private chat
            </p>

            <div className="pin-dots" style={{ margin: "18px 0" }}>
              {[0, 1, 2, 3].map((idx) => (
                <span
                  key={idx}
                  className={`pin-dot ${idx < chatLockPin.length ? "filled" : ""}`}
                  style={{
                    borderColor: chatLockError ? "#ef5a5a" : undefined,
                    background: chatLockError ? "#ef5a5a" : undefined,
                  }}
                />
              ))}
            </div>

            {chatLockVerifying ? (
              <p className="pin-feedback" role="status">Checking PIN…</p>
            ) : chatLockError ? (
              <p className="pin-feedback error" role="alert">{chatLockError}</p>
            ) : null}

            <div className="dpg" style={{ maxWidth: 260, margin: "0 auto" }}>
              {"123456789".split("").map((digit) => (
                <button
                  key={digit}
                  type="button"
                  disabled={chatLockVerifying}
                  onClick={() => handleChatLockPinDigit(digit)}
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                disabled={chatLockVerifying}
                onClick={() => {
                  setChatLockModal(null);
                  setChatLockPin("");
                  setChatLockError(null);
                }}
                style={{ fontSize: 13 }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={chatLockVerifying}
                onClick={() => handleChatLockPinDigit("0")}
              >
                0
              </button>
              <button
                type="button"
                disabled={chatLockVerifying}
                onClick={() => {
                  triggerHaptic(10);
                  setChatLockPin((prev) => prev.slice(0, -1));
                  setChatLockError(null);
                }}
              >
                ⌫
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== Fullscreen App Lock Screen ===== */}
      {isAppLocked && (
        <div className="lock-screen">
          <div className="lock-card glass">
            <div className="logo" style={{ margin: "0 auto 14px", width: 56, height: 56, padding: 6 }}>
              <img src="/icon.svg" alt="ConnectSphere" />
            </div>
            <h2 style={{ fontSize: 24, fontWeight: 700 }}>ConnectSphere Locked</h2>
            <p style={{ color: "var(--mut)", marginTop: 4 }}>
              Enter your 4-digit PIN to unlock
            </p>

            <div className="pin-dots">
              {[0, 1, 2, 3].map((idx) => (
                <span
                  key={idx}
                  className={`pin-dot ${idx < pinEntry.length ? "filled" : ""}`}
                  style={{ borderColor: pinError ? "#ef5a5a" : undefined }}
                />
              ))}
            </div>

            <div className="dpg" style={{ maxWidth: 260, margin: "0 auto" }}>
              {"123456789".split("").map((digit) => (
                <button key={digit} onClick={() => handlePinDigit(digit)}>
                  {digit}
                </button>
              ))}
              <button
                onClick={() => {
                  setPinEntry("");
                  setPinError(false);
                }}
              >
                C
              </button>
              <button onClick={() => handlePinDigit("0")}>0</button>
              <button onClick={() => setPinEntry((prev) => prev.slice(0, -1))}>
                ⌫
              </button>
            </div>
          </div>
        </div>
      )}

      {documentPreview && (
        <React.Suspense
          fallback={
            <div
              role="status"
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 220,
                display: "grid",
                placeItems: "center",
                background: "var(--bg)",
                color: "var(--fg)",
              }}
            >
              Opening PDF viewer…
            </div>
          }
        >
          <DocumentViewer
            conversationId={documentPreview.conversationId}
            attachmentId={documentPreview.attachmentId}
            url={documentPreview.url}
            fileName={documentPreview.fileName}
            currentUserId={currentUserId}
            onClose={() => setDocumentPreview(null)}
          />
        </React.Suspense>
      )}

      {/* ===== High-Definition Lightbox Image Modal ===== */}
      {lightboxImg && (() => {
        const imgUrl = typeof lightboxImg === "string" ? lightboxImg : lightboxImg.url;
        const imgName = (typeof lightboxImg === "object" && lightboxImg?.name) || "photo-attachment";
        return (
          <div
            className="media-lightbox-overlay"
            onClick={() => setLightboxImg(null)}
            role="dialog"
            aria-modal="true"
            aria-label="Image Preview"
          >
            {/* Header Controls */}
            <div className="media-lightbox-header" onClick={(e) => e.stopPropagation()}>
              <div className="media-lightbox-title">
                <span className="media-lightbox-icon">🖼️</span>
                <span className="media-lightbox-filename">{imgName}</span>
              </div>
              <div className="media-lightbox-actions">
                <a
                  href={imgUrl}
                  download={imgName}
                  className="media-lightbox-btn"
                  title="Download full image"
                  aria-label="Download full image"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" width="18" height="18">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                </a>
                <button
                  type="button"
                  className="media-lightbox-btn media-lightbox-close"
                  onClick={() => setLightboxImg(null)}
                  title="Close (Esc)"
                  aria-label="Close"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" width="20" height="20">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Image Content */}
            <div className="media-lightbox-body" onClick={(e) => e.stopPropagation()}>
              <img
                src={imgUrl}
                alt={imgName}
                className="media-lightbox-img"
              />
            </div>
          </div>
        );
      })()}

      {/* ===== QR Code Modal Sheet ===== */}
      {qrModalOpen && (
        <React.Suspense fallback={null}>
          <QrModal
            isOpen
            onClose={() => setQrModalOpen(false)}
            currentUser={{
              id: currentUserId || userProfile.user.replace(/^@/, "").toLowerCase(),
              username: userProfile.user.replace(/^@/, "").toLowerCase(),
              displayName: userProfile.name,
              avatar: userProfile.avatar || userProfile.name[0] || "U",
              email: userProfile.email,
            }}
            onScannedUser={async (username) => {
              if (normalizeConnectionIdentity(username) === normalizeConnectionIdentity(userProfile.user)) {
                throw new Error("You scanned your own profile QR code.");
              }
              const result = await handleSendConnectionRequest(username);
              if (result === "connected") return `Already connected with @${username}.`;
              if (result === "requested") return `Connection request sent to @${username}.`;
              throw new Error(`Could not send a connection request to @${username}.`);
            }}
          />
        </React.Suspense>
      )}

      {/* ===== Create New Story Modal Sheet ===== */}
      {newStoryModalOpen && (
        <React.Suspense fallback={null}>
          <StoryEditor
            userId={currentUserId}
            onClose={() => setNewStoryModalOpen(false)}
            onPublish={publishStorySlides}
            onToast={showToast}
          />
        </React.Suspense>
      )}
      {/* ===== Instagram-Style Story Activity & Viewers Sheet ===== */}
      {storyActivityModalOpen && activeStoryViewer && (
        <>
          <div
            className="mib"
            style={{ zIndex: 120 }}
            onClick={() => {
              setStoryActivityModalOpen(false);
              setActiveStoryViewer((prev) => (prev ? { ...prev, paused: false } : null));
            }}
          />
          <aside
            className="sheet glass"
            role="dialog"
            aria-label="Story Activity"
            style={{ zIndex: 125, maxWidth: 420 }}
          >
            {(() => {
              const currentActiveSlide = stories[activeStoryViewer.userIndex]?.sl[activeStoryViewer.slideIndex];
              const rawViewers = currentActiveSlide?.viewers || [];
              // Deduplicate viewers by user name: 1 user = 1 viewer row with latest reaction
              const uniqueViewers = Array.from(
                new Map(rawViewers.map((v) => [v.name.trim().toLowerCase(), v])).values()
              );

              return (
                <>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                    <div>
                      <h3 style={{ fontSize: 18, margin: 0 }}>Story Activity</h3>
                      <small style={{ color: "var(--mut)" }}>
                        {uniqueViewers.length} {uniqueViewers.length === 1 ? "Viewer" : "Viewers"} · Reactions & Replies
                      </small>
                    </div>
                    <button
                      className="ibtn"
                      onClick={() => {
                        setStoryActivityModalOpen(false);
                        setActiveStoryViewer((prev) => (prev ? { ...prev, paused: false } : null));
                      }}
                      aria-label="Close"
                    >
                      ✕
                    </button>
                  </div>

                  {uniqueViewers.length === 0 ? (
                    <div style={{ textAlign: "center", padding: "26px 12px", color: "var(--mut)" }}>
                      <div style={{ fontSize: 32, marginBottom: 8 }}>👁️</div>
                      <p style={{ fontSize: 15, fontWeight: 600, color: "var(--tx)", marginBottom: 4 }}>No views yet</p>
                      <small>When your connections view this story, their reactions and replies will appear here.</small>
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: "50vh", overflowY: "auto" }}>
                      {uniqueViewers.map((viewer, i) => (
                        <div key={i} className="story-act-item">
                          {(() => {
                            const actAvatar = viewer.avatar || platformUsers.find((p) => (viewer.id && p.id === viewer.id) || normalizeStoryOwner(p.username) === normalizeStoryOwner(viewer.username))?.avatar || chats.find((c) => (viewer.id && c.peerUserId === viewer.id) || c.n.toLowerCase() === viewer.name.toLowerCase())?.avatar;
                            return (
                              <div
                                className="av"
                                style={{
                                  background: actAvatar ? "transparent" : (viewer.avatarGradient || GRADIENTS[i % 4]),
                                  width: 40,
                                  height: 40,
                                  fontSize: 15,
                                  overflow: "hidden",
                                  flexShrink: 0,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                }}
                              >
                                {actAvatar ? (
                                  <img className="nav-profile-photo" src={getSafeAvatar(actAvatar, viewer.name)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                ) : (
                                  viewer.name[0]?.toUpperCase()
                                )}
                              </div>
                            );
                          })()}

                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                              <b>{viewer.name}</b>
                              <small style={{ color: "var(--mut)" }}>{viewer.time}</small>
                            </div>

                            {/* Reaction Badge */}
                            {viewer.reaction && (
                              <div style={{ marginTop: 4 }}>
                                <span className="story-act-reaction">
                                  <span>Reacted:</span>
                                  <span style={{ fontSize: 16 }}>{viewer.reaction}</span>
                                </span>
                              </div>
                            )}

                            {/* Text Reply */}
                            {viewer.replyText && (
                              <div className="story-act-bubble">
                                💬 "{viewer.replyText}"
                              </div>
                            )}
                          </div>

                          <button
                            className="btn ghost"
                            style={{ padding: "4px 8px", fontSize: 12 }}
                            onClick={() => {
                              setStoryActivityModalOpen(false);
                              setActiveStoryViewer(null);
                              const targetChat = chats.find((c) => c.n.toLowerCase().includes(viewer.name.toLowerCase()));
                              if (targetChat) {
                                setCurrentChatId(targetChat.id);
                                setActiveTab("chats");
                                setMobileChatOpen(true);
                              } else {
                                showToast(`Opened chat with ${viewer.name}`);
                              }
                            }}
                          >
                            Chat
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <button
                    className="btn bad"
                    style={{
                      width: "100%",
                      marginTop: 16,
                      padding: "10px 16px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 8,
                      fontSize: 14,
                      fontWeight: 600,
                      borderRadius: 14,
                    }}
                    onClick={() => {
                      setStoryActivityModalOpen(false);
                      setDialogState({
                        open: true,
                        title: "Delete Story?",
                        description: "Are you sure you want to delete this story? This action cannot be undone.",
                        okLabel: "Delete",
                        isDanger: true,
                        onOk: () => handleDeleteCurrentStorySlide(),
                      });
                    }}
                  >
                    <Trash2 size={16} /> Delete Story
                  </button>
                </>
              );
            })()}
          </aside>
        </>
      )}

      {/* ===== Message Reactions Details Modal (Instagram / WhatsApp Style) ===== */}
      {msgReactionsModal && (
        <>
          <div className="mib" style={{ zIndex: 120 }} onClick={() => setMsgReactionsModal(null)} />
          <aside className="sheet glass" role="dialog" aria-label="Message Reactions" style={{ zIndex: 125, maxWidth: 380 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <h3 style={{ fontSize: 18, margin: 0 }}>Reactions</h3>
              <button className="ibtn" onClick={() => setMsgReactionsModal(null)} aria-label="Close">
                ✕
              </button>
            </div>

            {(() => {
              const rxEntries = Object.entries(msgReactionsModal.reactions || {});
              const allEmojis = rxEntries.map(([_, em]) => em);
              const uniqueEm = [...new Set(allEmojis)];

              const filteredEntries =
                msgReactionsFilter === "all"
                  ? rxEntries
                  : rxEntries.filter(([_, em]) => em === msgReactionsFilter);

              return (
                <>
                  {/* Emoji Filter Tabs */}
                  <div className="rx-detail-tabs">
                    <button
                      className={`rx-detail-tab ${msgReactionsFilter === "all" ? "active" : ""}`}
                      onClick={() => setMsgReactionsFilter("all")}
                    >
                      All ({rxEntries.length})
                    </button>
                    {uniqueEm.map((em) => {
                      const count = allEmojis.filter((e) => e === em).length;
                      return (
                        <button
                          key={em}
                          className={`rx-detail-tab ${msgReactionsFilter === em ? "active" : ""}`}
                          onClick={() => setMsgReactionsFilter(em)}
                        >
                          <span>{em}</span>
                          <span>{count}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* List of Reacted Users */}
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: "50vh", overflowY: "auto" }}>
                    {filteredEntries.map(([userKey, emoji], i) => {
                      const profile = resolveReactionProfile(userKey);
                      const isMe = profile.isCurrentUser;
                      return (
                        <div
                          key={i}
                          className="rx-detail-row"
                          style={{ cursor: isMe ? "pointer" : "default" }}
                          onClick={() => {
                            if (isMe) {
                              const msgIndex = currentChat.msgs.findIndex((m) => m.id === msgReactionsModal.id);
                              if (msgIndex !== -1) {
                                handleToggleReaction(msgIndex, emoji);
                              }
                              setMsgReactionsModal(null);
                              showToast("Reaction removed");
                            }
                          }}
                        >
                          <div className="av" style={{ background: GRADIENTS[i % 4], width: 36, height: 36, fontSize: 14 }}>
                            <img className="nav-profile-photo" src={profile.avatar} alt="" />
                          </div>
                          <div style={{ flex: 1 }}>
                            <b style={{ display: "block", fontSize: 14 }}>{profile.name}</b>
                            {isMe && <small style={{ color: "var(--mut)", fontSize: 11 }}>Tap to remove</small>}
                          </div>
                          <span style={{ fontSize: 22 }}>{emoji}</span>
                        </div>
                      );
                    })}
                  </div>
                </>
              );
            })()}
          </aside>
        </>
      )}

      {/* ===== Full-Screen Interactive Story Viewer ===== */}
      <audio
        ref={storyAudioRef}
        style={{ display: "none" }}
        preload="auto"
        onLoadedMetadata={(event) => {
          const music = activeStorySlide?.music;
          if (!activeStoryViewer || !music || !activeStorySlide) return;
          try {
            event.currentTarget.currentTime = music.startSeconds ?? 0;
            storyAudioSlideIdRef.current = activeStorySlide.id;
          } catch {}
        }}
        onCanPlay={(event) => {
          if (!activeStoryViewer || activeStoryViewer.paused || storyMuted || !activeStorySlide?.music) return;
          void event.currentTarget.play().catch(() => {});
        }}
        onTimeUpdate={(event) => {
          const music = activeStorySlide?.music;
          if (!music) return;
          const start = music.startSeconds ?? 0;
          const end = start + (music.durationSeconds ?? 5);
          if (event.currentTarget.currentTime >= end || event.currentTarget.currentTime < start) {
            event.currentTarget.currentTime = start;
          }
        }}
      />
      {activeStoryViewer && (
        <div
          className="sv"
          role="dialog"
          aria-label="Story viewer"
          onPointerDown={() => {
            setActiveStoryViewer((prev) => (prev ? { ...prev, paused: true } : null));
            if (storyVideoRef.current) storyVideoRef.current.pause();
          }}
          onPointerUp={() => {
            setActiveStoryViewer((prev) => (prev ? { ...prev, paused: false } : null));
            if (storyVideoRef.current) storyVideoRef.current.play().catch(() => {});
          }}
          onPointerCancel={() => {
            setActiveStoryViewer((prev) => (prev ? { ...prev, paused: false } : null));
            if (storyVideoRef.current) storyVideoRef.current.play().catch(() => {});
          }}
        >
          <div className="svc">
            {/* Story slide container */}
            {(() => {
              const u = stories[activeStoryViewer.userIndex];
              const s = u?.sl[activeStoryViewer.slideIndex];
              if (!u || !s) return null;
              const storyCrop = normalizeStoryCrop(s.crop);
              const storySlideKey = `${activeStoryViewer.userIndex}:${activeStoryViewer.slideIndex}:${s.id ?? ""}`;
              const videoSource = getStoryPlaybackUrl(s, storyPlaybackUrls);

              return (
                <>
                  <div
                    key={storySlideKey}
                    className="sbody"
                    style={{
                      background: s.video ? "#000" : STORY_BGS[s.bg],
                    }}
                  >
                    {s.img && (
                      <img
                        className="story-slide-image"
                        src={s.img}
                        alt=""
                        loading="eager"
                        decoding="sync"
                        style={{
                          objectPosition: `${storyCrop.x}% ${storyCrop.y}%`,
                          transform: `scale(${storyCrop.zoom}) translateZ(0)`,
                          filter: getStoryPhotoFilter(s.filter, s.adjustments),
                        }}
                      />
                    )}
                    {s.video && (
                      <video
                        ref={storyVideoRef}
                        src={videoSource}
                        preload="auto"
                        autoPlay
                        playsInline
                        muted={storyMuted}
                        onLoadStart={() => {
                          setStoryVideoReadyKey((current) => current === storySlideKey ? null : current);
                          setStoryVideoFailedKey((current) => current === storySlideKey ? null : current);
                        }}
                        onCanPlay={() => setStoryVideoReadyKey(storySlideKey)}
                        onPlaying={() => {
                          storyVideoStartedRef.current = storySlideKey;
                          setStoryVideoReadyKey(storySlideKey);
                        }}
                        onWaiting={() => {
                          setStoryVideoReadyKey((current) => current === storySlideKey ? null : current);
                        }}
                        onError={() => {
                          setStoryVideoReadyKey((current) => current === storySlideKey ? null : current);
                          const failedSlideId = s.id;
                          if (failedSlideId && storyPlaybackUrls[failedSlideId]) {
                            setStoryPlaybackUrls((previous) => {
                              const next = { ...previous };
                              delete next[failedSlideId];
                              return next;
                            });
                            return;
                          }
                          setStoryVideoFailedKey(storySlideKey);
                        }}
                        onTimeUpdate={(event) => {
                          if (storyVideoStartedRef.current !== storySlideKey) return;
                          const video = event.currentTarget;
                          const fallbackDuration = typeof s.videoDurationSeconds === "number" &&
                            Number.isFinite(s.videoDurationSeconds) &&
                            s.videoDurationSeconds > 0
                            ? s.videoDurationSeconds
                            : 60;
                          const reportedDuration = Number.isFinite(video.duration) && video.duration > 0
                            ? video.duration
                            : fallbackDuration;
                          const duration = Math.max(0.001, Math.min(reportedDuration, 60));
                          const progress = Math.min(100, (video.currentTime / duration) * 100);
                          setActiveStoryViewer((prev) => (
                            prev &&
                            !prev.paused &&
                            prev.userIndex === activeStoryViewer.userIndex &&
                            prev.slideIndex === activeStoryViewer.slideIndex
                              ? { ...prev, progress }
                              : prev
                          ));
                          if (video.currentTime >= duration) {
                            video.pause();
                            advanceStoryVideo();
                          }
                        }}
                        onEnded={advanceStoryVideo}
                        style={{
                          objectPosition: `${storyCrop.x}% ${storyCrop.y}%`,
                          transform: `scale(${storyCrop.zoom}) translateZ(0)`,
                          filter: getStoryPhotoFilter(s.filter, s.adjustments),
                        }}
                      />
                    )}
                    {s.video && storyVideoReadyKey !== storySlideKey && (
                      <div className="story-media-loader" role="status" aria-live="polite">
                        {storyVideoFailedKey === storySlideKey ? (
                          <span className="story-media-error">Could not load this story</span>
                        ) : (
                          <>
                            <span className="story-loading-spinner" aria-hidden="true" />
                            <span>Loading story</span>
                          </>
                        )}
                      </div>
                    )}
                    {s.drawing && (
                      <img
                        className="story-slide-drawing"
                        src={s.drawing}
                        alt=""
                        draggable={false}
                        style={{
                          position: "absolute",
                          inset: 0,
                          width: "100%",
                          height: "100%",
                          objectFit: "contain",
                          pointerEvents: "none",
                          zIndex: 2,
                        }}
                      />
                    )}
                    {s.music && (
                      <div className={`story-music-tag ${s.music.stickerStyle || "cover"}`}>
                        {s.music.stickerStyle === "minimal" ? (
                          <>
                            <span className="eq">ılı</span> 🎵 {s.music.title}
                          </>
                        ) : s.music.stickerStyle === "compact" ? (
                          <>
                            <span className="eq">ılı</span> 🎵 {s.music.title} · {s.music.artist}
                          </>
                        ) : (
                          <>
                            {s.music.coverArt && (
                              <img
                                src={s.music.coverArt}
                                alt=""
                                className="story-music-tag-cover"
                              />
                            )}
                            <div className="story-music-tag-meta">
                              <span className="story-music-tag-title">{s.music.title}</span>
                              <span className="story-music-tag-artist">{s.music.artist}</span>
                            </div>
                            <span className="eq">ılı</span>
                          </>
                        )}
                      </div>
                    )}
                    {s.t && (
                      <p
                        className="story-viewer-text"
                        style={{
                          left: `${s.textPosition?.x ?? 50}%`,
                          top: `${!u.me ? Math.min(Math.max(s.textPosition?.y ?? 50, 18), 54) : Math.min(Math.max(s.textPosition?.y ?? 50, 18), 70)}%`,
                        }}
                      >
                        {s.t}
                      </p>
                    )}
                    {s.textLayers?.map((layer) => (
                      <div
                        key={layer.id}
                        style={{
                          position: "absolute",
                          left: `${layer.x}%`,
                          top: `${layer.y}%`,
                          zIndex: 2,
                          maxWidth: "90%",
                          transform: `translate(-50%, -50%) rotate(${layer.rotation}deg) scale(${layer.scale})`,
                          color: layer.color,
                          background: layer.background,
                          fontSize: layer.fontSize,
                          fontWeight: layer.bold ? 700 : 400,
                          fontStyle: layer.italic ? "italic" : "normal",
                          textAlign: layer.alignment,
                          padding: layer.background !== "transparent" ? "8px 14px" : undefined,
                          borderRadius: layer.background !== "transparent" ? 8 : undefined,
                          overflowWrap: "anywhere",
                        }}
                      >
                        {layer.text}
                      </div>
                    ))}
                    {s.stickers?.map((sticker) => (
                      <div
                        key={sticker.id}
                        style={{
                          position: "absolute",
                          left: `${sticker.x}%`,
                          top: `${sticker.y}%`,
                          zIndex: 2,
                          transform: `translate(-50%, -50%) rotate(${sticker.rotation}deg) scale(${sticker.scale})`,
                          maxWidth: "90%",
                          padding: sticker.type === "emoji" ? 0 : "8px 14px",
                          borderRadius: 99,
                          background: sticker.type === "emoji" ? "transparent" : "rgba(0, 0, 0, 0.55)",
                          color: "#fff",
                          fontSize: sticker.type === "emoji" ? 36 : 16,
                          fontWeight: 700,
                          overflowWrap: "anywhere",
                          textShadow: "0 2px 10px rgba(0, 0, 0, 0.55)",
                        }}
                      >
                        {sticker.text}
                      </div>
                    ))}
                  </div>

                  {/* Big Center Reaction Pop (Instagram Style) */}
                  {storyCenterEmoji && (
                    <div className="story-center-reaction" key={Date.now()}>
                      {storyCenterEmoji}
                    </div>
                  )}

                  {/* Floating Flying Emojis Burst (Instagram Style) */}
                  {floatingStoryEmojis.map((p) => (
                    <span
                      key={p.id}
                      className="story-floating-emoji"
                      style={{
                        left: `${p.leftPercent}%`,
                        animationDelay: `${p.delay}s`,
                        ["--x-start" as any]: `${p.xStart}px`,
                        ["--x-mid" as any]: `${p.xMid}px`,
                        ["--x-end" as any]: `${p.xEnd}px`,
                        ["--x-far" as any]: `${p.xFar}px`,
                        ["--rot-start" as any]: `${p.rotStart}deg`,
                        ["--rot-mid" as any]: `${p.rotMid}deg`,
                        ["--rot-end" as any]: `${p.rotEnd}deg`,
                        ["--rot-far" as any]: `${p.rotFar}deg`,
                      }}
                    >
                      {p.emoji}
                    </span>
                  ))}

                  {/* Left / Right Tap zones: Tap left for previous, tap right for next */}
                  <div
                    className="story-tap-zone story-tap-left"
                    onClick={handleStoryPrev}
                    aria-label="Previous slide"
                  />
                  <div
                    className="story-tap-zone story-tap-right"
                    onClick={handleStoryNext}
                    aria-label="Next slide"
                  />

                  {/* Top Scrim Gradient for Ultra-High Contrast */}
                  <div className="story-top-scrim" />

                  {/* Top Progress Bars */}
                  <div className="sbars">
                    {u.sl.map((_, barIdx) => (
                      <span key={barIdx}>
                        <i
                          style={{
                            width:
                              barIdx < activeStoryViewer.slideIndex
                                ? "100%"
                                : barIdx === activeStoryViewer.slideIndex
                                ? `${activeStoryViewer.progress}%`
                                : "0%",
                            transition:
                              barIdx === activeStoryViewer.slideIndex
                                ? "width 50ms linear"
                                : "none",
                          }}
                        />
                      </span>
                    ))}
                  </div>

                  {/* Top Header */}
                  <div className="sh">
                    {(() => {
                      const headerAvatar = u.me
                        ? (userProfile.avatar || u.avatar)
                        : (u.avatar || platformUsers.find((p) => (u.userId && p.id === u.userId) || normalizeStoryOwner(p.username) === normalizeStoryOwner(u.username))?.avatar || chats.find((c) => (u.userId && c.peerUserId === u.userId) || c.n.toLowerCase() === u.n.toLowerCase())?.avatar);

                      return (
                        <span
                          className="av"
                          style={{
                            background: headerAvatar ? "transparent" : GRADIENTS[activeStoryViewer.userIndex % 4],
                            width: 36,
                            height: 36,
                            fontSize: 14,
                            border: "2px solid rgba(255, 255, 255, 0.65)",
                            flexShrink: 0,
                            overflow: "hidden",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          {headerAvatar ? (
                            <img
                              className="nav-profile-photo"
                              src={getSafeAvatar(headerAvatar, u.n)}
                              alt={u.n}
                              style={{ width: "100%", height: "100%", objectFit: "cover" }}
                            />
                          ) : (
                            u.n[0]?.toUpperCase()
                          )}
                        </span>
                      );
                    })()}
                    <div style={{ display: "flex", flexDirection: "column", minWidth: 0, marginRight: "auto" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <b style={{ color: "#fff", fontSize: 14, fontWeight: 700, textShadow: "0 1px 4px rgba(0,0,0,0.8)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 140 }}>
                          {u.n}
                        </b>
                        <span style={{ fontSize: 11, color: "rgba(255, 255, 255, 0.75)", textShadow: "0 1px 3px rgba(0,0,0,0.8)" }}>
                          • {s.ago}
                        </span>
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      {(s.video || s.music) && (
                        <button
                          className="story-header-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setStoryMuted((m) => !m);
                          }}
                          aria-label={storyMuted ? "Unmute" : "Mute"}
                          title={storyMuted ? "Unmute audio" : "Mute audio"}
                        >
                          {storyMuted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                        </button>
                      )}
                      <button
                        className="story-header-btn"
                        onClick={handleStorySkipAll}
                        aria-label="Skip all stories from this person"
                        title="Skip all"
                      >
                        <SkipForward size={16} />
                      </button>
                      <button
                        className="story-header-btn story-close-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveStoryViewer(null);
                        }}
                        aria-label="Close story"
                        title="Close story"
                      >
                        <X size={18} />
                      </button>
                    </div>
                  </div>

                  {/* Bottom Scrim Gradient for Controls Contrast */}
                  <div className="story-bottom-scrim" />

                  {/* Bottom Controls */}
                  {u.me ? (
                    <div className="sf">
                      <button
                        className="story-footer-btn story-views-pill"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveStoryViewer((prev) => (prev ? { ...prev, paused: true } : null));
                          setStoryActivityModalOpen(true);
                        }}
                        title="View who reacted & replied"
                      >
                        <Eye size={16} style={{ flexShrink: 0 }} />
                        <span>Seen by {new Set((s.viewers || []).map((v) => v.name.trim().toLowerCase())).size}</span>
                        {s.viewers && s.viewers.length > 0 && <span style={{ fontSize: 13 }}>🔥❤️</span>}
                      </button>
                      <button
                        className="story-footer-btn story-delete-pill"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveStoryViewer((prev) => (prev ? { ...prev, paused: true } : null));
                          setDialogState({
                            open: true,
                            title: "Delete Story?",
                            description: "Are you sure you want to delete this story? This action cannot be undone.",
                            okLabel: "Delete",
                            isDanger: true,
                            onOk: () => handleDeleteCurrentStorySlide(),
                          });
                        }}
                        title="Delete this story"
                      >
                        <Trash2 size={15} style={{ flexShrink: 0 }} />
                        <span>Delete</span>
                      </button>
                      <button
                        className="story-footer-btn story-add-pill"
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveStoryViewer(null);
                          setNewStoryModalOpen(true);
                        }}
                        title="Add new story"
                      >
                        <Plus size={16} style={{ flexShrink: 0 }} />
                        <span>Add</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="sem">
                        {["❤️", "🔥", "😂", "😮", "😢", "👏"].map((emoji) => (
                          <button
                            key={emoji}
                            className={storyBouncingEmoji === emoji ? "micro-bounce" : ""}
                            onClick={(e) => {
                              e.stopPropagation();
                              triggerStoryReaction(emoji, u.n);
                            }}
                            aria-label={`React ${emoji}`}
                          >
                            {emoji}
                          </button>
                        ))}
                      </div>
                      <div className="sf story-reply-bar">
                        <input
                          value={storyReplyInput}
                          onChange={(e) => setStoryReplyInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && storyReplyInput.trim()) {
                              handleSendStoryReply(u.n, storyReplyInput);
                            }
                          }}
                          placeholder={`Reply to ${u.n}…`}
                          aria-label="Reply to story"
                          onClick={(e) => e.stopPropagation()}
                          onFocus={() => {
                            setActiveStoryViewer((prev) => (prev ? { ...prev, paused: true } : null));
                          }}
                          onBlur={() => {
                            setActiveStoryViewer((prev) => (prev ? { ...prev, paused: false } : null));
                          }}
                        />
                        <button
                          className="story-send-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (storyReplyInput.trim()) {
                              handleSendStoryReply(u.n, storyReplyInput);
                            } else {
                              triggerStoryReaction("❤️", u.n);
                            }
                          }}
                          aria-label={storyReplyInput.trim() ? "Send reply" : "Send heart"}
                          title={storyReplyInput.trim() ? "Send reply" : "Send ❤️"}
                        >
                          {storyReplyInput.trim() ? <Send size={16} /> : "❤️"}
                        </button>
                      </div>
                    </>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* ===== Real-Time Toast Notification ===== */}
      <div className={`toast glass ${toastText ? "show" : ""}`} role="status">
        {toastText}
      </div>
      {appUpdateAvailable && (
        <div className="app-update-toast glass" role="status">
          <span>Update available</span>
          <button
            type="button"
            className="btn pri"
            onClick={() => window.dispatchEvent(new Event("connectsphere:apply-update"))}
          >
            Tap to refresh
          </button>
        </div>
      )}
    </div>
  );
}
