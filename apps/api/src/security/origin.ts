export const CAPACITOR_WEBVIEW_ORIGINS = new Set([
  "capacitor://localhost",
  "https://localhost",
]);

export function isTrustedWebOrigin(
  origin: string | undefined,
  configuredOrigins?: string,
  requestOrigin?: string,
): boolean {
  if (!origin || origin === "null") return false;
  if (CAPACITOR_WEBVIEW_ORIGINS.has(origin) || origin === requestOrigin) return true;

  return configuredOrigins
    ?.split(",")
    .map((value) => value.trim())
    .filter((value) => value && value !== "*")
    .includes(origin) ?? false;
}
