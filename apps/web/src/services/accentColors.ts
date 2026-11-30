export const ACCENT_IDS = ["pink", "green", "indigo", "amber"] as const;
export type AccentId = (typeof ACCENT_IDS)[number];

export const ACCENT_PALETTE: Record<AccentId, string> = {
  pink: "#e0527a",
  green: "#12a67a",
  indigo: "#5b6cf0",
  amber: "#e0a53a",
};

export const ACCENT_COLORS = ACCENT_IDS.map((id) => ACCENT_PALETTE[id]);
export const DEFAULT_ACCENT = ACCENT_PALETTE.pink;

export function getAccentId(color: string): AccentId {
  return ACCENT_IDS.find((id) => ACCENT_PALETTE[id] === color) ?? "pink";
}

export function getAccentColor(id?: string): string | undefined {
  const knownId = ACCENT_IDS.find((candidate) => candidate === id);
  return knownId ? ACCENT_PALETTE[knownId] : undefined;
}

export function getStoredAccentColor(value: string | null): string {
  if (!value) return DEFAULT_ACCENT;
  const fromId = getAccentColor(value);
  if (fromId) return fromId;
  return ACCENT_COLORS.find((color) => color === value) ?? DEFAULT_ACCENT;
}
