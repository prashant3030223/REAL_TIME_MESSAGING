export type StoryAudience = "connections" | "close_friends";
export type StoryFilterId = "original" | "soft" | "warm" | "cool" | "vivid" | "mono" | "fade";
export type StoryStickerType = "emoji" | "location" | "mention" | "hashtag" | "text";

export interface StoryPhotoAdjustments {
  brightness: number;
  contrast: number;
  saturation: number;
}

export interface StoryTextLayer {
  id: string;
  text: string;
  x: number;
  y: number;
  rotation: number;
  scale: number;
  fontSize: number;
  color: string;
  background: string;
  alignment: "left" | "center" | "right";
  bold: boolean;
  italic: boolean;
}

export interface StorySticker {
  id: string;
  type: StoryStickerType;
  text: string;
  x: number;
  y: number;
  rotation: number;
  scale: number;
}

export interface StoryMusic {
  title: string;
  artist: string;
  artistUrl?: string;
  audioUrl?: string;
  audioData?: string;
  coverArt?: string;
  startSeconds?: number;
  durationSeconds?: number;
  mediaDurationSeconds?: number;
  stickerStyle?: "cover" | "compact" | "minimal";
  license?: string;
  licenseUrl?: string;
  attribution?: string;
  sourceUrl?: string;
}

export interface StoryEditorSlide {
  id: string;
  bg: number;
  t?: string;
  textPosition?: { x: number; y: number };
  img?: string;
  crop?: { zoom: number; x: number; y: number };
  filter?: StoryFilterId;
  adjustments?: StoryPhotoAdjustments;
  video?: string;
  videoDurationSeconds?: number;
  music?: StoryMusic;
  drawing?: string;
  textLayers: StoryTextLayer[];
  stickers: StorySticker[];
}

export const STORY_BGS = [
  "linear-gradient(160deg,#12a67a,#5b6cf0)",
  "linear-gradient(160deg,#e0527a,#e0a53a)",
  "linear-gradient(160deg,#5b6cf0,#a23fc0)",
  "linear-gradient(160deg,#0b7d5c,#35b0d8)",
  "linear-gradient(160deg,#2a2f45,#6b4a9a)",
  "linear-gradient(160deg,#e0a53a,#c0612a)",
];

export const STORY_FILTERS: Array<{ id: StoryFilterId; label: string; css: string }> = [
  { id: "original", label: "Original", css: "" },
  { id: "soft", label: "Soft", css: "contrast(.94) saturate(.82) brightness(1.05)" },
  { id: "warm", label: "Warm", css: "sepia(.16) saturate(1.2)" },
  { id: "cool", label: "Cool", css: "saturate(.88) hue-rotate(10deg)" },
  { id: "vivid", label: "Vivid", css: "saturate(1.45) contrast(1.08)" },
  { id: "mono", label: "Mono", css: "grayscale(1)" },
  { id: "fade", label: "Fade", css: "contrast(.85) brightness(1.08) saturate(.85)" },
];

export const DEFAULT_STORY_ADJUSTMENTS: StoryPhotoAdjustments = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
};

export function getStoryPhotoFilter(
  filter: StoryFilterId = "original",
  adjustments: StoryPhotoAdjustments = DEFAULT_STORY_ADJUSTMENTS,
): string {
  const preset = STORY_FILTERS.find((item) => item.id === filter)?.css ?? "";
  return [
    preset,
    `brightness(${adjustments.brightness}%)`,
    `contrast(${adjustments.contrast}%)`,
    `saturate(${adjustments.saturation}%)`,
  ].filter(Boolean).join(" ");
}

export function normalizeStoryCrop(crop?: StoryEditorSlide["crop"]): { zoom: number; x: number; y: number } {
  const clamp = (value: number | undefined, min: number, max: number, fallback: number) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(max, Math.max(min, value))
      : fallback;
  return {
    zoom: clamp(crop?.zoom, 1, 3, 1),
    x: clamp(crop?.x, 0, 100, 50),
    y: clamp(crop?.y, 0, 100, 50),
  };
}

export function normalizeStoryTextPosition(
  position?: StoryEditorSlide["textPosition"],
): { x: number; y: number } {
  const clamp = (value: number | undefined) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.min(95, Math.max(5, value))
      : 50;
  return {
    x: clamp(position?.x),
    y: clamp(position?.y),
  };
}
