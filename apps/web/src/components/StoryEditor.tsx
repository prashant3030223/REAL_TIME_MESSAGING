import React, { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { apiFetch as fetch } from "../services/api.js";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Clock,
  Image as ImageIcon,
  Loader2,
  Music as MusicIcon,
  Pause,
  PenLine,
  Play,
  Plus,
  RotateCcw,
  Search,
  Smile,
  Sparkles,
  Star,
  Trash2,
  Type as TypeIcon,
  Undo2,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { createUuid } from "../services/ids.js";
import {
  STORY_BGS,
  normalizeStoryCrop,
  normalizeStoryTextPosition,
} from "../services/storyEditor.js";
import type {
  StoryAudience,
  StoryEditorSlide,
  StorySticker,
} from "../services/storyEditor.js";
import { getSafeAvatar } from "../services/avatars.js";

interface StoryEditorProps {
  userId: string | null;
  onClose: () => void;
  onPublish: (slides: StoryEditorSlide[], audience: StoryAudience) => Promise<void>;
  onToast: (message: string) => void;
}

interface CloseFriend {
  id: string;
  displayName: string;
  username: string;
  avatar: string | null;
  selected: boolean;
}

interface StoryDraft {
  slides: StoryEditorSlide[];
  audience: StoryAudience;
}

const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_DURATION_SECONDS = 60;
const IMAGE_FILE_EXTENSION = /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|tiff?|webp)$/i;
const VIDEO_FILE_EXTENSION = /\.(avi|m4v|mkv|mov|mp4|mpeg|mpg|webm)$/i;

const STICKER_EMOJIS = [
  "😂", "❤️", "🔥", "😍", "👏", "🎉", "🚀", "🥳", "😎", "🤩",
  "💯", "✨", "🙌", "💖", "🥺", "😭", "🤣", "🤤", "🤫", "💀",
  "👻", "😴", "☕", "🍕", "🍔", "🌮", "🍦", "🏖️", "✈️", "🎧",
  "🎮", "💻", "🏆", "🎂", "🍿", "⚡", "🌸", "🌈", "☀️", "🌙",
  "⚽", "🏀", "🚗", "🛵", "🍻", "🥂", "🥑", "🍩", "🥊", "🎸"
];

const STICKER_BADGES = [
  "🌴 VIBES",
  "🔥 LIT",
  "✨ CURRENT MOOD",
  "🎉 WEEKEND",
  "💖 GOOD VIBES",
  "💻 WORK MODE",
  "☕ CHILL",
  "⚡ HIGH ENERGY",
  "🥳 PARTY TIME",
  "🚀 TO THE MOON",
  "⭐ DREAM BIG",
  "🎶 IN MY ELEMENT"
];

const TRIMMER_WAVE_BARS = [
  24, 35, 48, 62, 85, 68, 50, 78, 92, 75,
  60, 82, 95, 88, 70, 90, 100, 85, 72, 94,
  98, 86, 70, 80, 92, 75, 62, 78, 85, 68,
  50, 62, 75, 85, 68, 52, 42, 30, 24, 18
];

function formatSongDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

type StoryMusicTrack = {
  id: string;
  title: string;
  artist: string;
  coverArt: string | null;
  durationSeconds: number;
  previewUrl: string | null;
  spotifyUrl: string | null;
};

async function searchAppleMusic(query: string, signal: AbortSignal): Promise<StoryMusicTrack[]> {
  const url = new URL("https://itunes.apple.com/search");
  url.search = new URLSearchParams({
    term: query,
    country: "IN",
    media: "music",
    entity: "song",
    limit: "30",
  }).toString();
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Apple Music search failed.");

  const data = await response.json() as {
    results?: Array<{
      trackId?: number;
      trackName?: string;
      artistName?: string;
      artworkUrl100?: string;
      previewUrl?: string;
      trackViewUrl?: string;
    }>;
  };
  return (data.results ?? [])
    .filter((track): track is typeof track & { trackName: string; previewUrl: string } =>
      typeof track.trackName === "string" && typeof track.previewUrl === "string"
    )
    .map((track) => ({
      id: `it-${track.trackId ?? `${track.artistName ?? "artist"}-${track.trackName}`}`,
      title: track.trackName,
      artist: track.artistName || "Unknown Artist",
      coverArt: track.artworkUrl100
        ? track.artworkUrl100.replace("100x100bb.jpg", "600x600bb.jpg")
        : null,
      durationSeconds: 30,
      previewUrl: track.previewUrl,
      spotifyUrl: track.trackViewUrl || null,
    }));
}

const DEFAULT_INITIAL_SONGS = [
  {
    id: "sp-1",
    title: "Daybreak Loop",
    artist: "Nova & The Midways",
    coverArt: "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 192,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview115/v4/bf/12/35/bf123512-8877-c999-d419-f03310023a1a/mzaf_6288820610360641151.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-2",
    title: "City Pulse (feat. Another Artist)",
    artist: "Studio Kid, Another Artist",
    coverArt: "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 168,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview125/v4/6e/f3/9e/6ef39e60-449e-7164-320c-722c1b7e411b/mzaf_7856417724222046467.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-3",
    title: "Slow Orbit",
    artist: "Aria Vale",
    coverArt: "https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 220,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview125/v4/2e/c5/4b/2ec54be8-64c8-2b81-a982-f5c76da344b1/mzaf_10676450638102376246.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-4",
    title: "Neon Rooftop",
    artist: "Kairo",
    coverArt: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 151,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview112/v4/d1/2b/96/d12b960c-e2f9-25f0-6126-7ad7da6e05bf/mzaf_5527376045956429410.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-5",
    title: "Paper Planes",
    artist: "Mina Roy",
    coverArt: "https://images.unsplash.com/photo-1487180144351-b8472da7d491?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 185,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview221/v4/d3/31/d7/d331d7ba-3c2d-3669-aa5f-72b6d3268fed/mzaf_113031639542339310.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-6",
    title: "Static Bloom",
    artist: "Hollow Park",
    coverArt: "https://images.unsplash.com/photo-1465847899084-d164df4dedc6?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 177,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/ff/82/5a/ff825a62-0478-4166-34a7-fe1b4aa1aad9/mzaf_13829495794614683801.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-7",
    title: "Kesariya (From Brahmastra)",
    artist: "Arijit Singh, Pritam",
    coverArt: "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 268,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview221/v4/d3/31/d7/d331d7ba-3c2d-3669-aa5f-72b6d3268fed/mzaf_113031639542339310.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-8",
    title: "With You",
    artist: "AP Dhillon",
    coverArt: "https://images.unsplash.com/photo-1501386761578-eac5c94b800a?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 154,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview211/v4/ff/82/5a/ff825a62-0478-4166-34a7-fe1b4aa1aad9/mzaf_13829495794614683801.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-9",
    title: "Starboy",
    artist: "The Weeknd, Daft Punk",
    coverArt: "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 230,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview115/v4/bf/12/35/bf123512-8877-c999-d419-f03310023a1a/mzaf_6288820610360641151.plus.aac.p.m4a",
    spotifyUrl: null,
  },
  {
    id: "sp-10",
    title: "Blinding Lights",
    artist: "The Weeknd",
    coverArt: "https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=300&auto=format&fit=crop&q=80",
    durationSeconds: 200,
    previewUrl: "https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview125/v4/6e/f3/9e/6ef39e60-449e-7164-320c-722c1b7e411b/mzaf_7856417724222046467.plus.aac.p.m4a",
    spotifyUrl: null,
  },
];

const DRAW_COLORS = [
  "#ffffff",
  "#e0527a",
  "#10b981",
  "#fbbf24",
  "#38bdf8",
  "#ef4444",
  "#000000"
];

const DRAW_SIZES = [
  { size: 4, label: "S" },
  { size: 8, label: "M" },
  { size: 16, label: "L" }
];

function createBlankSlide(bgIndex = 0): StoryEditorSlide {
  return {
    id: createUuid(),
    bg: bgIndex,
    textPosition: { x: 50, y: 50 },
    textLayers: [],
    stickers: [],
  };
}

function readDataUrl(file: Blob, onProgress?: (progress: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read the selected file."));
    };
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.round((event.loaded / event.total) * 100));
      }
    };
    reader.readAsDataURL(file);
  });
}

function getVideoDuration(file: File): Promise<number> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "metadata";
  video.src = url;
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      URL.revokeObjectURL(url);
      video.removeAttribute("src");
      video.load();
    };
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : MAX_VIDEO_DURATION_SECONDS;
      cleanup();
      resolve(duration);
    };
    video.onerror = () => {
      cleanup();
      reject(new Error("Could not read the selected video's duration."));
    };
  });
}

function uploadStoryVideo(
  file: File,
  mediaId: string,
  onProgress: (progress: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api/stories/media/${mediaId}`);
    request.setRequestHeader("Content-Type", getVideoContentType(file));
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    request.onerror = () => reject(new Error("Video upload failed. Check your connection and try again."));
    request.onabort = () => reject(new Error("Video upload was cancelled."));
    request.onload = () => {
      let payload: unknown;
      try {
        payload = JSON.parse(request.responseText);
      } catch {
        reject(new Error("Could not confirm the video upload."));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        const message =
          typeof payload === "object" && payload !== null &&
          "error" in payload && typeof payload.error === "object" &&
          payload.error !== null && "message" in payload.error &&
          typeof payload.error.message === "string"
            ? payload.error.message
            : "Could not upload the selected video.";
        reject(new Error(message));
        return;
      }
      if (
        typeof payload !== "object" || payload === null ||
        !("media" in payload) || typeof payload.media !== "object" ||
        payload.media === null || !("url" in payload.media) ||
        typeof payload.media.url !== "string"
      ) {
        reject(new Error("Could not confirm the video upload."));
        return;
      }
      resolve(payload.media.url);
    };
    request.send(file);
  });
}

async function deleteStoryVideo(videoUrl: string | undefined): Promise<void> {
  const mediaId = videoUrl?.match(/^\/api\/stories\/media\/[0-9a-f-]{36}\/([0-9a-f-]{36})$/i)?.[1];
  if (!mediaId) return;
  const response = await fetch(`/api/stories/media/${mediaId}`, {
    method: "DELETE",
    keepalive: true,
  });
  if (!response.ok) {
    throw new Error("Could not clean up the unused story video.");
  }
}

async function prepareImage(file: File): Promise<string> {
  let bitmap: ImageBitmap | HTMLImageElement;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      bitmap = image;
    } catch {
      throw new Error("This photo format could not be opened by your browser.");
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  try {
    const scale = Math.min(1, 1920 / bitmap.width, 1920 / bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Photo editing is unavailable in this browser.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const compressed = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("Could not optimize this photo."))),
        "image/jpeg",
        0.86,
      );
    });
    return await readDataUrl(compressed);
  } finally {
    if ("close" in bitmap) bitmap.close();
  }
}

function getMediaType(file: File): "image" | "video" | null {
  const mimeType = file.type.toLowerCase();
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (IMAGE_FILE_EXTENSION.test(file.name)) return "image";
  if (VIDEO_FILE_EXTENSION.test(file.name)) return "video";
  return null;
}

function getVideoContentType(file: File): string {
  const mimeType = file.type.toLowerCase();
  if (mimeType.startsWith("video/")) return mimeType;
  const extension = file.name.split(".").pop()?.toLowerCase();
  const fallbackTypes: Record<string, string> = {
    avi: "video/x-msvideo",
    m4v: "video/mp4",
    mkv: "video/x-matroska",
    mov: "video/quicktime",
    mp4: "video/mp4",
    mpeg: "video/mpeg",
    mpg: "video/mpeg",
    webm: "video/webm",
  };
  return fallbackTypes[extension ?? ""] ?? "video/mp4";
}

function slideHasContent(slide: StoryEditorSlide): boolean {
  return Boolean(
    slide.img ||
    slide.video ||
    slide.t?.trim() ||
    slide.drawing ||
    (slide.stickers && slide.stickers.length > 0) ||
    (slide.textLayers && slide.textLayers.length > 0)
  );
}

function readDraft(key: string): StoryDraft | null {
  try {
    const value = localStorage.getItem(key);
    if (!value) return null;
    const parsed = JSON.parse(value) as Partial<StoryDraft>;
    if (
      !Array.isArray(parsed.slides) ||
      parsed.slides.some(
        (slide) =>
          !slide ||
          typeof slide.id !== "string" ||
          typeof slide.bg !== "number"
      )
    )
      return null;
    return {
      slides: (parsed.slides as StoryEditorSlide[]).map((slide) => ({
        id: slide.id,
        bg:
          Number.isInteger(slide.bg) && slide.bg >= 0 && slide.bg < STORY_BGS.length
            ? slide.bg
            : 0,
        t: typeof slide.t === "string" ? slide.t : undefined,
        textPosition: slide.textPosition ? normalizeStoryTextPosition(slide.textPosition) : undefined,
        img: typeof slide.img === "string" ? slide.img : undefined,
        video: typeof slide.video === "string" ? slide.video : undefined,
        videoDurationSeconds:
          typeof slide.videoDurationSeconds === "number" &&
          Number.isFinite(slide.videoDurationSeconds) &&
          slide.videoDurationSeconds > 0 &&
          slide.videoDurationSeconds <= MAX_VIDEO_DURATION_SECONDS
            ? slide.videoDurationSeconds
            : undefined,
        crop: slide.crop ? normalizeStoryCrop(slide.crop) : undefined,
        drawing: typeof slide.drawing === "string" ? slide.drawing : undefined,
        textLayers: [],
        stickers: Array.isArray(slide.stickers) ? slide.stickers : [],
      })),
      audience: parsed.audience === "close_friends" ? "close_friends" : "connections",
    };
  } catch {
    return null;
  }
}

function getDistance(first: { x: number; y: number }, second: { x: number; y: number }): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

export function StoryEditor({ userId, onClose, onPublish, onToast }: StoryEditorProps) {
  const draftKey = `cs_story_draft_${userId ?? "device"}`;
  const [initialDraft] = useState(() => readDraft(draftKey));
  const [slides, setSlides] = useState<StoryEditorSlide[]>(
    () => (initialDraft?.slides.length ? initialDraft.slides : [createBlankSlide()]),
  );
  const [audience, setAudience] = useState<StoryAudience>(
    () => initialDraft?.audience ?? "connections",
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [step, setStep] = useState<"edit" | "preview">("edit");
  const [textEditingSlideId, setTextEditingSlideId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadMessage, setUploadMessage] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [previewVideoMuted, setPreviewVideoMuted] = useState(true);
  const [closeFriendsOpen, setCloseFriendsOpen] = useState(false);
  const [closeFriends, setCloseFriends] = useState<CloseFriend[]>([]);
  const [selectedCloseFriendIds, setSelectedCloseFriendIds] = useState<string[]>([]);
  const [closeFriendsSearch, setCloseFriendsSearch] = useState("");
  const [closeFriendsLoading, setCloseFriendsLoading] = useState(false);
  const [closeFriendsSaving, setCloseFriendsSaving] = useState(false);
  const [dragging, setDragging] = useState(false);

  // Drawing Feature State
  const [drawingMode, setDrawingMode] = useState(false);
  const [brushColor, setBrushColor] = useState("#ffffff");
  const [brushSize, setBrushSize] = useState(6);
  const drawingCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const drawHistoryRef = useRef<ImageData[]>([]);

  // Music Feature State
  const [musicPickerOpen, setMusicPickerOpen] = useState(false);
  const [musicSearch, setMusicSearch] = useState("");
  const [musicLoading, setMusicLoading] = useState(false);
  const [musicSearchError, setMusicSearchError] = useState(false);
  const [musicTracks, setMusicTracks] = useState<StoryMusicTrack[]>(() => DEFAULT_INITIAL_SONGS);
  const [playingPreviewId, setPlayingPreviewId] = useState<string | null>(null);
  const audioPreviewRef = useRef<HTMLAudioElement | null>(null);
  const [slideMusicPlaying, setSlideMusicPlaying] = useState(false);
  const slideMusicAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewTimerRef = useRef<number | null>(null);

  // 5-Second Trimmer & Category Tabs State
  const [musicTab, setMusicTab] = useState<"foryou" | "trending" | "saved" | "chill">("foryou");
  const [musicTrimmerTrack, setMusicTrimmerTrack] = useState<StoryMusicTrack | null>(null);
  const [trimmerStartSeconds, setTrimmerStartSeconds] = useState(15);
  const [trimmerPlaying, setTrimmerPlaying] = useState(false);
  const [stickerStyle, setStickerStyle] = useState<"cover" | "compact" | "minimal">("cover");
  const trimmerAudioRef = useRef<HTMLAudioElement | null>(null);

  // Emoji & Stickers Feature State
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [activeStickerId, setActiveStickerId] = useState<string | null>(null);
  const [stickerSearch, setStickerSearch] = useState("");
  const stickerDragRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    moved: boolean;
  } | null>(null);

  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const cropPointersRef = useRef(new Map<number, { x: number; y: number }>());
  const cropOriginsRef = useRef(new Map<number, { x: number; y: number }>());
  const cropGestureMovedRef = useRef(false);
  const suppressSlideTapRef = useRef(false);
  const textDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    moved: boolean;
  } | null>(null);
  const suppressTextClickRef = useRef(false);

  const activeSlide = slides[activeIndex] ?? slides[0] ?? createBlankSlide();
  const hasDraftContent = slides.some(slideHasContent);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      try {
        localStorage.setItem(draftKey, JSON.stringify({ slides, audience } satisfies StoryDraft));
      } catch {
        onToast("Draft couldn't be saved on this device. Try removing a large video or audio file.");
      }
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [audience, draftKey, onToast, slides]);

  useEffect(() => {
    let cancelled = false;
    setCloseFriendsLoading(true);
    void fetch("/api/stories/close-friends")
      .then(async (response) => {
        if (!response.ok) {
          const result = (await response.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          throw new Error(result?.error?.message || "Could not load Close Friends.");
        }
        return response.json() as Promise<{ connections: CloseFriend[] }>;
      })
      .then((result) => {
        if (cancelled) return;
        const connections = Array.isArray(result.connections) ? result.connections : [];
        setCloseFriends(connections);
        setSelectedCloseFriendIds(
          connections.filter((friend) => friend.selected).map((friend) => friend.id),
        );
      })
      .catch((error: unknown) => {
        if (!cancelled)
          onToast(error instanceof Error ? error.message : "Could not load Close Friends.");
      })
      .finally(() => {
        if (!cancelled) setCloseFriendsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onToast]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (uploading || publishing) return;
        if (musicPickerOpen) {
          setMusicPickerOpen(false);
          audioPreviewRef.current?.pause();
          setPlayingPreviewId(null);
        } else if (emojiPickerOpen) {
          setEmojiPickerOpen(false);
        } else if (drawingMode) {
          setDrawingMode(false);
        } else if (closeFriendsOpen) {
          setCloseFriendsOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closeFriendsOpen, drawingMode, emojiPickerOpen, musicPickerOpen, onClose, publishing, uploading]);

  // Music Search & Category Tabs
  useEffect(() => {
    const searchTerm = musicSearch.trim();
    if (!musicPickerOpen) {
      if (audioPreviewRef.current) {
        audioPreviewRef.current.pause();
        setPlayingPreviewId(null);
      }
      if (trimmerAudioRef.current) {
        trimmerAudioRef.current.pause();
        setTrimmerPlaying(false);
      }
      return;
    }
    const controller = new AbortController();
    setMusicLoading(true);
    setMusicSearchError(false);
    if (searchTerm) setMusicTracks([]);
    const delay = searchTerm ? 300 : 0;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          let tracks: StoryMusicTrack[] = [];
          try {
            const response = await fetch(
              `/api/stories/music/search?q=${encodeURIComponent(searchTerm)}&category=${musicTab}`,
              { signal: controller.signal },
            );
            if (response.ok) {
              const data = await response.json() as { tracks?: StoryMusicTrack[] };
              tracks = Array.isArray(data.tracks) ? data.tracks : [];
            }
          } catch (error) {
            if (controller.signal.aborted) throw error;
          }

          if (tracks.length === 0 && searchTerm) {
            tracks = await searchAppleMusic(searchTerm, controller.signal);
          }
          if (controller.signal.aborted) return;
          setMusicTracks(tracks.length > 0 || searchTerm ? tracks : DEFAULT_INITIAL_SONGS);
        } catch (error) {
          if (controller.signal.aborted) return;
          console.error("Could not search the music catalog:", error);
          setMusicSearchError(Boolean(searchTerm));
          if (!searchTerm) setMusicTracks(DEFAULT_INITIAL_SONGS);
          else setMusicTracks([]);
        } finally {
          if (!controller.signal.aborted) setMusicLoading(false);
        }
      })();
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [musicPickerOpen, musicSearch, musicTab]);

  // Audio loop for 5-second trimmer
  useEffect(() => {
    const audio = trimmerAudioRef.current;
    if (!audio || !musicTrimmerTrack?.previewUrl) return;

    if (!trimmerPlaying) {
      audio.pause();
      return;
    }

    audio.src = musicTrimmerTrack.previewUrl;
    audio.currentTime = trimmerStartSeconds;
    audio.play().catch(() => {});

    const loopCheck = setInterval(() => {
      if (audio.currentTime >= trimmerStartSeconds + 5 || audio.currentTime < trimmerStartSeconds) {
        audio.currentTime = trimmerStartSeconds;
      }
    }, 60);

    return () => {
      clearInterval(loopCheck);
    };
  }, [musicTrimmerTrack?.previewUrl, trimmerPlaying, trimmerStartSeconds]);

  const togglePlayPreview = (track: { id: string; previewUrl: string | null; title: string }) => {
    if (playingPreviewId === track.id) {
      if (audioPreviewRef.current) {
        audioPreviewRef.current.pause();
      }
      setPlayingPreviewId(null);
      return;
    }
    if (!track.previewUrl) {
      onToast("Audio preview not available for this track.");
      return;
    }
    if (audioPreviewRef.current) {
      audioPreviewRef.current.pause();
      audioPreviewRef.current.src = track.previewUrl;
      audioPreviewRef.current.currentTime = 0;
      audioPreviewRef.current
        .play()
        .then(() => {
          setPlayingPreviewId(track.id);
        })
        .catch(() => {
          onToast("Tap anywhere on screen to enable audio playback.");
          setPlayingPreviewId(null);
        });
    }
  };

  const togglePlaySlideMusic = useCallback((music?: { audioUrl?: string; startSeconds?: number }) => {
    if (!music?.audioUrl) {
      onToast("No audio URL for this track.");
      return;
    }
    const audio = slideMusicAudioRef.current;
    if (!audio) return;

    if (slideMusicPlaying) {
      audio.pause();
      setSlideMusicPlaying(false);
      if (previewTimerRef.current) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
      return;
    }

    audio.src = music.audioUrl;
    audio.currentTime = music.startSeconds ?? 0;
    audio.play().then(() => {
      setSlideMusicPlaying(true);
      // Play 5 seconds trim and then auto-pause
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = window.setTimeout(() => {
        audio.pause();
        setSlideMusicPlaying(false);
      }, 5000);
    }).catch(() => {
      onToast("Tap anywhere to enable audio playback.");
      setSlideMusicPlaying(false);
    });
  }, [onToast, slideMusicPlaying]);

  // Autoplay music when in preview step
  useEffect(() => {
    const audio = slideMusicAudioRef.current;
    if (step === "preview" && activeSlide.music?.audioUrl && audio) {
      audio.src = activeSlide.music.audioUrl;
      audio.currentTime = activeSlide.music.startSeconds ?? 0;
      audio.loop = true;
      audio.play().catch(() => {});
      setSlideMusicPlaying(true);
    } else {
      if (audio) {
        audio.pause();
        audio.loop = false;
      }
      setSlideMusicPlaying(false);
      if (previewTimerRef.current) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
    }
  }, [activeSlide.music?.audioUrl, activeSlide.music?.startSeconds, step]);

  const selectMusicTrack = (track: {
    title: string;
    artist: string;
    coverArt?: string | null;
    previewUrl: string | null;
    spotifyUrl: string | null;
  }) => {
    updateSlide({
      music: {
        title: track.title,
        artist: track.artist,
        coverArt: track.coverArt || undefined,
        audioUrl: track.previewUrl || undefined,
        sourceUrl: track.spotifyUrl || undefined,
        durationSeconds: 15,
      },
    });
    if (audioPreviewRef.current) {
      audioPreviewRef.current.pause();
      setPlayingPreviewId(null);
    }
    setMusicPickerOpen(false);
    onToast(`Added "${track.title}" · 5s preview enabled`);
  };

  const removeMusic = () => {
    updateSlide({ music: undefined });
    onToast("Music removed from story");
  };

  // Load existing drawing onto canvas when entering drawingMode
  useEffect(() => {
    if (!drawingMode) return;
    const canvas = drawingCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawHistoryRef.current = [];

    if (activeSlide.drawing) {
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        try {
          drawHistoryRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
        } catch {
          // ignore potential cors/taint issue
        }
      };
      img.src = activeSlide.drawing;
    } else {
      drawHistoryRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    }
  }, [activeSlide.drawing, drawingMode]);

  const updateSlide = useCallback((
    update: Partial<StoryEditorSlide> | ((slide: StoryEditorSlide) => StoryEditorSlide),
  ) => {
    setSlides((previous) =>
      previous.map((slide, index) => {
        if (index !== activeIndex) return slide;
        return typeof update === "function" ? update(slide) : { ...slide, ...update };
      }),
    );
  }, [activeIndex]);

  const handlePreview = () => {
    if (drawingMode) setDrawingMode(false);
    if (!hasDraftContent) {
      onToast("Choose a photo, video or write text before previewing.");
      return;
    }
    if (activeSlide.video) {
      setPreviewVideoMuted(false);
      if (previewVideoRef.current) {
        const video = previewVideoRef.current;
        video.muted = false;
        video.volume = 1;
        void video.play().catch(() => {
          video.muted = true;
          setPreviewVideoMuted(true);
          onToast("Tap the speaker button to turn on video sound.");
        });
      }
    } else {
      setPreviewVideoMuted(true);
    }
    setStep("preview");
  };

  const togglePreviewVideoSound = () => {
    const video = previewVideoRef.current;
    const muted = !previewVideoMuted;
    setPreviewVideoMuted(muted);
    if (!video) return;
    video.muted = muted;
    if (!muted) {
      video.volume = 1;
      void video.play().catch(() => {
        video.muted = true;
        setPreviewVideoMuted(true);
        onToast("Could not start video sound. Tap the speaker button to try again.");
      });
    }
  };

  const addSlide = () => {
    if (drawingMode) setDrawingMode(false);
    setActiveStickerId(null);
    const next = createBlankSlide((activeSlide.bg + 1) % STORY_BGS.length);
    setSlides((previous) => [...previous, next]);
    setActiveIndex(slides.length);
    setTextEditingSlideId(null);
    setStep("edit");
  };

  const removeActiveSlide = () => {
    if (drawingMode) setDrawingMode(false);
    setActiveStickerId(null);
    if (!slides.some((slide, index) => index !== activeIndex && slide.video === activeSlide.video)) {
      void deleteStoryVideo(activeSlide.video).catch((error: unknown) => {
        onToast(error instanceof Error ? error.message : "Could not remove the unused story video.");
      });
    }
    if (slides.length === 1) {
      setSlides([createBlankSlide()]);
      setActiveIndex(0);
    } else {
      setSlides((previous) => previous.filter((_, index) => index !== activeIndex));
      setActiveIndex((index) => Math.max(0, Math.min(index, slides.length - 2)));
    }
    setTextEditingSlideId(null);
  };

  const prepareFiles = async (files: FileList | File[]) => {
    const mediaFiles = Array.from(files).flatMap((file) => {
      const type = getMediaType(file);
      return type ? [{ file, type }] : [];
    });
    if (!mediaFiles.length) {
      onToast("Choose an image or video file.");
      return;
    }
    setUploading(true);
    const uploadedVideos: string[] = [];
    try {
      const prepared: StoryEditorSlide[] = [];
      for (const [index, { file, type }] of mediaFiles.entries()) {
        const mediaLabel = type === "video" ? "video" : "photo";
        setUploadMessage(
          `Preparing ${mediaLabel}${mediaFiles.length > 1 ? ` ${index + 1} of ${mediaFiles.length}` : ""}…`,
        );
        setUploadProgress(null);
        if (type === "image") {
          prepared.push({
            ...createBlankSlide(activeSlide.bg),
            img: await prepareImage(file),
          });
        } else {
          if (file.size > MAX_VIDEO_BYTES) {
            throw new Error("Videos must be 50 MB or smaller.");
          }
          const duration = await getVideoDuration(file);
          const mediaId = createUuid();
          setUploadMessage(
            `Uploading video${mediaFiles.length > 1 ? ` ${index + 1} of ${mediaFiles.length}` : ""}…`,
          );
          setUploadProgress(0);
          const videoUrl = await uploadStoryVideo(file, mediaId, setUploadProgress);
          uploadedVideos.push(videoUrl);
          prepared.push({
            ...createBlankSlide(),
            video: videoUrl,
            videoDurationSeconds: Math.min(duration, MAX_VIDEO_DURATION_SECONDS),
          });
          if (duration > MAX_VIDEO_DURATION_SECONDS) {
            onToast("Video is longer than 60 seconds; using only the first 60 seconds.");
          }
          setUploadProgress(100);
        }
      }

      const currentIsBlank = !slideHasContent(activeSlide);
      const newActiveIndex = currentIsBlank ? activeIndex : slides.length;
      setSlides((previous) => {
        if (!currentIsBlank) return [...previous, ...prepared];
        const next = [...previous];
        next[activeIndex] = prepared[0]!;
        return [...next, ...prepared.slice(1)];
      });
      setActiveIndex(newActiveIndex);
      setTextEditingSlideId(null);
      setStep("edit");
    } catch (error) {
      const cleanupResults = await Promise.allSettled(uploadedVideos.map(deleteStoryVideo));
      const cleanupFailed = cleanupResults.some((result) => result.status === "rejected");
      const message = error instanceof Error ? error.message : "Could not prepare the selected media.";
      onToast(cleanupFailed ? `${message} An unused video could not be cleaned up.` : message);
    } finally {
      setUploading(false);
      setUploadProgress(null);
      setUploadMessage("");
    }
  };

  // Drawing Canvas Pointer Handlers
  const handleDrawPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = drawingCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    isDrawingRef.current = true;

    // Snapshot before new stroke for undo
    try {
      drawHistoryRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (drawHistoryRef.current.length > 20) drawHistoryRef.current.shift();
    } catch {
      // ignore
    }

    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((event.clientY - rect.top) / rect.height) * canvas.height;

    ctx.strokeStyle = brushColor;
    ctx.lineWidth = brushSize;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handleDrawPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const canvas = drawingCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    event.preventDefault();
    event.stopPropagation();
    const rect = canvas.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
    const y = ((event.clientY - rect.top) / rect.height) * canvas.height;

    ctx.strokeStyle = brushColor;
    ctx.lineWidth = brushSize;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handleDrawPointerEnd = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    const canvas = drawingCanvasRef.current;
    if (!canvas) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const dataUrl = canvas.toDataURL("image/png");
    updateSlide({ drawing: dataUrl });
  };

  const handleUndoDraw = () => {
    const canvas = drawingCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (drawHistoryRef.current.length === 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      updateSlide({ drawing: undefined });
      return;
    }
    const previous = drawHistoryRef.current.pop();
    if (previous) {
      ctx.putImageData(previous, 0, 0);
      const dataUrl = canvas.toDataURL("image/png");
      updateSlide({ drawing: dataUrl });
    }
  };

  const handleClearDraw = () => {
    const canvas = drawingCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawHistoryRef.current = [];
    updateSlide({ drawing: undefined });
  };

  const handleDoneDraw = () => {
    const canvas = drawingCanvasRef.current;
    if (canvas) {
      const dataUrl = canvas.toDataURL("image/png");
      updateSlide({ drawing: dataUrl });
    }
    setDrawingMode(false);
  };

  // Sticker Handlers
  const addSticker = (text: string, isBadge: boolean = false) => {
    const newSticker: StorySticker = {
      id: createUuid(),
      type: isBadge ? "text" : "emoji",
      text,
      x: 50,
      y: 50,
      rotation: 0,
      scale: 1,
    };
    updateSlide((slide) => ({
      ...slide,
      stickers: [...(slide.stickers || []), newSticker],
    }));
    setActiveStickerId(newSticker.id);
    setEmojiPickerOpen(false);
    setStickerSearch("");
  };

  const updateSticker = (stickerId: string, partial: Partial<StorySticker>) => {
    updateSlide((slide) => ({
      ...slide,
      stickers: (slide.stickers || []).map((s) => (s.id === stickerId ? { ...s, ...partial } : s)),
    }));
  };

  const removeSticker = (stickerId: string) => {
    updateSlide((slide) => ({
      ...slide,
      stickers: (slide.stickers || []).filter((s) => s.id !== stickerId),
    }));
    if (activeStickerId === stickerId) setActiveStickerId(null);
  };

  const handleStickerPointerDown = (event: React.PointerEvent<HTMLDivElement>, sticker: StorySticker) => {
    if (step !== "edit" || drawingMode) return;
    event.stopPropagation();
    event.preventDefault();
    setActiveStickerId(sticker.id);

    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    stickerDragRef.current = {
      id: sticker.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - (bounds.left + (bounds.width * sticker.x) / 100),
      offsetY: event.clientY - (bounds.top + (bounds.height * sticker.y) / 100),
      moved: false,
    };
  };

  const handleStickerPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = stickerDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.stopPropagation();
    event.preventDefault();

    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 3) {
      drag.moved = true;
    }

    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;

    const newX = Math.min(95, Math.max(5, ((event.clientX - drag.offsetX - bounds.left) / bounds.width) * 100));
    const newY = Math.min(95, Math.max(5, ((event.clientY - drag.offsetY - bounds.top) / bounds.height) * 100));

    updateSticker(drag.id, { x: newX, y: newY });
  };

  const handleStickerPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = stickerDragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      stickerDragRef.current = null;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleImageCropPointerDown = (
    event: React.PointerEvent<HTMLImageElement | HTMLVideoElement>,
  ) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (drawingMode) return;
    if (!cropPointersRef.current.size) cropGestureMovedRef.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = { x: event.clientX, y: event.clientY };
    cropPointersRef.current.set(event.pointerId, point);
    cropOriginsRef.current.set(event.pointerId, point);
  };

  const handleImageCropPointerMove = (
    event: React.PointerEvent<HTMLImageElement | HTMLVideoElement>,
  ) => {
    const pointers = cropPointersRef.current;
    if (!pointers.has(event.pointerId)) return;
    const previous = pointers.get(event.pointerId)!;
    const nextPoint = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, nextPoint);
    const origin = cropOriginsRef.current.get(event.pointerId);
    if (origin && getDistance(origin, nextPoint) > 8) cropGestureMovedRef.current = true;

    if (pointers.size > 1 && (activeSlide.img || activeSlide.video)) {
      const points = [...pointers.values()];
      const previousPoints = [...pointers.entries()]
        .filter(([id]) => id !== event.pointerId)
        .map(([, point]) => point);
      const other = previousPoints[0];
      if (!other) return;
      const previousDistance = getDistance(previous, other);
      const nextDistance = getDistance(nextPoint, other);
      if (previousDistance <= 0) return;
      const crop = normalizeStoryCrop(activeSlide.crop);
      updateSlide({
        crop: {
          ...crop,
          zoom: Math.min(3, Math.max(1, (crop.zoom * nextDistance) / previousDistance)),
        },
      });
      return;
    }

    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const crop = normalizeStoryCrop(activeSlide.crop);
    updateSlide({
      crop: {
        ...crop,
        x: Math.min(100, Math.max(0, crop.x - ((nextPoint.x - previous.x) / bounds.width) * 100)),
        y: Math.min(100, Math.max(0, crop.y - ((nextPoint.y - previous.y) / bounds.height) * 100)),
      },
    });
  };

  const endImageCropPointer = (event: React.PointerEvent<HTMLImageElement | HTMLVideoElement>) => {
    cropPointersRef.current.delete(event.pointerId);
    cropOriginsRef.current.delete(event.pointerId);
    if (!cropPointersRef.current.size && cropGestureMovedRef.current) {
      suppressSlideTapRef.current = true;
      window.setTimeout(() => {
        suppressSlideTapRef.current = false;
      }, 200);
      cropGestureMovedRef.current = false;
    }
  };

  const saveCloseFriends = async () => {
    setCloseFriendsSaving(true);
    try {
      const response = await fetch("/api/stories/close-friends", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: selectedCloseFriendIds }),
      });
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(result?.error?.message || "Could not save Close Friends.");
      }
      setCloseFriends((previous) =>
        previous.map((friend) => ({
          ...friend,
          selected: selectedCloseFriendIds.includes(friend.id),
        })),
      );
      onToast("Close Friends saved");
      setCloseFriendsOpen(false);
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Could not save Close Friends.");
    } finally {
      setCloseFriendsSaving(false);
    }
  };

  const clearDraft = () => {
    if (!window.confirm("Clear all story editing content? This cannot be undone.")) return;
    for (const slide of slides) {
      void deleteStoryVideo(slide.video).catch((error: unknown) => {
        onToast(error instanceof Error ? error.message : "Could not remove the unused story video.");
      });
    }
    setSlides([createBlankSlide()]);
    setActiveIndex(0);
    setAudience("connections");
    setTextEditingSlideId(null);
    setDrawingMode(false);
    setActiveStickerId(null);
    setStep("edit");
    try {
      localStorage.removeItem(draftKey);
    } catch {
      onToast("Could not clear the saved draft from this device.");
    }
  };

  const handleSaveDraft = () => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ slides, audience } satisfies StoryDraft));
      onToast("Draft saved");
    } catch {
      onToast("Draft couldn't be saved on this device.");
    }
  };

  const handleTextPointerDown = (
    event: React.PointerEvent<HTMLParagraphElement>,
    slide: StoryEditorSlide,
  ) => {
    if (step !== "edit" || event.button !== 0 || drawingMode) return;
    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const position = normalizeStoryTextPosition(slide.textPosition);
    textDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - (bounds.left + (bounds.width * position.x) / 100),
      offsetY: event.clientY - (bounds.top + (bounds.height * position.y) / 100),
      moved: false,
    };
  };

  const handleTextPointerMove = (event: React.PointerEvent<HTMLParagraphElement>) => {
    const drag = textDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 2) {
      drag.moved = true;
    }
    const bounds = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    updateSlide({
      textPosition: normalizeStoryTextPosition({
        x: ((event.clientX - drag.offsetX - bounds.left) / bounds.width) * 100,
        y: ((event.clientY - drag.offsetY - bounds.top) / bounds.height) * 100,
      }),
    });
  };

  const handleTextPointerEnd = (event: React.PointerEvent<HTMLParagraphElement>) => {
    const drag = textDragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      if (drag.moved) {
        suppressTextClickRef.current = true;
        window.setTimeout(() => {
          suppressTextClickRef.current = false;
        }, 150);
      }
      textDragRef.current = null;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length) void prepareFiles(files);
  };

  const handlePublish = async () => {
    if (!hasDraftContent) {
      onToast("Choose a photo, video or write text before publishing.");
      return;
    }
    if (audience === "close_friends" && !selectedCloseFriendIds.length) {
      onToast("Add at least one Close Friend before sharing to this audience.");
      setCloseFriendsOpen(true);
      return;
    }
    setPublishing(true);
    try {
      await onPublish(slides, audience);
      try {
        localStorage.removeItem(draftKey);
      } catch {
        onToast("Story published, but the local draft could not be removed.");
      }
      onClose();
    } catch (error) {
      onToast(error instanceof Error ? error.message : "Could not publish the story.");
    } finally {
      setPublishing(false);
    }
  };

  const filteredCloseFriends = useMemo(() => {
    const q = closeFriendsSearch.trim().toLowerCase();
    if (!q) return closeFriends;
    return closeFriends.filter(
      (f) =>
        f.displayName.toLowerCase().includes(q) ||
        f.username.toLowerCase().includes(q),
    );
  }, [closeFriends, closeFriendsSearch]);

  const selectedFriendsList = useMemo(() => {
    return closeFriends.filter((f) => selectedCloseFriendIds.includes(f.id));
  }, [closeFriends, selectedCloseFriendIds]);

  const filteredEmojis = useMemo(() => {
    const q = stickerSearch.trim().toLowerCase();
    if (!q) return STICKER_EMOJIS;
    return STICKER_EMOJIS.filter((e) => e.includes(q));
  }, [stickerSearch]);

  const filteredBadges = useMemo(() => {
    const q = stickerSearch.trim().toLowerCase();
    if (!q) return STICKER_BADGES;
    return STICKER_BADGES.filter((b) => b.toLowerCase().includes(q));
  }, [stickerSearch]);

  const previewSlide = (slide: StoryEditorSlide, index: number) => {
    const crop = normalizeStoryCrop(slide.crop);
    const textPosition = normalizeStoryTextPosition(slide.textPosition);
    return (
      <div
        className={`spv story-new-canvas ${step === "preview" ? " story-preview-mode" : ""}${
          dragging && index === activeIndex ? " story-drop-active" : ""
        }`}
        style={{ background: slide.video ? "#000" : STORY_BGS[slide.bg] ?? STORY_BGS[0] }}
        onClick={() => {
          if (activeStickerId) setActiveStickerId(null);
        }}
        onDragOver={
          index === activeIndex
            ? (event) => {
                if (Array.from(event.dataTransfer.items).some((item) => item.kind === "file")) {
                  event.preventDefault();
                  setDragging(true);
                }
              }
            : undefined
        }
        onDragLeave={index === activeIndex ? () => setDragging(false) : undefined}
        onDrop={index === activeIndex ? handleDrop : undefined}
      >
        {(uploading || publishing) && index === activeIndex && (
          <div className="story-processing-overlay" role="status" aria-live="polite">
            <div className="story-processing-card">
              <Loader2 className="story-processing-spinner" size={22} aria-hidden="true" />
              <strong>{publishing ? "Uploading your story…" : uploadMessage}</strong>
              {uploading && uploadProgress !== null && (
                <>
                  <div
                    className="story-processing-progress"
                    role="progressbar"
                    aria-label="Video preparation"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={uploadProgress}
                  >
                    <span style={{ width: `${uploadProgress}%` }} />
                  </div>
                  <span className="story-processing-percent">{uploadProgress}%</span>
                </>
              )}
            </div>
          </div>
        )}

        {/* Canvas Top Progress Indicator */}
        <div className="story-canvas-top-bar" />

        {/* Floating Music Badge */}
        {slide.music && (
          <div
            className={`story-canvas-music-badge ${slide.music.stickerStyle || "cover"}`}
            onClick={(e) => {
              e.stopPropagation();
              if (step === "edit") {
                const matched = musicTracks.find((t) => t.title === slide.music?.title) || {
                  id: "curr",
                  title: slide.music.title,
                  artist: slide.music.artist,
                  coverArt: slide.music.coverArt || null,
                  durationSeconds: 30,
                  previewUrl: slide.music.audioUrl || null,
                  spotifyUrl: slide.music.sourceUrl || null,
                };
                setMusicTrimmerTrack(matched);
                setTrimmerStartSeconds(slide.music.startSeconds ?? 15);
                setStickerStyle(slide.music.stickerStyle || "cover");
                setMusicPickerOpen(true);
              }
            }}
          >
            {slide.music.stickerStyle === "minimal" ? (
              <>
                <span className="story-music-pulse-icon">ılı</span>
                <span className="story-music-badge-text">🎵 {slide.music.title}</span>
              </>
            ) : slide.music.stickerStyle === "compact" ? (
              <>
                <MusicIcon size={13} className="story-music-pulse-icon" />
                <span className="story-music-badge-text">
                  {slide.music.title} · {slide.music.artist}
                </span>
              </>
            ) : (
              <>
                {slide.music.coverArt && (
                  <img
                    src={slide.music.coverArt}
                    alt=""
                    className="story-canvas-music-thumb"
                  />
                )}
                <button
                  type="button"
                  className={`story-canvas-music-play-toggle ${slideMusicPlaying ? "playing" : ""}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlaySlideMusic(slide.music);
                  }}
                  title={slideMusicPlaying ? "Pause music" : "Play 5s preview"}
                  aria-label={slideMusicPlaying ? "Pause music" : "Play 5s preview"}
                >
                  {slideMusicPlaying ? (
                    <Pause size={12} fill="#ffffff" />
                  ) : (
                    <Play size={12} fill="#ffffff" style={{ marginLeft: 1 }} />
                  )}
                </button>
                <div className="story-canvas-music-info">
                  <span className="story-music-badge-title">{slide.music.title}</span>
                  <span className="story-music-badge-artist">{slide.music.artist}</span>
                </div>
              </>
            )}
            {step === "edit" && !drawingMode && (
              <button
                type="button"
                className="story-music-badge-del"
                onClick={(e) => {
                  e.stopPropagation();
                  removeMusic();
                }}
                title="Remove music"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {/* Floating Right-Side Tools (Text, Stickers, Music, Draw) */}
        {step === "edit" && index === activeIndex && !drawingMode && (
          <div className="story-canvas-floating-tools">
            <button
              type="button"
              className="story-canvas-tool-btn"
              title="Add / Edit Text"
              onClick={(e) => {
                e.stopPropagation();
                setTextEditingSlideId(slide.id);
              }}
            >
              <TypeIcon size={18} />
            </button>
            <button
              type="button"
              className="story-canvas-tool-btn"
              title="Stickers & Emojis"
              onClick={(e) => {
                e.stopPropagation();
                setEmojiPickerOpen(true);
              }}
            >
              <Smile size={18} />
            </button>
            <button
              type="button"
              className={`story-canvas-tool-btn ${slide.music ? "active" : ""}`}
              title="Music"
              onClick={(e) => {
                e.stopPropagation();
                setMusicPickerOpen(true);
              }}
            >
              <MusicIcon size={18} />
            </button>
            <button
              type="button"
              className={`story-canvas-tool-btn ${drawingMode ? "active" : ""}`}
              title="Draw / Pen"
              onClick={(e) => {
                e.stopPropagation();
                setDrawingMode(true);
              }}
            >
              <PenLine size={18} />
            </button>
          </div>
        )}

        {/* Drawing Mode Top Bar Overlay */}
        {step === "edit" && index === activeIndex && drawingMode && (
          <div className="story-draw-top-bar" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="story-draw-done-btn story-draw-exit-btn"
              onClick={handleDoneDraw}
              title="Finish drawing"
              aria-label="Finish drawing"
            >
              <Check size={16} />
              <span>Done</span>
            </button>

            <div className="story-draw-controls-scroll">
              <button
                type="button"
                className="story-draw-ctrl-btn"
                onClick={handleUndoDraw}
                title="Undo stroke"
                aria-label="Undo stroke"
              >
                <Undo2 size={16} />
              </button>

              <button
                type="button"
                className="story-draw-ctrl-btn"
                onClick={handleClearDraw}
                title="Clear drawing"
                aria-label="Clear drawing"
              >
                <Trash2 size={16} />
              </button>

              <div className="story-draw-colors">
                {DRAW_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`story-draw-color-dot ${brushColor === c ? "active" : ""}`}
                    style={{ background: c }}
                    onClick={() => setBrushColor(c)}
                    title={`Color ${c}`}
                    aria-label={`Brush color ${c}`}
                  />
                ))}
              </div>

              <div className="story-draw-sizes">
                {DRAW_SIZES.map((s) => (
                  <button
                    key={s.size}
                    type="button"
                    className={`story-draw-size-btn ${brushSize === s.size ? "active" : ""}`}
                    onClick={() => setBrushSize(s.size)}
                    title={`Brush ${s.label}`}
                    aria-label={`Brush size ${s.label}`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Media (Image or Video) */}
        {slide.img && (
          <img
            className="story-editor-image"
            src={slide.img}
            alt=""
            draggable={false}
            style={{
              objectPosition: `${crop.x}% ${crop.y}%`,
              transform: `scale(${crop.zoom}) translateZ(0)`,
              touchAction: drawingMode ? "auto" : "none",
            }}
            onPointerDown={
              step === "edit" && index === activeIndex && !drawingMode
                ? handleImageCropPointerDown
                : undefined
            }
            onPointerMove={
              step === "edit" && index === activeIndex && !drawingMode
                ? handleImageCropPointerMove
                : undefined
            }
            onPointerUp={
              step === "edit" && index === activeIndex && !drawingMode
                ? endImageCropPointer
                : undefined
            }
            onPointerCancel={
              step === "edit" && index === activeIndex && !drawingMode
                ? endImageCropPointer
                : undefined
            }
          />
        )}
        {slide.video && (
          <video
            ref={index === activeIndex ? previewVideoRef : undefined}
            src={slide.video}
            autoPlay
            loop
            muted={step === "edit" || previewVideoMuted}
            playsInline
            onTimeUpdate={(event) => {
              const duration = slide.videoDurationSeconds;
              if (duration && event.currentTarget.currentTime >= duration) {
                event.currentTarget.currentTime = 0;
              }
            }}
            style={{
              objectPosition: `${crop.x}% ${crop.y}%`,
              transform: `scale(${crop.zoom}) translateZ(0)`,
              touchAction: drawingMode ? "auto" : "none",
            }}
            onPointerDown={
              step === "edit" && index === activeIndex && !drawingMode
                ? handleImageCropPointerDown
                : undefined
            }
            onPointerMove={
              step === "edit" && index === activeIndex && !drawingMode
                ? handleImageCropPointerMove
                : undefined
            }
            onPointerUp={
              step === "edit" && index === activeIndex && !drawingMode
                ? endImageCropPointer
                : undefined
            }
            onPointerCancel={
              step === "edit" && index === activeIndex && !drawingMode
                ? endImageCropPointer
                : undefined
            }
          />
        )}
        {step === "preview" && slide.video && index === activeIndex && (
          <button
            type="button"
            className="story-canvas-tool-btn story-video-sound-toggle"
            aria-label={previewVideoMuted ? "Turn video sound on" : "Mute video"}
            aria-pressed={!previewVideoMuted}
            title={previewVideoMuted ? "Turn video sound on" : "Mute video"}
            onClick={(event) => {
              event.stopPropagation();
              togglePreviewVideoSound();
            }}
          >
            {previewVideoMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
        )}

        {/* Drawing Canvas (When drawing mode is active) */}
        {step === "edit" && index === activeIndex && drawingMode && (
          <canvas
            ref={drawingCanvasRef}
            className="story-drawing-canvas"
            width={720}
            height={1280}
            onPointerDown={handleDrawPointerDown}
            onPointerMove={handleDrawPointerMove}
            onPointerUp={handleDrawPointerEnd}
            onPointerCancel={handleDrawPointerEnd}
          />
        )}

        {/* Drawing Image Overlay (When drawing exists and not in active drawing mode) */}
        {slide.drawing && !drawingMode && (
          <img
            className="story-slide-drawing"
            src={slide.drawing}
            alt=""
            draggable={false}
          />
        )}

        {/* Center Prompt "Tap to add text" (When no text is entered and no media and no drawing) */}
        {step === "edit" &&
          !slide.t &&
          !slide.img &&
          !slide.video &&
          !slide.drawing &&
          (!slide.stickers || slide.stickers.length === 0) &&
          !drawingMode && (
            <div
              className="story-center-add-text"
              onClick={(e) => {
                e.stopPropagation();
                setTextEditingSlideId(slide.id);
              }}
            >
              <div className="story-center-t-circle">
                <TypeIcon size={22} />
              </div>
              <span>Tap to add text</span>
            </div>
          )}

        {/* Text Input / Display */}
        {step === "edit" && textEditingSlideId === slide.id ? (
          <textarea
            className="story-slide-text-input"
            autoFocus
            value={slide.t ?? ""}
            maxLength={500}
            wrap="soft"
            style={{ left: `${textPosition.x}%`, top: `${textPosition.y}%` }}
            placeholder="Type your story text"
            aria-label="Story text"
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onChange={(event) => updateSlide({ t: event.target.value })}
            onBlur={() => setTextEditingSlideId(null)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.currentTarget.blur();
              }
            }}
          />
        ) : slide.t ? (
          <p
            className="story-slide-text"
            style={{ left: `${textPosition.x}%`, top: `${textPosition.y}%` }}
            onPointerDown={(event) => handleTextPointerDown(event, slide)}
            onPointerMove={handleTextPointerMove}
            onPointerUp={handleTextPointerEnd}
            onPointerCancel={handleTextPointerEnd}
            onClick={(event) => {
              event.stopPropagation();
              if (suppressTextClickRef.current) {
                suppressTextClickRef.current = false;
                return;
              }
              if (step === "edit" && !drawingMode) setTextEditingSlideId(slide.id);
            }}
          >
            {slide.t}
          </p>
        ) : null}

        {/* Stickers & Emojis on Canvas */}
        {slide.stickers?.map((sticker) => {
          const isSelected = activeStickerId === sticker.id;
          return (
            <div
              key={sticker.id}
              className={`story-canvas-sticker ${isSelected ? "selected" : ""}`}
              style={{
                left: `${sticker.x}%`,
                top: `${sticker.y}%`,
                transform: `translate(-50%, -50%) scale(${sticker.scale}) rotate(${sticker.rotation}deg)`,
              }}
              onPointerDown={(e) => handleStickerPointerDown(e, sticker)}
              onPointerMove={handleStickerPointerMove}
              onPointerUp={handleStickerPointerEnd}
              onPointerCancel={handleStickerPointerEnd}
              onClick={(e) => {
                e.stopPropagation();
                setActiveStickerId(isSelected ? null : sticker.id);
              }}
            >
              {/* Sticker Controls when selected */}
              {step === "edit" && isSelected && !drawingMode && (
                <div className="story-sticker-action-controls" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="story-sticker-ctrl-btn"
                    title="Smaller"
                    onClick={() => updateSticker(sticker.id, { scale: Math.max(0.6, sticker.scale - 0.15) })}
                  >
                    -
                  </button>
                  <button
                    type="button"
                    className="story-sticker-ctrl-btn"
                    title="Larger"
                    onClick={() => updateSticker(sticker.id, { scale: Math.min(2.5, sticker.scale + 0.15) })}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className="story-sticker-ctrl-btn del"
                    title="Remove sticker"
                    onClick={() => removeSticker(sticker.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}

              {sticker.type === "emoji" ? (
                <span className="story-sticker-emoji-text">{sticker.text}</span>
              ) : (
                <span className="story-sticker-badge-text">{sticker.text}</span>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <aside
      className="story-editor-overlay story-new-layout"
      role="dialog"
      aria-label="New story"
      onClick={(e) => {
        if (e.target === e.currentTarget && !uploading && !publishing) onClose();
      }}
    >
      {/* Hidden File Picker for Photo/Video */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        disabled={uploading}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          if (files.length) void prepareFiles(files);
        }}
      />

      <div className="story-editor-modal-container">
        {/* Top Header Bar (Both Mobile and Desktop) */}
        <div className="story-top-nav-bar">
          <h2 className="story-top-nav-title">{step === "edit" ? "New story" : "Preview story"}</h2>
          <div className="story-top-nav-actions">
            <button
              type="button"
              className="story-draft-pill-btn"
              onClick={handleSaveDraft}
              title="Save draft"
            >
              Save draft
            </button>
            <button
              type="button"
              className="story-close-round-btn"
              onClick={onClose}
              disabled={uploading || publishing}
              aria-label="Close"
              title="Close"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Content Body: Canvas on Left / Top, Controls on Right / Flow */}
        <div className="story-editor-body-grid">
          {/* Canvas Column */}
          <div className="story-editor-canvas-column">
            {previewSlide(activeSlide, activeIndex)}

            {/* Mobile Controls (Rendered immediately below canvas on mobile) */}
            <div className="story-mobile-inflow-controls">
              {/* Palette swatches + Photo button */}
              <div className="story-palette-photo-row">
                {!activeSlide.video && (
                  <div className="story-swatches-group">
                    {STORY_BGS.map((bgGradient, i) => (
                      <button
                        key={i}
                        type="button"
                        className={`story-swatch-circle ${activeSlide.bg === i ? "active" : ""}`}
                        style={{ background: bgGradient }}
                        onClick={() => updateSlide({ bg: i })}
                        title={`Background ${i + 1}`}
                        aria-label={`Background ${i + 1}`}
                      />
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className="story-pill-action-btn"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={uploading}
                >
                  <ImageIcon size={15} />
                  <span>Photo</span>
                </button>
              </div>

              {/* Slides row (Thumbnails, Add, Remove) */}
              <div className="story-slides-management-row">
                <div className="story-mini-thumbs-wrap">
                  {slides.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`story-mini-thumb ${idx === activeIndex ? "active" : ""}`}
                      style={{
                        background: s.video ? "#000" : s.img ? undefined : STORY_BGS[s.bg] ?? STORY_BGS[0],
                      }}
                      onClick={() => {
                        if (drawingMode) setDrawingMode(false);
                        setActiveStickerId(null);
                        setActiveIndex(idx);
                      }}
                    >
                      {s.img ? <img src={s.img} alt="" /> : null}
                      {s.video ? <video src={s.video} muted /> : null}
                      {s.drawing && !s.img && !s.video && (
                        <img src={s.drawing} alt="" className="story-thumb-drawing" />
                      )}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="story-mini-add-thumb"
                    onClick={addSlide}
                    title="Add slide"
                  >
                    <Plus size={16} />
                  </button>
                </div>

                <button
                  type="button"
                  className="story-remove-slide-pill"
                  onClick={removeActiveSlide}
                  disabled={slides.length === 1 && !slideHasContent(activeSlide)}
                >
                  <Trash2 size={14} />
                  <span>Remove slide</span>
                </button>
              </div>

              {/* Audience Pill Bar */}
              <div className="story-audience-pill-bar">
                <button
                  type="button"
                  className={`story-aud-pill ${audience === "connections" ? "active" : ""}`}
                  onClick={() => setAudience("connections")}
                >
                  <Users size={15} />
                  <span>Connections</span>
                </button>
                <button
                  type="button"
                  className={`story-aud-pill ${audience === "close_friends" ? "active" : ""}`}
                  onClick={() => setAudience("close_friends")}
                >
                  <Star size={15} fill={audience === "close_friends" ? "#34d399" : "none"} color="#34d399" />
                  <span>Close friends</span>
                </button>
              </div>

              {/* Disappears row */}
              <div className="story-disappear-row">
                <span className="story-disappear-text">
                  <Clock size={13} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} />
                  Disappears after 24 hours · {slides.length} slide{slides.length === 1 ? "" : "s"}
                </span>
                <button
                  type="button"
                  className="story-manage-link"
                  onClick={() => setCloseFriendsOpen(true)}
                >
                  Manage list
                </button>
              </div>

              {/* Bottom Actions */}
              <div className="story-mobile-bottom-actions">
                <button type="button" className="story-clear-pill-btn" onClick={clearDraft}>
                  Clear
                </button>
                {step === "edit" ? (
                  <button
                    type="button"
                    className="story-preview-pink-btn"
                    onClick={handlePreview}
                  >
                    <span>Preview story</span>
                    <ArrowRight size={16} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="story-preview-pink-btn"
                    onClick={() => void handlePublish()}
                    disabled={publishing}
                  >
                    <span>{publishing ? "Publishing…" : "Publish story"}</span>
                    <ArrowRight size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Desktop Right Column */}
          <div className="story-editor-desktop-column">
            {/* Section 1: Add to your story */}
            <div className="story-section">
              <span className="story-section-title">Add to your story</span>
              <div className="story-tool-pills-row">
                <button
                  type="button"
                  className="story-tool-pill"
                  onClick={() => setTextEditingSlideId(activeSlide.id)}
                >
                  <TypeIcon size={16} />
                  <span>Text</span>
                </button>
                <button
                  type="button"
                  className="story-tool-pill"
                  onClick={() => setEmojiPickerOpen(true)}
                >
                  <Smile size={16} />
                  <span>Stickers</span>
                </button>
                <button
                  type="button"
                  className={`story-tool-pill ${activeSlide.music ? "active" : ""}`}
                  onClick={() => setMusicPickerOpen(true)}
                >
                  <MusicIcon size={16} />
                  <span>Music</span>
                </button>
                <button
                  type="button"
                  className={`story-tool-pill ${drawingMode ? "active" : ""}`}
                  onClick={() => setDrawingMode((prev) => !prev)}
                >
                  <PenLine size={16} />
                  <span>Draw</span>
                </button>
                <button
                  type="button"
                  className="story-tool-pill"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={uploading}
                >
                  <ImageIcon size={16} />
                  <span>Photo / video</span>
                </button>
              </div>
            </div>

            {/* Section 2: Background */}
            {!activeSlide.video && (
              <div className="story-section">
                <span className="story-section-title">Background</span>
                <div className="story-swatches-group">
                  {STORY_BGS.map((bgGradient, i) => (
                    <button
                      key={i}
                      type="button"
                      className={`story-swatch-circle ${activeSlide.bg === i ? "active" : ""}`}
                      style={{ background: bgGradient }}
                      onClick={() => updateSlide({ bg: i })}
                      title={`Background ${i + 1}`}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Section 3: Slides */}
            <div className="story-section">
              <span className="story-section-title">Slides</span>
              <div className="story-slides-management-row" style={{ maxWidth: "100%", margin: 0 }}>
                <div className="story-mini-thumbs-wrap">
                  {slides.map((s, idx) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`story-mini-thumb ${idx === activeIndex ? "active" : ""}`}
                      style={{
                        background: s.video ? "#000" : s.img ? undefined : STORY_BGS[s.bg] ?? STORY_BGS[0],
                      }}
                      onClick={() => {
                        if (drawingMode) setDrawingMode(false);
                        setActiveStickerId(null);
                        setActiveIndex(idx);
                      }}
                    >
                      {s.img ? <img src={s.img} alt="" /> : null}
                      {s.video ? <video src={s.video} muted /> : null}
                      {s.drawing && !s.img && !s.video && (
                        <img src={s.drawing} alt="" className="story-thumb-drawing" />
                      )}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="story-mini-add-thumb"
                    onClick={addSlide}
                    title="Add slide"
                  >
                    <Plus size={16} />
                  </button>
                </div>
                <button
                  type="button"
                  className="story-remove-slide-pill"
                  onClick={removeActiveSlide}
                  disabled={slides.length === 1 && !slideHasContent(activeSlide)}
                >
                  <Trash2 size={14} />
                  <span>Remove slide</span>
                </button>
              </div>
            </div>

            {/* Section 4: Who can see this */}
            <div className="story-section">
              <span className="story-section-title">Who can see this</span>
              <div className="story-audience-cards-grid">
                <div
                  className={`story-aud-card ${audience === "connections" ? "active" : ""}`}
                  onClick={() => setAudience("connections")}
                >
                  <div className="story-aud-card-icon">
                    <Users size={18} />
                  </div>
                  <div className="story-aud-card-content">
                    <b>Connections</b>
                    <small>All your connections</small>
                  </div>
                </div>

                <div
                  className={`story-aud-card ${audience === "close_friends" ? "active" : ""}`}
                  onClick={() => setAudience("close_friends")}
                >
                  <div className="story-aud-card-icon">
                    <Star size={18} fill="#34d399" color="#34d399" />
                  </div>
                  <div className="story-aud-card-content">
                    <b>Close friends</b>
                    <small>
                      {selectedCloseFriendIds.length} friend
                      {selectedCloseFriendIds.length === 1 ? "" : "s"} ·{" "}
                      <span
                        className="story-manage-inline-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCloseFriendsOpen(true);
                        }}
                      >
                        Manage
                      </span>
                    </small>
                  </div>
                </div>
              </div>
            </div>

            {/* Desktop Bottom Section */}
            <div className="story-desktop-footer-wrap">
              <div className="story-disappear-row" style={{ maxWidth: "100%", margin: "0 0 14px" }}>
                <span className="story-disappear-text">
                  <Clock size={13} style={{ display: "inline", verticalAlign: "-2px", marginRight: 5 }} />
                  Disappears after 24 hours · {slides.length} slide{slides.length === 1 ? "" : "s"}
                </span>
                <button
                  type="button"
                  className="story-manage-link"
                  onClick={() => setCloseFriendsOpen(true)}
                >
                  Manage list
                </button>
              </div>

              <div className="story-mobile-bottom-actions" style={{ maxWidth: "100%", margin: 0 }}>
                <button type="button" className="story-clear-pill-btn" onClick={clearDraft}>
                  Clear
                </button>
                {step === "edit" ? (
                  <button
                    type="button"
                    className="story-preview-pink-btn"
                    onClick={handlePreview}
                  >
                    <span>Preview story</span>
                    <ArrowRight size={16} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="story-preview-pink-btn"
                    onClick={() => void handlePublish()}
                    disabled={publishing}
                  >
                    <span>{publishing ? "Publishing…" : "Publish story"}</span>
                    <ArrowRight size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Stickers & Emojis Modal Sheet */}
      {emojiPickerOpen && (
        <div className="story-cf-sheet-backdrop" onClick={() => setEmojiPickerOpen(false)}>
          <div className="story-cf-sheet story-sticker-modal" onClick={(e) => e.stopPropagation()}>
            <div className="story-cf-handle" />
            <div className="story-cf-header">
              <div className="story-cf-title-row">
                <Smile size={20} color="#e0527a" />
                <h2>Stickers & Emojis</h2>
              </div>
              <button
                type="button"
                className="story-close-round-btn"
                onClick={() => setEmojiPickerOpen(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            {/* Search Box */}
            <div className="story-cf-search-box">
              <Search size={16} className="story-cf-search-icon" />
              <input
                type="text"
                placeholder="Search emojis & badges…"
                value={stickerSearch}
                onChange={(e) => setStickerSearch(e.target.value)}
              />
            </div>

            <div className="story-sticker-scroll-content">
              {/* Badges Section */}
              {filteredBadges.length > 0 && (
                <div className="story-sticker-group">
                  <span className="story-sticker-group-title">Story Badges</span>
                  <div className="story-badges-grid">
                    {filteredBadges.map((badge) => (
                      <button
                        key={badge}
                        type="button"
                        className="story-badge-item-btn"
                        onClick={() => addSticker(badge, true)}
                      >
                        {badge}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Emojis Section */}
              <div className="story-sticker-group">
                <span className="story-sticker-group-title">Popular Emojis</span>
                <div className="story-emojis-grid">
                  {filteredEmojis.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="story-emoji-grid-btn"
                      onClick={() => addSticker(emoji, false)}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== Add Music & 5-Second Trimmer Modal Sheet ===== */}
      {musicPickerOpen && (
        <div
          className="story-cf-sheet-backdrop"
          onClick={() => {
            setMusicPickerOpen(false);
            setMusicTrimmerTrack(null);
            setTrimmerPlaying(false);
            audioPreviewRef.current?.pause();
            trimmerAudioRef.current?.pause();
            setPlayingPreviewId(null);
          }}
        >
          <div
            className={`story-cf-sheet story-music-modal ${musicTrimmerTrack ? "has-trimmer" : ""}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="story-cf-handle" />

            <div className="story-music-desktop-grid">
              {/* ===== Left Pane: Add Music List ===== */}
              <div
                className={`story-music-left-pane ${musicTrimmerTrack ? "hidden-mobile" : ""}`}
              >
                {/* Header */}
                <div className="story-music-pane-header">
                  <div className="story-cf-title-row">
                    <MusicIcon size={20} color="#e0527a" />
                    <h2>Add music</h2>
                  </div>
                  <button
                    type="button"
                    className="story-close-round-btn"
                    onClick={() => {
                      setMusicPickerOpen(false);
                      setMusicTrimmerTrack(null);
                      setTrimmerPlaying(false);
                      audioPreviewRef.current?.pause();
                      trimmerAudioRef.current?.pause();
                      setPlayingPreviewId(null);
                    }}
                    aria-label="Close"
                  >
                    <X size={18} />
                  </button>
                </div>

                {/* Search Box */}
                <div className="story-music-search-box">
                  <Search size={16} className="story-music-search-icon" />
                  <input
                    type="text"
                    placeholder="Search songs or artists"
                    value={musicSearch}
                    onChange={(e) => setMusicSearch(e.target.value)}
                  />
                  {musicLoading && <span className="story-music-search-spinner" />}
                  {musicSearch && !musicLoading && (
                    <button
                      type="button"
                      className="story-music-search-clear"
                      onClick={() => setMusicSearch("")}
                      aria-label="Clear search"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>

                {/* Category Pills: For you | Trending | Saved | Chill */}
                <div className="story-music-tabs">
                  {(
                    [
                      { id: "foryou", label: "For you" },
                      { id: "trending", label: "Trending" },
                      { id: "saved", label: "Saved" },
                      { id: "chill", label: "Chill" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      className={`story-music-tab-btn ${musicTab === tab.id ? "active" : ""}`}
                      onClick={() => {
                        setMusicTab(tab.id);
                        setMusicSearch("");
                        if (tab.id === "foryou") {
                          setMusicTracks(DEFAULT_INITIAL_SONGS);
                        } else {
                          setMusicTracks([]);
                        }
                      }}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Hidden audio element for previewing */}
                <audio
                  ref={audioPreviewRef}
                  onEnded={() => setPlayingPreviewId(null)}
                  onError={() => setPlayingPreviewId(null)}
                />
                <audio
                  ref={slideMusicAudioRef}
                  onEnded={() => setSlideMusicPlaying(false)}
                  onError={() => setSlideMusicPlaying(false)}
                />

                {/* Track list */}
                <div className="story-music-tracks-list">
                  {musicLoading && musicTracks.length === 0 ? (
                    <div className="story-music-skeletons-wrap">
                      {[1, 2, 3, 4, 5, 6].map((i) => (
                        <div key={i} className="story-music-skeleton-row">
                          <div className="story-skeleton-thumb shimmer" />
                          <div className="story-skeleton-meta">
                            <div className="story-skeleton-line title shimmer" />
                            <div className="story-skeleton-line artist shimmer" />
                          </div>
                          <div className="story-skeleton-btn shimmer" />
                        </div>
                      ))}
                    </div>
                  ) : musicTracks.length === 0 ? (
                    <div className="story-music-empty">
                      <MusicIcon size={32} className="story-music-empty-icon" />
                      <span>
                        {musicSearchError
                          ? "Music search is temporarily unavailable. Try again."
                          : "No songs found. Try another search."}
                      </span>
                    </div>
                  ) : (
                    musicTracks.map((track) => {
                      const isPlaying = playingPreviewId === track.id;
                      const isSelected =
                        (musicTrimmerTrack?.title || activeSlide.music?.title) === track.title;
                      return (
                        <div
                          key={track.id}
                          className={`story-music-row-card ${isSelected ? "selected" : ""}`}
                          onClick={() => {
                            setMusicTrimmerTrack(track);
                            setTrimmerStartSeconds(15);
                            setTrimmerPlaying(true);
                            if (audioPreviewRef.current) {
                              audioPreviewRef.current.pause();
                              setPlayingPreviewId(null);
                            }
                          }}
                        >
                          {/* Album Cover Art */}
                          <div className="story-music-thumb-wrap">
                            {track.coverArt ? (
                              <img
                                src={track.coverArt}
                                alt={track.title}
                                className="story-music-cover"
                                loading="lazy"
                              />
                            ) : (
                              <div className="story-music-cover-fallback">
                                <MusicIcon size={20} />
                              </div>
                            )}
                          </div>

                          {/* Meta info */}
                          <div className="story-music-row-meta">
                            <b className="story-music-row-title">{track.title}</b>
                            <small className="story-music-row-artist">{track.artist}</small>
                          </div>

                          {/* Duration text */}
                          <span className="story-music-row-duration">
                            {formatSongDuration(track.durationSeconds || 180)}
                          </span>

                          {/* Circular Play preview button */}
                          <button
                            type="button"
                            className={`story-music-row-play-btn ${isPlaying ? "playing" : ""}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              togglePlayPreview(track);
                            }}
                            title={isPlaying ? "Pause preview" : "Play preview"}
                            aria-label={isPlaying ? "Pause preview" : "Play preview"}
                          >
                            {isPlaying ? (
                              <Pause size={14} fill="#ffffff" />
                            ) : (
                              <Play size={14} fill="#ffffff" style={{ marginLeft: 2 }} />
                            )}
                          </button>

                          {/* Pink progress underline when playing */}
                          {isPlaying && <div className="story-music-row-progress-line" />}
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Bottom hint */}
                <div className="story-music-bottom-hint">
                  Tap a song to pick the 5 seconds you want
                </div>
              </div>

              {/* ===== Right Pane: Pick your 5 seconds Trimmer ===== */}
              {musicTrimmerTrack && (
                <div className="story-music-right-pane">
                  {/* Trimmer Audio Element */}
                  <audio
                    ref={trimmerAudioRef}
                    onError={() => setTrimmerPlaying(false)}
                  />

                  {/* Header */}
                  <div className="story-trimmer-header">
                    <button
                      type="button"
                      className="story-trimmer-back-btn"
                      onClick={() => {
                        setMusicTrimmerTrack(null);
                        setTrimmerPlaying(false);
                        trimmerAudioRef.current?.pause();
                      }}
                      title="Back to song list"
                      aria-label="Back"
                    >
                      <ChevronLeft size={20} />
                    </button>
                    <h2>Pick your 5 seconds</h2>
                    <button
                      type="button"
                      className="story-close-round-btn desktop-only"
                      onClick={() => {
                        setMusicPickerOpen(false);
                        setMusicTrimmerTrack(null);
                        setTrimmerPlaying(false);
                        trimmerAudioRef.current?.pause();
                      }}
                      aria-label="Close"
                    >
                      <X size={18} />
                    </button>
                  </div>

                  {/* Selected Track Mini Banner */}
                  <div className="story-trimmer-track-banner">
                    <div className="story-music-thumb-wrap">
                      {musicTrimmerTrack.coverArt ? (
                        <img
                          src={musicTrimmerTrack.coverArt}
                          alt={musicTrimmerTrack.title}
                          className="story-music-cover"
                        />
                      ) : (
                        <div className="story-music-cover-fallback">
                          <MusicIcon size={20} />
                        </div>
                      )}
                    </div>
                    <div className="story-trimmer-track-meta">
                      <b>{musicTrimmerTrack.title}</b>
                      <small>{musicTrimmerTrack.artist}</small>
                    </div>
                    <button
                      type="button"
                      className="story-trimmer-change-btn"
                      onClick={() => {
                        setMusicTrimmerTrack(null);
                        setTrimmerPlaying(false);
                        trimmerAudioRef.current?.pause();
                      }}
                    >
                      Change
                    </button>
                  </div>

                  {/* Waveform Card */}
                  <div className="story-trimmer-wave-card">
                    {/* Time display & 5 sec badge */}
                    <div className="story-trimmer-time-row">
                      <span className="story-trimmer-timestamp">
                        {formatSongDuration(trimmerStartSeconds)} – {formatSongDuration(trimmerStartSeconds + 5)}
                      </span>
                      <span className="story-trimmer-chip">5 sec</span>
                    </div>

                    {/* Whole song mini bar */}
                    <div className="story-trimmer-mini-section">
                      <span className="story-trimmer-section-label">Whole song</span>
                      <div
                        className="story-trimmer-whole-rail"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          const maxTime = Math.max(10, musicTrimmerTrack.durationSeconds || 30);
                          const maxStart = Math.max(0, maxTime - 5);
                          setTrimmerStartSeconds(Math.round(ratio * maxStart));
                        }}
                      >
                        <div
                          className="story-trimmer-whole-thumb"
                          style={{
                            left: `${(trimmerStartSeconds / Math.max(10, musicTrimmerTrack.durationSeconds || 30)) * 100}%`,
                          }}
                        />
                      </div>
                    </div>

                    {/* Zoomed waveform */}
                    <div className="story-trimmer-zoomed-section">
                      <div className="story-trimmer-zoomed-label-row">
                        <span>Zoomed · {formatSongDuration(Math.max(0, trimmerStartSeconds - 10))}</span>
                        <span>
                          {formatSongDuration(
                            Math.min(
                              musicTrimmerTrack.durationSeconds || 30,
                              trimmerStartSeconds + 20,
                            ),
                          )}
                        </span>
                      </div>

                      <div
                        className="story-trimmer-zoomed-wave"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                          const maxTime = Math.max(10, musicTrimmerTrack.durationSeconds || 30);
                          const maxStart = Math.max(0, maxTime - 5);
                          setTrimmerStartSeconds(Math.round(ratio * maxStart));
                        }}
                      >
                        {/* Audio waveform vertical bars */}
                        <div className="story-trimmer-bars-wrap">
                          {TRIMMER_WAVE_BARS.map((height, i) => (
                            <div
                              key={i}
                              className="story-trimmer-bar"
                              style={{ height: `${height}%` }}
                            />
                          ))}
                        </div>

                        {/* Pink grabber window */}
                        <div
                          className="story-trimmer-pink-window"
                          style={{
                            left: `${Math.max(2, Math.min(80, (trimmerStartSeconds / Math.max(10, musicTrimmerTrack.durationSeconds || 30)) * 100))}%`,
                          }}
                        >
                          <div className="story-trimmer-handle left" />
                          <div className="story-trimmer-handle right" />
                        </div>
                      </div>
                    </div>

                    <p className="story-trimmer-hint-text">
                      Drag the pink box to move it. Your 5 seconds loop with your story.
                    </p>
                  </div>

                  {/* Controls row (-1s, Play/Pause, +1s) */}
                  <div className="story-trimmer-ctrls-row">
                    <button
                      type="button"
                      className="story-trimmer-nudge-btn"
                      onClick={() => setTrimmerStartSeconds((s) => Math.max(0, s - 1))}
                    >
                      -1s
                    </button>

                    <button
                      type="button"
                      className={`story-trimmer-play-main ${trimmerPlaying ? "playing" : ""}`}
                      onClick={() => setTrimmerPlaying((p) => !p)}
                      title={trimmerPlaying ? "Pause" : "Play 5s loop"}
                      aria-label={trimmerPlaying ? "Pause" : "Play 5s loop"}
                    >
                      {trimmerPlaying ? (
                        <Pause size={24} fill="#ffffff" />
                      ) : (
                        <Play size={24} fill="#ffffff" style={{ marginLeft: 3 }} />
                      )}
                    </button>

                    <button
                      type="button"
                      className="story-trimmer-nudge-btn"
                      onClick={() => {
                        const maxTime = Math.max(10, musicTrimmerTrack.durationSeconds || 30);
                        const maxStart = Math.max(0, maxTime - 5);
                        setTrimmerStartSeconds((s) => Math.min(maxStart, s + 1));
                      }}
                    >
                      +1s
                    </button>
                  </div>

                  {/* Auto-pick best part button */}
                  <div style={{ display: "flex", justifyContent: "center" }}>
                    <button
                      type="button"
                      className="story-trimmer-autopick-btn"
                      onClick={() => {
                        const maxTime = Math.max(10, musicTrimmerTrack.durationSeconds || 30);
                        const maxStart = Math.max(0, maxTime - 5);
                        const best = Math.min(maxStart, Math.max(0, Math.round(maxTime * 0.35)));
                        setTrimmerStartSeconds(best);
                        setTrimmerPlaying(true);
                      }}
                    >
                      <Sparkles size={14} />
                      <span>Auto-pick best part</span>
                    </button>
                  </div>

                  {/* Sticker style selection */}
                  <div className="story-trimmer-styles-wrap">
                    <span className="story-trimmer-styles-label">Sticker style</span>
                    <div className="story-trimmer-style-pills">
                      <button
                        type="button"
                        className={`story-trimmer-style-pill ${stickerStyle === "cover" ? "active" : ""}`}
                        onClick={() => setStickerStyle("cover")}
                      >
                        Cover
                      </button>
                      <button
                        type="button"
                        className={`story-trimmer-style-pill ${stickerStyle === "compact" ? "active" : ""}`}
                        onClick={() => setStickerStyle("compact")}
                      >
                        Compact
                      </button>
                      <button
                        type="button"
                        className={`story-trimmer-style-pill ${stickerStyle === "minimal" ? "active" : ""}`}
                        onClick={() => setStickerStyle("minimal")}
                      >
                        Minimal
                      </button>
                    </div>
                  </div>

                  {/* Footer Action Buttons */}
                  <div className="story-trimmer-footer">
                    <button
                      type="button"
                      className="story-trimmer-remove-btn"
                      onClick={() => {
                        removeMusic();
                        setMusicTrimmerTrack(null);
                        setTrimmerPlaying(false);
                        trimmerAudioRef.current?.pause();
                        setMusicPickerOpen(false);
                      }}
                    >
                      Remove
                    </button>

                    <button
                      type="button"
                      className="story-trimmer-done-btn"
                      onClick={() => {
                        updateSlide({
                          music: {
                            title: musicTrimmerTrack.title,
                            artist: musicTrimmerTrack.artist,
                            coverArt: musicTrimmerTrack.coverArt || undefined,
                            audioUrl: musicTrimmerTrack.previewUrl || undefined,
                            sourceUrl: musicTrimmerTrack.spotifyUrl || undefined,
                            startSeconds: trimmerStartSeconds,
                            durationSeconds: 5,
                            stickerStyle: stickerStyle,
                          },
                        });
                        setTrimmerPlaying(false);
                        trimmerAudioRef.current?.pause();
                        setMusicTrimmerTrack(null);
                        setMusicPickerOpen(false);
                        onToast(
                          `Added "${musicTrimmerTrack.title}" (${formatSongDuration(trimmerStartSeconds)} - ${formatSongDuration(trimmerStartSeconds + 5)})`,
                        );
                      }}
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Close Friends Modal Sheet */}
      {closeFriendsOpen && (
        <div className="story-cf-sheet-backdrop" onClick={() => setCloseFriendsOpen(false)}>
          <div className="story-cf-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="story-cf-handle" />
            <div className="story-cf-header">
              <div className="story-cf-title-row">
                <Star size={20} fill="#34d399" color="#34d399" />
                <h2>Close friends</h2>
              </div>
              <button
                type="button"
                className="story-close-round-btn"
                onClick={() => setCloseFriendsOpen(false)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <p className="story-cf-subtitle">
              Only people on this list see stories you share with Close friends.
            </p>

            {/* Selected Chips */}
            {selectedFriendsList.length > 0 && (
              <div className="story-cf-chips-wrap">
                {selectedFriendsList.map((friend) => (
                  <span key={friend.id} className="story-cf-chip">
                    <span>{friend.displayName}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedCloseFriendIds((prev) => prev.filter((id) => id !== friend.id))
                      }
                      aria-label={`Remove ${friend.displayName}`}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Search */}
            <div className="story-cf-search-box">
              <Search size={16} className="story-cf-search-icon" />
              <input
                type="text"
                placeholder="Search connections"
                value={closeFriendsSearch}
                onChange={(e) => setCloseFriendsSearch(e.target.value)}
              />
            </div>

            {/* List */}
            <div className="story-cf-list">
              {closeFriendsLoading ? (
                <div className="story-cf-empty">Loading connections…</div>
              ) : filteredCloseFriends.length === 0 ? (
                <div className="story-cf-empty">No connections found</div>
              ) : (
                filteredCloseFriends.map((friend) => {
                  const isSelected = selectedCloseFriendIds.includes(friend.id);
                  return (
                    <div
                      key={friend.id}
                      className={`story-cf-row ${isSelected ? "selected" : ""}`}
                      onClick={() => {
                        setSelectedCloseFriendIds((prev) =>
                          isSelected ? prev.filter((id) => id !== friend.id) : [...prev, friend.id],
                        );
                      }}
                    >
                      <img
                        className="story-cf-avatar"
                        src={getSafeAvatar(friend.avatar, friend.displayName)}
                        alt={friend.displayName}
                      />
                      <div className="story-cf-user-meta">
                        <b>{friend.displayName}</b>
                        <small>@{friend.username}</small>
                      </div>
                      <div className={`story-cf-check-circle ${isSelected ? "active" : ""}`}>
                        {isSelected && <Check size={14} strokeWidth={3} />}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer */}
            <div className="story-cf-footer">
              <span className="story-cf-count-text">
                {selectedCloseFriendIds.length} selected
              </span>
              <button
                type="button"
                className="story-cf-save-btn"
                onClick={() => void saveCloseFriends()}
                disabled={closeFriendsSaving}
              >
                {closeFriendsSaving ? "Saving…" : "Save close friends"}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
